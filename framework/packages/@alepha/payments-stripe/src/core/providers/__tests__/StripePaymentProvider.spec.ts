import { Alepha, AlephaError } from "alepha";
import type { PaymentIntentEntity } from "alepha/api/payments";
import {
  AlephaServer,
  helmetOptions,
  ServerHelmetProvider,
} from "alepha/server";
import Stripe from "stripe";
import { describe, expect, it } from "vitest";

import { AlephaPaymentsStripe } from "../../index.ts";
import { StripePaymentProvider } from "../StripePaymentProvider.ts";

const PLATFORM_SECRET = "whsec_test_platform_secret";
const CONNECT_SECRET = "whsec_test_connect_secret";

class TestStripeProvider extends StripePaymentProvider {
  /**
   * Swap the SDK client for a stub returning a canned checkout session.
   * The client is built in the constructor from STRIPE_SECRET_KEY, so it
   * is not DI-substitutable; tests that exercise response handling
   * replace it here instead of going through the network.
   */
  public stubSessionCreate(session: { id: string; url: string | null }) {
    (this as unknown as { stripe: unknown }).stripe = {
      checkout: { sessions: { create: async () => session } },
    };
  }

  /**
   * Swap the Checkout and Subscriptions APIs for recorders: every call's
   * params and request options land in `calls`.
   */
  public recordBilling(): Array<{
    call: string;
    params: unknown;
    options: unknown;
  }> {
    const calls: Array<{ call: string; params: unknown; options: unknown }> =
      [];
    const subscription = { id: "sub_1", object: "subscription" };
    (this as unknown as { stripe: unknown }).stripe = {
      checkout: {
        sessions: {
          create: async (params: unknown, options: unknown) => {
            calls.push({ call: "checkout", params, options });
            return { id: "cs_1", url: "https://checkout.test/cs_1" };
          },
        },
      },
      subscriptions: {
        retrieve: async (_id: string, params: unknown, options: unknown) => {
          calls.push({ call: "retrieve", params, options });
          return subscription;
        },
        update: async (_id: string, params: unknown, options: unknown) => {
          calls.push({ call: "update", params, options });
          return subscription;
        },
        cancel: async (_id: string, params: unknown, options: unknown) => {
          calls.push({ call: "cancel", params, options });
          return subscription;
        },
      },
    };
    return calls;
  }

  /**
   * Swap the v2 accounts API for a stub: `retrieve` answers `account`, and
   * every `create` call's params are recorded in the returned array.
   */
  /** The account tokens `stubAccounts` saw created, in order. */
  public readonly tokens: Array<Record<string, unknown>> = [];

  public stubAccounts(account: {
    id: string;
    display_name?: string;
    metadata: Record<string, string>;
  }): Array<Record<string, unknown>> {
    const created: Array<Record<string, unknown>> = [];
    (this as unknown as { stripe: unknown }).stripe = {
      v2: {
        core: {
          accountTokens: {
            create: async (params: Record<string, unknown>) => {
              this.tokens.push(params);
              return { id: "acct_token_1" };
            },
          },
          accounts: {
            create: async (params: Record<string, unknown>) => {
              created.push(params);
              return account;
            },
            retrieve: async () => account,
          },
        },
      },
    };
    return created;
  }

  /**
   * Swap the lookups of checkout sessions and PaymentIntents for stubs that
   * answer a paid session / a succeeded PaymentIntent, recording the request
   * options of every call (where the connected account travels).
   */
  public stubLookups(): Array<{ id: string; requestOptions: unknown }> {
    const calls: Array<{ id: string; requestOptions: unknown }> = [];
    (this as unknown as { stripe: unknown }).stripe = {
      checkout: {
        sessions: {
          retrieve: async (id: string, _params: unknown, options: unknown) => {
            calls.push({ id, requestOptions: options });
            return { id, payment_status: "paid", status: "complete" };
          },
        },
      },
      paymentIntents: {
        retrieve: async (id: string, _params: unknown, options: unknown) => {
          calls.push({ id, requestOptions: options });
          return { id, status: "succeeded" };
        },
      },
    };
    return calls;
  }
  /**
   * Swap the session lookup and the PaymentIntent and refund APIs for
   * recorders: `session` is what `checkout.sessions.retrieve` answers,
   * `paymentIntent` what `paymentIntents.retrieve` answers, and every call
   * lands in the returned array.
   */
  public stubSessionPayment(
    session: Record<string, unknown>,
    paymentIntent: Record<string, unknown> = {},
  ): Array<{ call: string; id: unknown; options: unknown }> {
    const calls: Array<{ call: string; id: unknown; options: unknown }> = [];
    (this as unknown as { stripe: unknown }).stripe = {
      checkout: {
        sessions: {
          retrieve: async (id: string, _params: unknown, options: unknown) => {
            calls.push({ call: "session", id, options });
            return { id, ...session };
          },
        },
      },
      paymentIntents: {
        retrieve: async (id: string, _params: unknown, options: unknown) => {
          calls.push({ call: "retrieve", id, options });
          return { id, ...paymentIntent };
        },
        capture: async (id: string, _params: unknown, options: unknown) => {
          calls.push({ call: "capture", id, options });
          return { id };
        },
        cancel: async (id: string, _params: unknown, options: unknown) => {
          calls.push({ call: "cancel", id, options });
          return { id };
        },
      },
      refunds: {
        create: async (
          params: { payment_intent: string },
          options: unknown,
        ) => {
          calls.push({ call: "refund", id: params.payment_intent, options });
          return { id: "re_1" };
        },
      },
    };
    return calls;
  }
}

const make = (env: Record<string, string> = {}) =>
  Alepha.create({
    env: {
      STRIPE_SECRET_KEY: "sk_test_dummyKeyForUnitTests",
      STRIPE_WEBHOOK_SECRET: PLATFORM_SECRET,
      ...env,
    },
  }).inject(TestStripeProvider);

const sign = (payload: string, secret: string) =>
  new Stripe(
    "sk_test_dummyKeyForUnitTests",
  ).webhooks.generateTestHeaderStringAsync({
    payload,
    secret,
  });

const webhookRequest = async (event: object, secret = PLATFORM_SECRET) => {
  const payload = JSON.stringify(event);
  return new Request("https://app.test/api/payments/webhook", {
    method: "POST",
    body: payload,
    headers: { "stripe-signature": await sign(payload, secret) },
  });
};

const piEvent = (type: string, id = "pi_123") => ({
  id: "evt_1",
  object: "event",
  type,
  data: { object: { object: "payment_intent", id } },
});

const sessionEvent = (
  type: string,
  paymentIntent: string | null,
  account?: string,
  paymentStatus: "paid" | "unpaid" = "paid",
) => ({
  id: "evt_2",
  object: "event",
  type,
  account,
  data: {
    object: {
      object: "checkout.session",
      id: "cs_test_123",
      payment_intent: paymentIntent,
      payment_status: paymentStatus,
    },
  },
});

describe("StripePaymentProvider", () => {
  describe("parseWebhook status mapping", () => {
    it("maps payment_intent.succeeded to captured", async () => {
      const event = await make().parseWebhook(
        await webhookRequest(piEvent("payment_intent.succeeded")),
      );
      expect(event.status).toBe("captured");
      expect(event.providerRef).toBe("pi_123");
    });

    it("maps payment_intent.amount_capturable_updated to authorized", async () => {
      const event = await make().parseWebhook(
        await webhookRequest(
          piEvent("payment_intent.amount_capturable_updated"),
        ),
      );
      expect(event.status).toBe("authorized");
    });

    it("maps payment failure and cancellation to failed", async () => {
      const provider = make();
      const failed = await provider.parseWebhook(
        await webhookRequest(piEvent("payment_intent.payment_failed")),
      );
      expect(failed.status).toBe("failed");
      const canceled = await provider.parseWebhook(
        await webhookRequest(piEvent("payment_intent.canceled")),
      );
      expect(canceled.status).toBe("failed");
    });

    it("passes unmapped event types through as the status", async () => {
      const event = await make().parseWebhook(
        await webhookRequest(piEvent("payment_intent.processing")),
      );
      expect(event.status).toBe("payment_intent.processing");
    });

    it("rejects a request without a stripe-signature header", async () => {
      const request = new Request("https://app.test/api/payments/webhook", {
        method: "POST",
        body: JSON.stringify(piEvent("payment_intent.succeeded")),
      });
      await expect(make().parseWebhook(request)).rejects.toThrow(AlephaError);
    });

    it("rejects a body signed with the wrong secret", async () => {
      const request = await webhookRequest(
        piEvent("payment_intent.succeeded"),
        "whsec_wrong_secret",
      );
      await expect(make().parseWebhook(request)).rejects.toThrow();
    });
  });

  describe("checkout-session ref selection", () => {
    it("surfaces the session id and the payment intent as the alternate ref", async () => {
      const event = await make().parseWebhook(
        await webhookRequest(
          sessionEvent("checkout.session.completed", "pi_777"),
        ),
      );
      expect(event.status).toBe("captured");
      expect(event.providerRef).toBe("cs_test_123");
      expect(event.providerRefAlt).toBe("pi_777");
    });

    it("omits the alternate ref when the payment intent was created lazily", async () => {
      const event = await make().parseWebhook(
        await webhookRequest(sessionEvent("checkout.session.completed", null)),
      );
      expect(event.providerRef).toBe("cs_test_123");
      expect(event.providerRefAlt).toBeUndefined();
    });

    it("maps checkout.session.expired to failed", async () => {
      const event = await make().parseWebhook(
        await webhookRequest(sessionEvent("checkout.session.expired", null)),
      );
      expect(event.status).toBe("failed");
    });

    it("does not treat an unpaid completion as a capture", async () => {
      // A delayed-notification method (SEPA debit, bank transfer) completes
      // the session before the money arrives; marking the order paid here
      // shipped goods, issued the invoice and mailed the buyer on credit.
      const event = await make().parseWebhook(
        await webhookRequest(
          sessionEvent(
            "checkout.session.completed",
            "pi_777",
            undefined,
            "unpaid",
          ),
        ),
      );
      expect(event.status).not.toBe("captured");
    });

    it("maps the async payment outcome events", async () => {
      const succeeded = await make().parseWebhook(
        await webhookRequest(
          sessionEvent("checkout.session.async_payment_succeeded", "pi_777"),
        ),
      );
      expect(succeeded.status).toBe("captured");
      const failed = await make().parseWebhook(
        await webhookRequest(
          sessionEvent("checkout.session.async_payment_failed", "pi_777"),
        ),
      );
      expect(failed.status).toBe("failed");
    });
  });

  describe("parseConnectWebhook", () => {
    it("throws when STRIPE_CONNECT_WEBHOOK_SECRET is not configured", async () => {
      await expect(
        make().parseConnectWebhook(
          await webhookRequest(piEvent("payment_intent.succeeded")),
        ),
      ).rejects.toThrow(AlephaError);
    });

    it("verifies with the connect secret and surfaces the account", async () => {
      const provider = make({ STRIPE_CONNECT_WEBHOOK_SECRET: CONNECT_SECRET });
      const event = await provider.parseConnectWebhook(
        await webhookRequest(
          sessionEvent("checkout.session.completed", "pi_9", "acct_42"),
          CONNECT_SECRET,
        ),
      );
      expect(event.status).toBe("captured");
      expect(event.account).toBe("acct_42");
    });

    it("rejects a connect webhook signed with the platform secret", async () => {
      const provider = make({ STRIPE_CONNECT_WEBHOOK_SECRET: CONNECT_SECRET });
      await expect(
        provider.parseConnectWebhook(
          await webhookRequest(
            piEvent("payment_intent.succeeded"),
            PLATFORM_SECRET,
          ),
        ),
      ).rejects.toThrow();
    });
  });

  describe("checkout session creation errors", () => {
    it("createCheckoutSetup throws AlephaError when the session has no url", async () => {
      const provider = make();
      provider.stubSessionCreate({ id: "cs_1", url: null });
      await expect(
        provider.createCheckoutSetup({
          successUrl: "https://app.test/ok",
          cancelUrl: "https://app.test/ko",
        }),
      ).rejects.toThrow(AlephaError);
    });

    it("createCheckoutSubscription throws AlephaError when the session has no url", async () => {
      const provider = make();
      provider.stubSessionCreate({ id: "cs_2", url: null });
      await expect(
        provider.createCheckoutSubscription({
          priceId: "price_1",
          successUrl: "https://app.test/ok",
          cancelUrl: "https://app.test/ko",
        }),
      ).rejects.toThrow(AlephaError);
    });
  });

  describe("payment checkout line", () => {
    const intent: PaymentIntentEntity = {
      id: "00000000-0000-0000-0000-000000000001",
      version: 1,
      createdAt: "2026-10-16T00:00:00.000Z",
      updatedAt: "2026-10-16T00:00:00.000Z",
      amount: 5000,
      currency: "eur",
      status: "created",
    };
    const lineName = (params: unknown) =>
      (
        params as {
          line_items: Array<{ price_data: { product_data: { name: string } } }>;
        }
      ).line_items[0]?.price_data.product_data.name;

    it("names the line item with the caller's label", async () => {
      const provider = make();
      const calls = provider.recordBilling();
      await provider.createSession(intent, {
        returnUrl: "https://app.test/back",
        stripeAccount: "acct_1",
        label: "Pack Platinium",
      });
      expect(lineName(calls[0]?.params)).toBe("Pack Platinium");
    });

    it("falls back on « Payment » without a label", async () => {
      const provider = make();
      const calls = provider.recordBilling();
      await provider.createSession(intent, {
        returnUrl: "https://app.test/back",
        stripeAccount: "acct_1",
      });
      expect(lineName(calls[0]?.params)).toBe("Payment");
    });
  });

  describe("subscriptions on a connected account", () => {
    it("opens the checkout on the account, with the interval count and the one-off items", async () => {
      const provider = make();
      const calls = provider.recordBilling();

      const result = await provider.createCheckoutSubscription({
        priceData: {
          currency: "eur",
          unitAmount: 5000,
          interval: "month",
          intervalCount: 3,
          productName: "Membre annuel (1/4)",
        },
        oneOffItems: [
          {
            currency: "eur",
            unitAmount: 1500,
            productName: "Frais de dossier",
          },
        ],
        successUrl: "https://acme.test/ok",
        cancelUrl: "https://acme.test/ko",
        customerEmail: "ana@acme.test",
        metadata: { orderId: "o_1" },
        stripeAccount: "acct_venue",
      });

      expect(result).toEqual({
        url: "https://checkout.test/cs_1",
        sessionId: "cs_1",
      });
      expect(calls[0]).toEqual({
        call: "checkout",
        options: { stripeAccount: "acct_venue" },
        params: {
          mode: "subscription",
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "eur",
                unit_amount: 5000,
                recurring: { interval: "month", interval_count: 3 },
                product_data: { name: "Membre annuel (1/4)" },
              },
            },
            {
              quantity: 1,
              price_data: {
                currency: "eur",
                unit_amount: 1500,
                product_data: { name: "Frais de dossier" },
              },
            },
          ],
          success_url: "https://acme.test/ok",
          cancel_url: "https://acme.test/ko",
          customer: undefined,
          customer_email: "ana@acme.test",
          metadata: { orderId: "o_1" },
          subscription_data: { metadata: { orderId: "o_1" } },
        },
      });
    });

    it("stays on the platform account without stripeAccount", async () => {
      const provider = make();
      const calls = provider.recordBilling();

      await provider.createCheckoutSubscription({
        priceData: {
          currency: "eur",
          unitAmount: 7900,
          interval: "month",
          productName: "PRO",
        },
        successUrl: "https://app.test/ok",
        cancelUrl: "https://app.test/ko",
      });

      const [checkout] = calls;
      expect(checkout.options).toBeUndefined();
      expect((checkout.params as { line_items: unknown[] }).line_items).toEqual(
        [
          {
            quantity: 1,
            price_data: {
              currency: "eur",
              unit_amount: 7900,
              recurring: { interval: "month" },
              product_data: { name: "PRO" },
            },
          },
        ],
      );
    });

    it("opens a trial with Stripe Tax, the VAT number and the billing address", async () => {
      const provider = make();
      const calls = provider.recordBilling();

      await provider.createCheckoutSubscription({
        priceData: {
          currency: "eur",
          unitAmount: 7900,
          interval: "month",
          productName: "Acme",
          taxBehavior: "exclusive",
        },
        successUrl: "https://app.test/ok",
        cancelUrl: "https://app.test/ko",
        customerEmail: "owner@acme.test",
        metadata: { venueId: "c_1" },
        trialPeriodDays: 30,
        automaticTax: true,
        taxIdCollection: true,
        billingAddressCollection: "required",
      });

      const params = calls[0].params as Record<string, unknown>;
      expect(params.line_items).toEqual([
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: 7900,
            recurring: { interval: "month" },
            product_data: { name: "Acme" },
            tax_behavior: "exclusive",
          },
        },
      ]);
      expect(params.subscription_data).toEqual({
        metadata: { venueId: "c_1" },
        trial_period_days: 30,
      });
      expect(params.automatic_tax).toEqual({ enabled: true });
      expect(params.tax_id_collection).toEqual({ enabled: true });
      expect(params.billing_address_collection).toBe("required");
      // A new customer is created from the email: nothing to write back.
      expect(params.customer_update).toBeUndefined();
    });

    it("saves the collected address onto a known customer when tax is on", async () => {
      const provider = make();
      const calls = provider.recordBilling();

      await provider.createCheckoutSubscription({
        priceData: {
          currency: "eur",
          unitAmount: 7900,
          interval: "month",
          productName: "Acme",
        },
        successUrl: "https://app.test/ok",
        cancelUrl: "https://app.test/ko",
        customerId: "cus_1",
        automaticTax: true,
      });

      const params = calls[0].params as Record<string, unknown>;
      expect(params.customer).toBe("cus_1");
      expect(params.customer_update).toEqual({ address: "auto", name: "auto" });
      expect(params.subscription_data).toBeUndefined();
    });

    it("changes a subscription's price from its next invoice, keeping the rest", async () => {
      const provider = make();
      const calls: Array<{ call: string; id: string; params: unknown }> = [];
      (provider as unknown as { stripe: unknown }).stripe = {
        subscriptions: {
          retrieve: async (id: string) => {
            calls.push({ call: "retrieve", id, params: undefined });
            return {
              id,
              items: {
                data: [
                  {
                    id: "si_1",
                    price: {
                      currency: "eur",
                      product: "prod_1",
                      tax_behavior: "exclusive",
                      recurring: { interval: "month", interval_count: 1 },
                    },
                  },
                ],
              },
            };
          },
          update: async (id: string, params: unknown) => {
            calls.push({ call: "update", id, params });
            return { id };
          },
        },
      };

      await provider.updateSubscriptionPrice("sub_1", 0);

      expect(calls[1]).toEqual({
        call: "update",
        id: "sub_1",
        params: {
          items: [
            {
              id: "si_1",
              price_data: {
                currency: "eur",
                product: "prod_1",
                unit_amount: 0,
                recurring: { interval: "month", interval_count: 1 },
                tax_behavior: "exclusive",
              },
            },
          ],
          proration_behavior: "none",
        },
      });
    });

    it("moves a subscription off the inactive product Checkout created, to a new active one", async () => {
      const provider = make();
      const calls: Array<{ call: string; id?: string; params: unknown }> = [];
      (provider as unknown as { stripe: unknown }).stripe = {
        subscriptions: {
          retrieve: async (id: string, params: unknown) => {
            calls.push({ call: "retrieve", id, params });
            return {
              id,
              items: {
                data: [
                  {
                    id: "si_1",
                    price: {
                      currency: "eur",
                      product: {
                        id: "prod_auto",
                        name: "Acme",
                        active: false,
                      },
                      tax_behavior: "unspecified",
                      recurring: { interval: "month", interval_count: 1 },
                    },
                  },
                ],
              },
            };
          },
          update: async (id: string, params: unknown) => {
            calls.push({ call: "update", id, params });
            return { id };
          },
        },
        prices: {
          create: async (params: unknown) => {
            calls.push({ call: "prices.create", params });
            return { id: "price_new" };
          },
        },
      };

      await provider.updateSubscriptionPrice("sub_1", 0);

      expect(calls).toEqual([
        {
          call: "retrieve",
          id: "sub_1",
          params: { expand: ["items.data.price.product"] },
        },
        {
          call: "prices.create",
          params: {
            currency: "eur",
            unit_amount: 0,
            recurring: { interval: "month", interval_count: 1 },
            product_data: { name: "Acme" },
          },
        },
        {
          call: "update",
          id: "sub_1",
          params: {
            items: [{ id: "si_1", price: "price_new" }],
            proration_behavior: "none",
          },
        },
      ]);
    });

    it("refuses to change the price of a multi-item subscription", async () => {
      const provider = make();
      (provider as unknown as { stripe: unknown }).stripe = {
        subscriptions: {
          retrieve: async () => ({ items: { data: [{}, {}] } }),
        },
      };

      await expect(
        provider.updateSubscriptionPrice("sub_1", 4900),
      ).rejects.toBeInstanceOf(AlephaError);
    });

    it("schedules, clears, reads and cancels a subscription on the account", async () => {
      const provider = make();
      const calls = provider.recordBilling();
      const account = { stripeAccount: "acct_venue" };

      await provider.setSubscriptionCancelAt("sub_1", 1_800_000_000, account);
      await provider.setSubscriptionCancelAt("sub_1", null, account);
      await provider.retrieveSubscription("sub_1", account);
      await provider.cancelSubscription("sub_1", account);
      await provider.cancelSubscription("sub_1", {
        ...account,
        atPeriodEnd: false,
      });

      expect(calls).toEqual([
        {
          call: "update",
          params: { cancel_at: 1_800_000_000, proration_behavior: "none" },
          options: account,
        },
        {
          call: "update",
          params: { cancel_at: "", proration_behavior: "none" },
          options: account,
        },
        { call: "retrieve", params: undefined, options: account },
        {
          call: "update",
          params: { cancel_at_period_end: true },
          options: account,
        },
        { call: "cancel", params: undefined, options: account },
      ]);
    });
  });

  describe("connected accounts", () => {
    it("tags the account with the caller's metadata", async () => {
      const provider = make();
      const created = provider.stubAccounts({ id: "acct_1", metadata: {} });

      await provider.createConnectAccount({
        country: "FR",
        displayName: "Riverside Tennis",
        metadata: { venueSlug: "riverside" },
      });

      expect(created[0]?.metadata).toEqual({ venueSlug: "riverside" });
    });

    it("sends no metadata when none is given", async () => {
      const provider = make();
      const created = provider.stubAccounts({ id: "acct_1", metadata: {} });

      await provider.createConnectAccount({ displayName: "Riverside Tennis" });

      expect(created[0]).not.toHaveProperty("metadata");
    });

    it("prefills the business identity in the token, the profile and support on the create", async () => {
      const provider = make();
      const created = provider.stubAccounts({ id: "acct_1", metadata: {} });

      await provider.createConnectAccount({
        country: "FR",
        displayName: "Riverside Tennis",
        email: "owner@riverside.test",
        entityType: "non_profit",
        businessUrl: "https://riverside.test",
        productDescription: "Court bookings and lessons",
        supportEmail: "hello@riverside.test",
        supportPhone: "+33612345678",
        business: {
          registeredName: "Riverside Tennis Club",
          address: {
            line1: "1 rue du Court",
            postalCode: "75001",
            city: "Paris",
          },
          phone: "+33612345678",
          idNumbers: [
            { type: "fr_siren", value: "123456789" },
            { type: "fr_rna", value: "" },
          ],
        },
      });

      expect(provider.tokens[0]).toEqual({
        contact_email: "owner@riverside.test",
        display_name: "Riverside Tennis",
        identity: {
          entity_type: "non_profit",
          business_details: {
            registered_name: "Riverside Tennis Club",
            phone: "+33612345678",
            address: {
              line1: "1 rue du Court",
              postal_code: "75001",
              city: "Paris",
              country: "fr",
            },
            id_numbers: [{ type: "fr_siren", value: "123456789" }],
          },
        },
      });
      expect(created[0]?.defaults).toEqual({
        responsibilities: {
          fees_collector: "stripe",
          losses_collector: "stripe",
        },
        profile: {
          business_url: "https://riverside.test",
          product_description: "Court bookings and lessons",
        },
      });
      expect(created[0]?.configuration).toMatchObject({
        merchant: {
          support: {
            email: "hello@riverside.test",
            phone: "+33612345678",
          },
        },
      });
    });

    it("sends no business details for an individual, nor empty ones", async () => {
      const provider = make();
      const created = provider.stubAccounts({ id: "acct_1", metadata: {} });

      await provider.createConnectAccount({
        entityType: "individual",
        business: { registeredName: "Ignored" },
      });
      await provider.createConnectAccount({ business: {} });

      expect(provider.tokens[0]?.identity).toEqual({
        entity_type: "individual",
      });
      expect(provider.tokens[1]?.identity).toEqual({ entity_type: "company" });
      expect(created[1]?.defaults).not.toHaveProperty("profile");
    });

    it("reads the account's metadata back", async () => {
      const provider = make();
      provider.stubAccounts({
        id: "acct_2",
        display_name: "Riverside Tennis",
        metadata: { venueSlug: "riverside" },
      });

      await expect(provider.getConnectAccount("acct_2")).resolves.toEqual({
        id: "acct_2",
        displayName: "Riverside Tennis",
        metadata: { venueSlug: "riverside" },
      });
    });
  });

  describe("retrieveSessionStatus", () => {
    it("asks the connected account a direct charge lives on", async () => {
      const provider = make();
      const calls = provider.stubLookups();

      await expect(
        provider.retrieveSessionStatus("cs_test_1", {
          stripeAccount: "acct_venue",
        }),
      ).resolves.toBe("captured");
      await expect(
        provider.retrieveSessionStatus("pi_1", { stripeAccount: "acct_venue" }),
      ).resolves.toBe("captured");

      expect(calls).toEqual([
        { id: "cs_test_1", requestOptions: { stripeAccount: "acct_venue" } },
        { id: "pi_1", requestOptions: { stripeAccount: "acct_venue" } },
      ]);
    });

    it("asks the platform account when no account is given", async () => {
      const provider = make();
      const calls = provider.stubLookups();

      await provider.retrieveSessionStatus("cs_test_1");

      expect(calls).toEqual([{ id: "cs_test_1", requestOptions: undefined }]);
    });

    it("reports a completed manual-capture session as authorized", async () => {
      const provider = make();
      const calls = provider.stubSessionPayment(
        {
          status: "complete",
          payment_status: "unpaid",
          payment_intent: "pi_held",
        },
        { status: "requires_capture" },
      );

      await expect(
        provider.retrieveSessionStatus("cs_test_1", {
          stripeAccount: "acct_venue",
        }),
      ).resolves.toBe("authorized");
      expect(calls).toContainEqual({
        call: "retrieve",
        id: "pi_held",
        options: { stripeAccount: "acct_venue" },
      });
    });

    it("leaves a completed session awaiting a delayed payment unmapped", async () => {
      const provider = make();
      provider.stubSessionPayment(
        {
          status: "complete",
          payment_status: "unpaid",
          payment_intent: "pi_sepa",
        },
        { status: "processing" },
      );

      await expect(provider.retrieveSessionStatus("cs_test_1")).resolves.toBe(
        null,
      );
    });
  });

  describe("capture, void and refund on a checkout session ref", () => {
    const session = { payment_intent: "pi_of_session" };
    const account = { stripeAccount: "acct_venue" };

    it("refunds the session's PaymentIntent, not the session id", async () => {
      const provider = make();
      const calls = provider.stubSessionPayment(session);

      await provider.refundPayment("cs_test_1", 500, account);

      expect(calls).toEqual([
        { call: "session", id: "cs_test_1", options: account },
        { call: "refund", id: "pi_of_session", options: account },
      ]);
    });

    it("captures and voids the session's PaymentIntent", async () => {
      const provider = make();
      const calls = provider.stubSessionPayment(session);

      await provider.capturePayment("cs_test_1", 500, account);
      await provider.voidPayment("cs_test_2", account);

      expect(calls).toEqual([
        { call: "session", id: "cs_test_1", options: account },
        { call: "capture", id: "pi_of_session", options: account },
        { call: "session", id: "cs_test_2", options: account },
        { call: "cancel", id: "pi_of_session", options: account },
      ]);
    });

    it("uses a PaymentIntent ref as it is", async () => {
      const provider = make();
      const calls = provider.stubSessionPayment(session);

      await provider.refundPayment("pi_direct", 500);

      expect(calls).toEqual([{ call: "refund", id: "pi_direct", options: {} }]);
    });

    it("refuses a session that has no PaymentIntent yet", async () => {
      const provider = make();
      provider.stubSessionPayment({ payment_intent: null });

      await expect(provider.refundPayment("cs_test_1", 500)).rejects.toThrow(
        AlephaError,
      );
    });
  });

  describe("security, generic defaults, status, and DI (#Q5733)", () => {
    it("escapes quotes and backslashes in Stripe Search QL and rejects control chars", async () => {
      const provider = make();
      const queries: string[] = [];
      (provider as unknown as { stripe: unknown }).stripe = {
        customers: {
          search: async (params: { query: string }) => {
            queries.push(params.query);
            return { data: [{ id: "cus_safe" }] };
          },
          create: async () => ({ id: "cus_new" }),
        },
        checkout: {
          sessions: {
            create: async () => ({
              id: "cs_1",
              url: "https://checkout.test/cs_1",
            }),
          },
        },
      };

      const trickyUser = 'x\\" OR metadata["alepha_user_id"]:"victim';
      await provider.createSetupSession(trickyUser, {
        returnUrl: "https://app.test/return",
      });

      expect(queries).toEqual([
        'metadata["alepha_user_id"]:"x\\\\\\" OR metadata[\\"alepha_user_id\\"]:\\"victim"',
      ]);

      await expect(
        provider.createSetupSession("user\ninjected", {
          returnUrl: "https://app.test/return",
        }),
      ).rejects.toThrow(AlephaError);
    });

    it("forwards generic primitive intent.metadata without app-specific keys", async () => {
      const provider = make();
      const calls = provider.recordBilling();

      await provider.createSession(
        {
          id: "intent_42",
          amount: 2500,
          currency: "usd",
          status: "created",
          metadata: {
            orderId: "ord_123",
            quantity: 3,
            gift: true,
            nested: { ignored: true },
            intentId: "should_not_override",
          },
        } as unknown as PaymentIntentEntity,
        { returnUrl: "https://app.test/return" },
      );

      const params = calls[0]?.params as Record<string, unknown>;
      expect(params.metadata).toEqual({
        orderId: "ord_123",
        quantity: "3",
        gift: "true",
        intentId: "intent_42",
      });
      expect(
        (params.payment_intent_data as Record<string, unknown>)?.metadata,
      ).toEqual({
        orderId: "ord_123",
        quantity: "3",
        gift: "true",
        intentId: "intent_42",
      });
    });

    it("omits country and mcc in createConnectAccount when not provided", async () => {
      const provider = make();
      const created = provider.stubAccounts({ id: "acct_1", metadata: {} });

      await provider.createConnectAccount({ displayName: "Acme Shop" });

      expect(created[0]).not.toHaveProperty("identity");
      const firstMerchant = (
        created[0]?.configuration as
          | { merchant: Record<string, unknown> }
          | undefined
      )?.merchant;
      expect(firstMerchant).not.toHaveProperty("mcc");

      await provider.createConnectAccount({
        displayName: "Acme Shop",
        country: "DE",
        mcc: "5734",
      });
      expect(created[1]?.identity).toEqual({ country: "de" });
      const secondMerchant = (
        created[1]?.configuration as
          | { merchant: Record<string, unknown> }
          | undefined
      )?.merchant;
      expect(secondMerchant?.mcc).toBe("5734");
    });

    it("passes currency option cleanly in createSetupSession and createCheckoutSetup without eur hardcoding", async () => {
      const provider = make();
      const checkoutCalls: Array<Record<string, unknown>> = [];
      (provider as unknown as { stripe: unknown }).stripe = {
        customers: {
          search: async () => ({ data: [{ id: "cus_1" }] }),
          create: async () => ({ id: "cus_1" }),
        },
        checkout: {
          sessions: {
            create: async (params: Record<string, unknown>) => {
              checkoutCalls.push(params);
              return { id: "cs_setup", url: "https://checkout.test/setup" };
            },
          },
        },
      };

      await provider.createSetupSession("u_1", {
        returnUrl: "https://app.test/return",
      });
      await provider.createSetupSession("u_2", {
        returnUrl: "https://app.test/return",
        currency: "usd",
      });
      await provider.createCheckoutSetup({
        successUrl: "https://app.test/ok",
        cancelUrl: "https://app.test/cancel",
      });
      await provider.createCheckoutSetup({
        successUrl: "https://app.test/ok",
        cancelUrl: "https://app.test/cancel",
        currency: "gbp",
      });

      expect(checkoutCalls[0]).not.toHaveProperty("currency");
      expect(checkoutCalls[1]?.currency).toBe("usd");
      expect(checkoutCalls[2]).not.toHaveProperty("currency");
      expect(checkoutCalls[3]?.currency).toBe("gbp");
    });

    it("reports detailsSubmitted accurately in getConnectAccountStatus", async () => {
      const provider = make();
      const checkStatus = async (status: string | undefined) => {
        (provider as unknown as { stripe: unknown }).stripe = {
          v2: {
            core: {
              accounts: {
                retrieve: async () => ({
                  configuration: {
                    merchant: {
                      capabilities: {
                        card_payments:
                          status !== undefined ? { status } : undefined,
                      },
                    },
                  },
                }),
              },
            },
          },
        };
        return provider.getConnectAccountStatus("acct_1");
      };

      await expect(checkStatus("unrequested")).resolves.toEqual({
        detailsSubmitted: false,
        chargesEnabled: false,
        payoutsEnabled: false,
      });
      await expect(checkStatus("unsupported")).resolves.toEqual({
        detailsSubmitted: false,
        chargesEnabled: false,
        payoutsEnabled: false,
      });
      await expect(checkStatus("pending")).resolves.toEqual({
        detailsSubmitted: false,
        chargesEnabled: false,
        payoutsEnabled: false,
      });
      await expect(checkStatus(undefined)).resolves.toEqual({
        detailsSubmitted: false,
        chargesEnabled: false,
        payoutsEnabled: false,
      });
      await expect(checkStatus("restricted")).resolves.toEqual({
        detailsSubmitted: true,
        chargesEnabled: false,
        payoutsEnabled: false,
      });
      await expect(checkStatus("active")).resolves.toEqual({
        detailsSubmitted: true,
        chargesEnabled: true,
        payoutsEnabled: true,
      });
    });

    it("registers CSP sources via configure hook regardless of module registration order", async () => {
      const alepha = Alepha.create({
        env: {
          STRIPE_SECRET_KEY: "sk_test_dummyKeyForUnitTests",
          STRIPE_WEBHOOK_SECRET: PLATFORM_SECRET,
        },
      })
        .with(AlephaPaymentsStripe)
        .with(AlephaServer);
      alepha.store.mut(helmetOptions, (old) => ({
        ...old,
        contentSecurityPolicy: {},
      }));
      // Instantiate provider before configure runs.
      alepha.inject(StripePaymentProvider);
      await alepha.start();
      try {
        const header =
          alepha.inject(ServerHelmetProvider).getHeaders()[
            "content-security-policy"
          ] ?? "";
        expect(header).toContain("https://js.stripe.com");
        expect(header).toContain("https://api.stripe.com");
      } finally {
        await alepha.stop();
      }
    });
  });
});
