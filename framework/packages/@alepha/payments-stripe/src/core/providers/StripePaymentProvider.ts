import { $env, $hook, $inject, Alepha, AlephaError } from "alepha";
import type {
  CreatePaymentMethodResult,
  CreateSessionResult,
  ElementSessionResult,
  PaymentIntentEntity,
  PaymentProvider,
  ProviderAccountOptions,
  SetupSessionOptions,
  OffSessionOptions,
  OffSessionResult,
  RefundResult,
  WebhookEvent,
} from "alepha/api/payments";
import { $cache } from "alepha/cache";
import { $logger } from "alepha/logger";
import { ServerHelmetProvider } from "alepha/server";
import Stripe from "stripe";

import { stripeEnvSchema } from "../schemas/stripeEnvSchema.ts";

export class StripePaymentProvider implements PaymentProvider {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly env = $env(stripeEnvSchema);
  protected readonly stripe: Stripe;

  /**
   * Shared cache of Alepha userId → Stripe customer ID.
   * The mapping is immutable once created, so a long TTL is safe.
   * On cache miss, customers are re-discovered via Stripe search.
   */
  protected readonly customerCache = $cache<string>({
    name: "stripe:customers",
    ttl: [30, "days"],
  });

  /**
   * What Stripe.js and the Payment Element need under a Content Security
   * Policy: the SDK script, its iframes (3-D Secure included, on
   * `hooks.stripe.com`), and its API calls.
   *
   * Taken from Stripe's integration security guide, "Content Security
   * Policy", Stripe.js section: https://docs.stripe.com/security/guide#content-security-policy
   * `https://maps.googleapis.com` is left out: Stripe lists it only for an
   * Address Element run with the app's own Google Maps key.
   */
  public static readonly CSP_SOURCES: Record<string, string[]> = {
    "script-src": ["https://js.stripe.com", "https://*.js.stripe.com"],
    "frame-src": [
      "https://js.stripe.com",
      "https://*.js.stripe.com",
      "https://hooks.stripe.com",
    ],
    "connect-src": ["https://api.stripe.com"],
  };

  constructor() {
    this.stripe = new Stripe(this.env.STRIPE_SECRET_KEY);
  }

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      // This provider is the payment provider only when the app loads this
      // module, and only then do Stripe's hosts join the policy: the in-memory
      // provider adds none. Helmet sends them only while the CSP is on.
      if (this.alepha.has(ServerHelmetProvider)) {
        const helmet = this.alepha.inject(ServerHelmetProvider);
        for (const [directive, sources] of Object.entries(
          StripePaymentProvider.CSP_SOURCES,
        )) {
          helmet.addCspSource(directive, ...sources);
        }
      }
    },
  });

  /**
   * Webhook signature verification needs HMAC over the raw body. The default
   * synchronous `constructEvent` relies on Node's synchronous `crypto`, which
   * is absent on Cloudflare Workers / edge (workerd): it throws there, so the
   * webhook returns 400 and Stripe deliveries fail. A SubtleCrypto provider
   * lets us use the async `constructEventAsync`, which works on both Node and
   * workerd. Created lazily so construction never depends on `crypto.subtle`.
   */
  protected cryptoProvider?: InstanceType<typeof Stripe.CryptoProvider>;

  protected getCryptoProvider(): InstanceType<typeof Stripe.CryptoProvider> {
    if (!this.cryptoProvider) {
      this.cryptoProvider = Stripe.createSubtleCryptoProvider();
    }
    return this.cryptoProvider;
  }

  /**
   * Escape a value for a double-quoted Stripe Search QL string literal.
   * Rejects ASCII control characters and escapes backslashes and quotes so
   * user-supplied identifiers cannot alter the predicate structure.
   */
  protected escapeSearchQueryValue(value: string): string {
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        throw new AlephaError(
          "Invalid control character in Stripe search value",
        );
      }
    }
    return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  /**
   * Get or create a Stripe customer for the given Alepha user ID.
   * Uses local cache first, then searches Stripe by metadata, and
   * creates a new customer if none is found.
   */
  protected async getOrCreateCustomer(
    userId: string,
    options: ProviderAccountOptions = {},
  ): Promise<string> {
    const key = `${options.stripeAccount ?? "platform"}:${userId}`;
    const cached = await this.customerCache.get(key);
    if (cached) return cached;
    const account = options.stripeAccount
      ? { stripeAccount: options.stripeAccount }
      : undefined;
    const escapedUserId = this.escapeSearchQueryValue(userId);
    const existing = await this.stripe.customers.search(
      {
        query: `metadata["alepha_user_id"]:"${escapedUserId}"`,
        limit: 1,
      },
      account,
    );
    const customer =
      existing.data[0] ??
      (await this.stripe.customers.create(
        {
          metadata: { alepha_user_id: userId },
        },
        { ...account, idempotencyKey: `customer:${key}` },
      ));
    await this.customerCache.set(key, customer.id);
    return customer.id;
  }

  public async createSession(
    intent: PaymentIntentEntity,
    options: {
      returnUrl: string;
      authorize?: boolean;
      saveCard?: boolean;
      stripeAccount?: string;
      applicationFeeAmount?: number;
      idempotencyKey?: string;
      customerEmail?: string;
      label?: string;
    },
  ): Promise<CreateSessionResult> {
    if (options.saveCard && !intent.userId)
      throw new AlephaError("Saving a card requires a user");
    const customer =
      intent.userId && (!options.stripeAccount || options.saveCard)
        ? await this.getOrCreateCustomer(intent.userId, options)
        : undefined;

    const rawMetadata =
      intent.metadata && typeof intent.metadata === "object"
        ? (intent.metadata as Record<string, unknown>)
        : undefined;
    const forwardedMetadata = rawMetadata
      ? Object.fromEntries(
          Object.entries(rawMetadata)
            .filter(([, value]) =>
              ["string", "number", "boolean"].includes(typeof value),
            )
            .map(([key, value]) => [key, String(value)]),
        )
      : {};
    const checkoutMetadata: Record<string, string> = {
      ...forwardedMetadata,
      intentId: intent.id,
    };
    const paymentIntentData: Stripe.Checkout.SessionCreateParams["payment_intent_data"] =
      options.authorize ? { capture_method: "manual" } : {};
    if (Object.keys(forwardedMetadata).length > 0) {
      paymentIntentData.metadata = checkoutMetadata;
    }
    if (options.saveCard) paymentIntentData.setup_future_usage = "off_session";
    if (options.applicationFeeAmount && options.applicationFeeAmount > 0) {
      paymentIntentData.application_fee_amount = options.applicationFeeAmount;
    }

    const session = await this.stripe.checkout.sessions.create(
      {
        mode: "payment",
        ...(options.saveCard
          ? { allowed_payment_method_types: ["card" as const] }
          : {}),
        customer,
        // Mutually exclusive with `customer` per Stripe's API.
        customer_email: customer ? undefined : options.customerEmail,
        line_items: [
          {
            price_data: {
              currency: intent.currency,
              unit_amount: intent.amount,
              product_data: { name: options.label || "Payment" },
            },
            quantity: 1,
          },
        ],
        payment_intent_data:
          Object.keys(paymentIntentData).length > 0
            ? paymentIntentData
            : undefined,
        success_url: options.returnUrl,
        cancel_url: options.returnUrl,
        metadata: checkoutMetadata,
        // Returns the PaymentIntent object should the session have one. On the
        // pinned API version it never does at creation: Checkout creates it
        // once the buyer pays, so `payment_intent` is null here.
        expand: ["payment_intent"],
      },
      {
        stripeAccount: options.stripeAccount,
        ...(options.idempotencyKey
          ? { idempotencyKey: options.idempotencyKey }
          : {}),
      },
    );

    if (!session.url) {
      throw new AlephaError("Stripe checkout session is missing URL");
    }

    // The session id, as the PaymentIntent does not exist yet. A
    // `checkout.session.*` webhook matches it and upgrades the stored ref to
    // the PaymentIntent it names; until then, capture, void and refund
    // resolve the PaymentIntent from the session.
    const providerRef = session.payment_intent
      ? typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent.id
      : session.id;

    return {
      url: session.url,
      providerRef,
    };
  }

  /**
   * Create a PaymentIntent for the browser to confirm with Payment Element.
   *
   * Unlike {@link createSession} this creates the PaymentIntent directly, with
   * no Checkout Session: the card field lives on the merchant's page and Stripe
   * hosts nothing. `automatic_payment_methods` lets the account's enabled methods
   * decide what the Element offers, which is what makes the Element worth using
   * over a hand-rolled card input.
   *
   * The PaymentIntent id comes back as `providerRef`: the `payment_intent.*`
   * webhooks carry it, and it is what the sweep polls and cancels.
   *
   * The publishable key is required here and only here: a redirect flow never
   * needs it, so it stays optional in the env schema and is checked at the point
   * of use rather than at boot.
   */
  public async createElementSession(
    intent: PaymentIntentEntity,
    options: { stripeAccount?: string } = {},
  ): Promise<ElementSessionResult> {
    const publishableKey = this.env.STRIPE_PUBLISHABLE_KEY;
    if (!publishableKey) {
      throw new AlephaError(
        "STRIPE_PUBLISHABLE_KEY is required to mount Payment Element. " +
          "Set it, or use the redirect flow (createSession), which does not need it.",
      );
    }

    const paymentIntent = await this.stripe.paymentIntents.create(
      {
        amount: intent.amount,
        currency: intent.currency,
        automatic_payment_methods: { enabled: true },
        metadata: { intentId: intent.id },
      },
      options.stripeAccount
        ? { stripeAccount: options.stripeAccount }
        : undefined,
    );

    if (!paymentIntent.client_secret) {
      throw new AlephaError(
        "Stripe PaymentIntent came back without a client_secret",
      );
    }

    return {
      clientSecret: paymentIntent.client_secret,
      publishableKey,
      provider: "stripe",
      providerRef: paymentIntent.id,
    };
  }

  /**
   * The PaymentIntent behind a stored ref. A Checkout session stores its
   * session id (`cs_...`): Checkout creates the PaymentIntent only once the
   * buyer pays, and a capture found by the poll keeps that id, so it is
   * resolved on the same account before any PaymentIntent call.
   */
  protected async resolvePaymentIntentRef(
    providerRef: string,
    requestOptions: { stripeAccount?: string } | undefined,
  ): Promise<string> {
    if (!providerRef.startsWith("cs_")) return providerRef;
    const session = await this.stripe.checkout.sessions.retrieve(
      providerRef,
      undefined,
      requestOptions,
    );
    const paymentIntent = session.payment_intent;
    if (!paymentIntent) {
      throw new AlephaError(
        `Stripe checkout session ${providerRef} has no PaymentIntent yet`,
      );
    }
    return typeof paymentIntent === "string" ? paymentIntent : paymentIntent.id;
  }

  public async capturePayment(
    providerRef: string,
    amount: number,
    options: { stripeAccount?: string } = {},
  ): Promise<void> {
    const requestOptions = options.stripeAccount
      ? { stripeAccount: options.stripeAccount }
      : undefined;
    await this.stripe.paymentIntents.capture(
      await this.resolvePaymentIntentRef(providerRef, requestOptions),
      { amount_to_capture: amount },
      requestOptions,
    );
  }

  public async voidPayment(
    providerRef: string,
    options: { stripeAccount?: string; idempotencyKey?: string } = {},
  ): Promise<void> {
    const paymentIntent = await this.resolvePaymentIntentRef(providerRef, {
      stripeAccount: options.stripeAccount,
    });
    await this.stripe.paymentIntents.cancel(paymentIntent, undefined, {
      stripeAccount: options.stripeAccount,
      ...(options.idempotencyKey
        ? { idempotencyKey: options.idempotencyKey }
        : {}),
    });
  }

  public async refundPayment(
    providerRef: string,
    amount: number,
    options: { stripeAccount?: string; idempotencyKey?: string } = {},
  ): Promise<RefundResult> {
    const paymentIntent = await this.resolvePaymentIntentRef(providerRef, {
      stripeAccount: options.stripeAccount,
    });
    const refund = await this.stripe.refunds.create(
      { payment_intent: paymentIntent, amount },
      {
        stripeAccount: options.stripeAccount,
        ...(options.idempotencyKey
          ? { idempotencyKey: options.idempotencyKey }
          : {}),
      },
    );
    return { providerRef: refund.id };
  }

  public async parseWebhook(request: Request): Promise<WebhookEvent> {
    return this.verifyAndMapWebhook(request, this.env.STRIPE_WEBHOOK_SECRET);
  }

  /**
   * Whether the connected-accounts webhook endpoint is configured.
   */
  public get hasConnectWebhookSecret(): boolean {
    return Boolean(this.env.STRIPE_CONNECT_WEBHOOK_SECRET);
  }

  /**
   * Platform publishable key (`pk_…`) for initializing ConnectJS in the
   * browser (embedded Connect components). `undefined` when unset; callers
   * should fall back to hosted onboarding.
   */
  public get publishableKey(): string | undefined {
    return this.env.STRIPE_PUBLISHABLE_KEY;
  }

  /**
   * Parse a webhook delivered by the `connect: true` endpoint (events
   * emitted by CONNECTED accounts). Same mapping as `parseWebhook`, but
   * verified with STRIPE_CONNECT_WEBHOOK_SECRET, as Stripe signs each
   * endpoint with its own secret. The returned `account` (acct_…) tells a
   * multi-tenant consumer WHICH connected account emitted the event.
   */
  public async parseConnectWebhook(request: Request): Promise<WebhookEvent> {
    const secret = this.env.STRIPE_CONNECT_WEBHOOK_SECRET;
    if (!secret) {
      throw new AlephaError(
        "STRIPE_CONNECT_WEBHOOK_SECRET is not configured: declare the connect webhook endpoint first",
      );
    }
    return this.verifyAndMapWebhook(request, secret);
  }

  protected async verifyAndMapWebhook(
    request: Request,
    secret: string,
  ): Promise<WebhookEvent> {
    const body = await request.text();
    const signature = request.headers.get("stripe-signature");
    if (!signature) {
      throw new AlephaError("Missing stripe-signature header");
    }
    const event = await this.stripe.webhooks.constructEventAsync(
      body,
      signature,
      secret,
      undefined,
      this.getCryptoProvider(),
    );

    const statusMap: Record<string, string> = {
      "payment_intent.succeeded": "captured",
      "payment_intent.amount_capturable_updated": "authorized",
      "payment_intent.payment_failed": "failed",
      "payment_intent.canceled": "failed",
      // Checkout-session events are the only reliable capture signal of a
      // Checkout payment, on every account: its PaymentIntent is created once
      // the buyer pays, so the stored intent ref is the session id, and
      // `payment_intent.succeeded` alone would never match it.
      "checkout.session.completed": "captured",
      "checkout.session.expired": "failed",
      // Delayed-notification methods (SEPA debit, bank transfer) complete the
      // session with `payment_status: "unpaid"` and settle later.
      "checkout.session.async_payment_succeeded": "captured",
      "checkout.session.async_payment_failed": "failed",
    };

    const status = statusMap[event.type] ?? event.type;
    // Present on events delivered by a `connect: true` endpoint.
    const account = (event as { account?: string }).account;
    const object = event.data.object as { object: string; id: string };

    if (object.object === "checkout.session") {
      const session = event.data.object as Stripe.Checkout.Session;
      // `completed` means the buyer finished the form, not that the money
      // arrived: an unpaid completion is left unmapped so the order is not
      // marked paid (stock, invoice, mail) before the funds exist.
      const sessionStatus =
        event.type === "checkout.session.completed" &&
        session.payment_status !== "paid"
          ? event.type
          : status;
      return {
        // The stored ref is the PI when it existed at creation, the session
        // id otherwise (lazy PI): surface both and let the service match.
        providerRef: session.id,
        providerRefAlt:
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : undefined,
        status: sessionStatus,
        account,
        raw: event,
      };
    }

    const paymentIntent = event.data.object as Stripe.PaymentIntent;

    return {
      providerRef: paymentIntent.id,
      status,
      account,
      raw: event,
    };
  }

  public async createPaymentMethod(
    userId: string,
    token: string,
    options: ProviderAccountOptions = {},
  ): Promise<CreatePaymentMethodResult> {
    const customerId = await this.getOrCreateCustomer(userId, options);
    const pm = await this.stripe.paymentMethods.attach(
      token,
      {
        customer: customerId,
      },
      options.stripeAccount
        ? { stripeAccount: options.stripeAccount }
        : undefined,
    );

    return {
      providerRef: pm.id,
      type: pm.type,
      brand: pm.card?.brand,
      last4: pm.card?.last4,
      expMonth: pm.card?.exp_month,
      expYear: pm.card?.exp_year,
    };
  }

  public async deletePaymentMethod(
    providerRef: string,
    options: ProviderAccountOptions = {},
  ): Promise<void> {
    const account = options.stripeAccount
      ? { stripeAccount: options.stripeAccount }
      : undefined;
    try {
      const method = await this.stripe.paymentMethods.retrieve(
        providerRef,
        undefined,
        account,
      );
      if (!method.customer) return;
    } catch (error) {
      const missing = error as { code?: string; statusCode?: number };
      if (missing.code === "resource_missing" && missing.statusCode === 404)
        return;
      throw error;
    }
    await this.stripe.paymentMethods.detach(providerRef, undefined, {
      ...account,
      ...(options.idempotencyKey
        ? { idempotencyKey: options.idempotencyKey }
        : {}),
    });
  }

  /**
   * Create a connected account via the **Accounts v2 API**
   * (`POST /v2/core/accounts`), NOT the legacy `type: "express"` account.
   *
   * The connected account is the merchant of record and bears everything
   * ("we're just software", 0% application fee): it pays Stripe's processing
   * fees (`fees_collector: "stripe"`), is liable for refunds/chargebacks
   * (`losses_collector: "stripe"`), self-collects KYC via Stripe, and gets a
   * full Stripe dashboard (`dashboard: "full"`). It requests the
   * `card_payments` capability so direct charges can be created on it.
   */
  public async createConnectAccount(opts: {
    country?: string;
    email?: string;
    displayName?: string;
    /**
     * Legal structure of the connected account. Drives which KYC Stripe
     * collects during onboarding. Defaults to `"company"` for backward
     * compatibility, but callers SHOULD pass the owner's real structure:
     * e.g. a small French organisation is often a `non_profit` (association loi
     * 1901) or an `individual` (auto-entrepreneur); forcing `"company"`
     * asks for company-registration documents they don't have and dead-ends
     * onboarding.
     */
    entityType?: "company" | "individual" | "non_profit";
    /**
     * Merchant Category Code, prefilled so Stripe skips the business-category
     * question when provided.
     */
    mcc?: string;
    /**
     * Public support website prefill (`configuration.merchant.support.url`).
     */
    supportUrl?: string;
    /**
     * Public support email prefill (`configuration.merchant.support.email`).
     */
    supportEmail?: string;
    /**
     * Public support phone prefill (`configuration.merchant.support.phone`),
     * in E.164 (`+33612345678`).
     */
    supportPhone?: string;
    /**
     * The business's public website (`defaults.profile.business_url`), which
     * Stripe requires before `card_payments` turns on.
     */
    businessUrl?: string;
    /**
     * What the business sells, in a sentence
     * (`defaults.profile.product_description`).
     */
    productDescription?: string;
    /**
     * The legal entity the platform already knows, for a `company` or a
     * `non_profit`: it rides the account token's
     * `identity.business_details`, and onboarding only asks the owner to
     * confirm it. Ignored for an `individual`, whose identity is a person's.
     */
    business?: {
      /** Legal name (raison sociale). */
      registeredName?: string;
      address?: {
        line1: string;
        line2?: string;
        postalCode: string;
        city: string;
        /** ISO 3166-1 alpha-2; defaults to the account's `country`. */
        country?: string;
      };
      /** Business phone, in E.164 (`+33612345678`). */
      phone?: string;
      /**
       * Registration numbers, by Stripe's id type (`fr_siren`, `fr_rna`,
       * `fr_vat`, ...).
       */
      idNumbers?: Array<{ type: string; value: string }>;
    };
    /**
     * Your own tags on the account, returned by {@link getConnectAccount}.
     * A platform that receives every connected account's events on one
     * webhook uses them to route each event to its owner (e.g. which tenant
     * created the account). Not identity data, so it goes on the create
     * directly, not through the account token.
     */
    metadata?: Record<string, string>;
  }): Promise<{ id: string }> {
    // FR/EU platforms (PSD2, verified empirically 2026-06-11 on the Stripe
    // sandbox): creating a v2 account WITH a merchant configuration requires
    // the identity-bearing fields to ride a v2 ACCOUNT TOKEN: a direct
    // create fails with `account_token_required` ("Connect platforms based
    // in FR can only update certain identity information on a v2 account
    // with a merchant configuration via account tokens"). The working shape:
    //  - the TOKEN carries contact_email + display_name + entity_type
    //    (caller-supplied; the hosted/embedded onboarding re-confirms it);
    //  - `identity.country` is NOT tokenizable (per the account-tokens doc)
    //    and goes DIRECTLY on the create, and it is required for the
    //    entity_type/merchant configuration to apply.
    //  - the legal entity the platform knows (`business`) is identity too,
    //    so it rides the same token.
    const country = opts.country?.toLowerCase();
    const entityType = opts.entityType ?? "company";
    const businessDetails =
      entityType === "individual"
        ? undefined
        : this.connectBusinessDetails(opts.business, country);
    const token = await this.stripe.v2.core.accountTokens.create({
      contact_email: opts.email,
      display_name: opts.displayName,
      identity: {
        entity_type: entityType,
        ...(businessDetails ? { business_details: businessDetails } : {}),
      },
    });

    // Merchant config carries non-identity prefill (mcc + public support
    // info): these live on `configuration.merchant`, NOT `identity`, so
    // they go directly on the create (no account token needed). The public
    // profile (website, what is sold) is not identity either.
    const support: { email?: string; url?: string; phone?: string } = {};
    if (opts.supportEmail) support.email = opts.supportEmail;
    if (opts.supportUrl) support.url = opts.supportUrl;
    if (opts.supportPhone) support.phone = opts.supportPhone;
    const profile: { business_url?: string; product_description?: string } = {};
    if (opts.businessUrl) profile.business_url = opts.businessUrl;
    if (opts.productDescription) {
      profile.product_description = opts.productDescription;
    }

    const account = await this.stripe.v2.core.accounts.create({
      account_token: token.id,
      ...(country ? { identity: { country } } : {}),
      dashboard: "full",
      defaults: {
        responsibilities: {
          fees_collector: "stripe",
          losses_collector: "stripe",
        },
        ...(Object.keys(profile).length > 0 ? { profile } : {}),
      },
      configuration: {
        merchant: {
          capabilities: { card_payments: { requested: true } },
          ...(opts.mcc ? { mcc: opts.mcc } : {}),
          ...(Object.keys(support).length > 0 ? { support } : {}),
        },
      },
      include: ["configuration.merchant", "requirements"],
      ...(opts.metadata ? { metadata: opts.metadata } : {}),
    });

    return { id: account.id };
  }

  /**
   * The account token's `identity.business_details` for what the caller
   * knows of a company or a non-profit; `undefined` when it knows nothing,
   * so the token carries no empty object.
   */
  protected connectBusinessDetails(
    business: Parameters<
      StripePaymentProvider["createConnectAccount"]
    >[0]["business"],
    country?: string,
  ):
    | Stripe.V2.Core.AccountTokenCreateParams.Identity.BusinessDetails
    | undefined {
    if (!business) return undefined;
    const details: Stripe.V2.Core.AccountTokenCreateParams.Identity.BusinessDetails =
      {};
    if (business.registeredName) {
      details.registered_name = business.registeredName;
    }
    if (business.phone) details.phone = business.phone;
    if (business.address) {
      const addressCountry = (
        business.address.country ?? country
      )?.toLowerCase();
      details.address = {
        line1: business.address.line1,
        ...(business.address.line2 ? { line2: business.address.line2 } : {}),
        postal_code: business.address.postalCode,
        city: business.address.city,
        ...(addressCountry ? { country: addressCountry } : {}),
      };
    }
    const idNumbers = (business.idNumbers ?? []).filter((n) => n.value);
    if (idNumbers.length > 0) {
      details.id_numbers = idNumbers.map((n) => ({
        type: n.type,
        value: n.value,
      }));
    }
    return Object.keys(details).length > 0 ? details : undefined;
  }

  /**
   * Read a connected account's identity and the `metadata` it was created
   * with (see {@link createConnectAccount}).
   */
  public async getConnectAccount(accountId: string): Promise<{
    id: string;
    displayName?: string;
    metadata: Record<string, string>;
  }> {
    const account = await this.stripe.v2.core.accounts.retrieve(accountId);
    const metadata: Record<string, string> = {};
    for (const [key, value] of Object.entries(account.metadata ?? {})) {
      if (typeof value === "string") {
        metadata[key] = value;
      }
    }
    return {
      id: account.id,
      displayName: account.display_name ?? undefined,
      metadata,
    };
  }

  /**
   * Open an **embedded Connect components** Account Session for a connected
   * account (Accounts v2). Returns the `client_secret` the browser passes to
   * ConnectJS to mount in-app `account-onboarding` / `notification-banner` /
   * `account-management` components, so the owner completes KYC INSIDE the
   * app instead of being redirected off to Stripe-hosted onboarding.
   *
   * Enables all three baseline components by default; pass `components` to
   * narrow. The session is short-lived: mint a fresh one per page load.
   */
  public async createAccountSession(opts: {
    account: string;
    components?: {
      onboarding?: boolean;
      notificationBanner?: boolean;
      management?: boolean;
    };
  }): Promise<{ clientSecret: string }> {
    const c = opts.components ?? {};
    const session = await this.stripe.accountSessions.create({
      account: opts.account,
      components: {
        account_onboarding: { enabled: c.onboarding ?? true },
        notification_banner: { enabled: c.notificationBanner ?? true },
        account_management: { enabled: c.management ?? true },
      },
    });
    return { clientSecret: session.client_secret };
  }

  public async createAccountOnboardingLink(opts: {
    account: string;
    refreshUrl: string;
    returnUrl: string;
  }): Promise<{ url: string }> {
    const link = await this.stripe.v2.core.accountLinks.create({
      account: opts.account,
      use_case: {
        type: "account_onboarding",
        account_onboarding: {
          refresh_url: opts.refreshUrl,
          return_url: opts.returnUrl,
        },
      },
    });
    return { url: link.url };
  }

  public async getConnectAccountStatus(accountId: string): Promise<{
    detailsSubmitted: boolean;
    chargesEnabled: boolean;
    payoutsEnabled: boolean;
  }> {
    const account = await this.stripe.v2.core.accounts.retrieve(accountId, {
      include: ["configuration.merchant", "requirements"],
    });
    // v2 has no flat charges_enabled/details_submitted/payouts_enabled; derive
    // from the merchant card_payments capability status. Only states that occur
    // after onboarding submission count as detailsSubmitted (never pending,
    // unrequested, or unsupported).
    const status =
      account.configuration?.merchant?.capabilities?.card_payments?.status;
    const active = status === "active";
    const detailsSubmitted =
      status === "active" || status === "restricted" || status === "rejected";
    return {
      detailsSubmitted,
      chargesEnabled: active,
      payoutsEnabled: active,
    };
  }

  public async retrieveSavedPaymentMethod(
    userId: string,
    providerRef: string,
    options: ProviderAccountOptions = {},
  ): Promise<CreatePaymentMethodResult | null> {
    const account = options.stripeAccount
      ? { stripeAccount: options.stripeAccount }
      : undefined;
    let intent: Stripe.PaymentIntent | Stripe.SetupIntent;
    if (providerRef.startsWith("cs_")) {
      const session = await this.stripe.checkout.sessions.retrieve(
        providerRef,
        { expand: ["setup_intent", "payment_intent"] },
        account,
      );
      if (session.status !== "complete") return null;
      const reference =
        session.mode === "setup"
          ? session.setup_intent
          : session.payment_intent;
      if (!reference) return null;
      intent =
        typeof reference !== "string"
          ? reference
          : session.mode === "setup"
            ? await this.stripe.setupIntents.retrieve(
                reference,
                undefined,
                account,
              )
            : await this.stripe.paymentIntents.retrieve(
                reference,
                undefined,
                account,
              );
    } else {
      intent = await this.stripe.paymentIntents.retrieve(
        providerRef,
        undefined,
        account,
      );
    }
    if (intent.status !== "succeeded") return null;
    if (
      intent.object === "payment_intent" &&
      intent.setup_future_usage !== "off_session"
    )
      return null;
    const customer = await this.getOrCreateCustomer(userId, options);
    const customerId =
      typeof intent.customer === "string"
        ? intent.customer
        : intent.customer?.id;
    if (customerId !== customer)
      throw new AlephaError("Saved card belongs to another customer");
    if (!intent.payment_method) return null;
    const method =
      typeof intent.payment_method === "string"
        ? await this.stripe.paymentMethods.retrieve(
            intent.payment_method,
            undefined,
            account,
          )
        : intent.payment_method;
    const methodCustomer =
      typeof method.customer === "string"
        ? method.customer
        : method.customer?.id;
    if (methodCustomer !== customer || method.type !== "card")
      throw new AlephaError("Setup did not save a card for this customer");
    return {
      providerRef: method.id,
      type: method.type,
      brand: method.card?.brand,
      last4: method.card?.last4,
      expMonth: method.card?.exp_month,
      expYear: method.card?.exp_year,
    };
  }

  public async createSetupSession(
    userId: string,
    options: SetupSessionOptions,
  ): Promise<CreateSessionResult> {
    const customer = await this.getOrCreateCustomer(userId, options);
    const session = await this.stripe.checkout.sessions.create(
      {
        mode: "setup",
        ...(options.currency ? { currency: options.currency } : {}),
        customer,
        allowed_payment_method_types: ["card"],
        success_url: options.returnUrl,
        cancel_url: options.returnUrl,
        metadata: { ...options.metadata, alepha_user_id: userId },
        setup_intent_data: {
          metadata: { ...options.metadata, alepha_user_id: userId },
        },
      },
      options.stripeAccount
        ? { stripeAccount: options.stripeAccount }
        : undefined,
    );
    if (!session.url)
      throw new AlephaError("Stripe setup session is missing URL");
    return { url: session.url, providerRef: session.id };
  }

  public async chargeOffSession(
    userId: string,
    paymentMethodRef: string,
    amount: number,
    options: OffSessionOptions,
  ): Promise<OffSessionResult> {
    if (!Number.isSafeInteger(amount) || amount <= 0)
      throw new AlephaError("Charge amount must be a positive integer");
    const customer = await this.getOrCreateCustomer(userId, options);
    try {
      const intent = await this.stripe.paymentIntents.create(
        {
          amount,
          currency: options.currency ?? "eur",
          customer,
          payment_method: paymentMethodRef,
          off_session: true,
          confirm: true,
          ...(options.applicationFeeAmount
            ? { application_fee_amount: options.applicationFeeAmount }
            : {}),
          metadata: options.metadata,
        },
        {
          ...(options.stripeAccount
            ? { stripeAccount: options.stripeAccount }
            : {}),
          ...(options.idempotencyKey
            ? { idempotencyKey: options.idempotencyKey }
            : {}),
        },
      );
      if (
        intent.status !== "succeeded" &&
        intent.status !== "requires_action" &&
        intent.status !== "requires_payment_method" &&
        intent.status !== "canceled"
      ) {
        throw new AlephaError(
          `Off-session charge ${intent.id} has unresolved status ${intent.status}`,
        );
      }
      return {
        status:
          intent.status === "succeeded"
            ? "succeeded"
            : intent.status === "requires_action"
              ? "requires_action"
              : "failed",
        providerRef: intent.id,
      };
    } catch (error) {
      const failure = error as Stripe.errors.StripeCardError;
      if (failure.type !== "StripeCardError") throw error;
      return {
        status:
          failure.code === "authentication_required"
            ? "requires_action"
            : "failed",
        providerRef: failure.payment_intent?.id,
        code: failure.code,
      };
    }
  }

  public async createCheckoutSetup(opts: {
    successUrl: string;
    cancelUrl: string;
    currency?: string;
    customerEmail?: string;
    customerId?: string;
    metadata?: Record<string, string>;
  }): Promise<{ url: string; sessionId: string }> {
    const session = await this.stripe.checkout.sessions.create({
      mode: "setup",
      ...(opts.currency
        ? { currency: opts.currency }
        : { allowed_payment_method_types: ["card"] }),
      success_url: opts.successUrl,
      cancel_url: opts.cancelUrl,
      customer: opts.customerId,
      customer_email: opts.customerId ? undefined : opts.customerEmail,
      metadata: opts.metadata,
    });
    if (!session.url) {
      throw new AlephaError("Stripe Checkout session created without url");
    }
    return { url: session.url, sessionId: session.id };
  }

  /**
   * A Checkout session in `subscription` mode.
   *
   * On the platform account by default (billing a customer of the platform).
   * With `stripeAccount` it runs on that CONNECTED account instead (a direct
   * subscription: the account bills its own customer, who is created there),
   * which is how a connected merchant sells recurring plans or pays a price
   * in installments.
   *
   * `oneOffItems` are one-time prices charged with the first invoice only
   * (a setup fee), next to the recurring price.
   *
   * `trialPeriodDays` starts the subscription with a free trial: the card is
   * still collected, and the first invoice comes when the trial ends.
   * `automaticTax` asks Stripe Tax to compute the tax, which needs the price's
   * `taxBehavior` and a customer address, so it goes with
   * `billingAddressCollection: "required"`. `taxIdCollection` lets a business
   * enter its VAT number (an EU business with a valid one is reverse-charged).
   * For a known `customerId`, the address and name Checkout collects are
   * saved back onto that customer, which Stripe requires for both.
   */
  public async createCheckoutSubscription(opts: {
    priceId?: string;
    priceData?: {
      currency: string;
      unitAmount: number;
      interval: "day" | "week" | "month" | "year";
      /** Bill every `intervalCount` intervals (3 months = quarterly). */
      intervalCount?: number;
      productName: string;
      /** Whether `unitAmount` excludes or includes tax (Stripe Tax needs it). */
      taxBehavior?: "exclusive" | "inclusive";
    };
    oneOffItems?: Array<{
      currency: string;
      unitAmount: number;
      productName: string;
    }>;
    successUrl: string;
    cancelUrl: string;
    customerEmail?: string;
    customerId?: string;
    metadata?: Record<string, string>;
    stripeAccount?: string;
    trialPeriodDays?: number;
    automaticTax?: boolean;
    taxIdCollection?: boolean;
    billingAddressCollection?: "auto" | "required";
  }): Promise<{ url: string; sessionId: string }> {
    const line_items: Stripe.Checkout.SessionCreateParams.LineItem[] =
      opts.priceData
        ? [
            {
              quantity: 1,
              price_data: {
                currency: opts.priceData.currency,
                unit_amount: opts.priceData.unitAmount,
                recurring: {
                  interval: opts.priceData.interval,
                  ...(opts.priceData.intervalCount
                    ? { interval_count: opts.priceData.intervalCount }
                    : {}),
                },
                product_data: { name: opts.priceData.productName },
                ...(opts.priceData.taxBehavior
                  ? { tax_behavior: opts.priceData.taxBehavior }
                  : {}),
              },
            },
          ]
        : [{ price: opts.priceId as string, quantity: 1 }];
    for (const item of opts.oneOffItems ?? []) {
      line_items.push({
        quantity: 1,
        price_data: {
          currency: item.currency,
          unit_amount: item.unitAmount,
          product_data: { name: item.productName },
        },
      });
    }
    const session = await this.stripe.checkout.sessions.create(
      {
        mode: "subscription",
        line_items,
        success_url: opts.successUrl,
        cancel_url: opts.cancelUrl,
        customer: opts.customerId,
        customer_email: opts.customerId ? undefined : opts.customerEmail,
        metadata: opts.metadata,
        subscription_data:
          opts.metadata || opts.trialPeriodDays
            ? {
                ...(opts.metadata ? { metadata: opts.metadata } : {}),
                ...(opts.trialPeriodDays
                  ? { trial_period_days: opts.trialPeriodDays }
                  : {}),
              }
            : undefined,
        ...(opts.automaticTax ? { automatic_tax: { enabled: true } } : {}),
        ...(opts.taxIdCollection
          ? { tax_id_collection: { enabled: true } }
          : {}),
        ...(opts.billingAddressCollection
          ? { billing_address_collection: opts.billingAddressCollection }
          : {}),
        ...(opts.customerId && (opts.automaticTax || opts.taxIdCollection)
          ? { customer_update: { address: "auto", name: "auto" } }
          : {}),
      },
      opts.stripeAccount ? { stripeAccount: opts.stripeAccount } : undefined,
    );
    if (!session.url) {
      throw new AlephaError("Stripe Checkout session created without url");
    }
    return { url: session.url, sessionId: session.id };
  }

  /**
   * Change the price of a single-item subscription, from its next invoice.
   *
   * The item's current price is replaced by an inline one with the new
   * `unitAmount` and everything else carried over: the same product,
   * currency, interval and tax behavior. Never prorated: the change neither
   * credits nor bills the rest of the current period (or trial), so the new
   * amount simply appears on the next invoice. `0` is a valid amount: the
   * subscription keeps running on free invoices.
   *
   * ⚠️ A subscription made by Checkout with an inline `product_data` sits on
   * a product Stripe created itself and marked INACTIVE: Stripe refuses a
   * `price_data` on it ("marked as inactive") and refuses to reactivate it
   * ("created by Stripe automatically and cannot be updated"). For such a
   * product (or a deleted one) the new price is created with `prices.create`
   * and `product_data` of the same name, which gives an active product, and
   * the item moves to that price.
   */
  public async updateSubscriptionPrice(
    subscriptionId: string,
    unitAmount: number,
    opts: { stripeAccount?: string } = {},
  ): Promise<Stripe.Subscription> {
    const account = opts.stripeAccount
      ? { stripeAccount: opts.stripeAccount }
      : undefined;
    const subscription = await this.stripe.subscriptions.retrieve(
      subscriptionId,
      { expand: ["items.data.price.product"] },
      account,
    );
    const items = subscription.items?.data ?? [];
    if (items.length !== 1) {
      throw new AlephaError(
        `Subscription ${subscriptionId} has ${items.length} items; only a single-item subscription can change price`,
      );
    }
    const [item] = items;
    const price = item.price;
    if (!price.recurring) {
      throw new AlephaError(
        `Subscription ${subscriptionId} holds a non-recurring price`,
      );
    }
    const recurring = {
      interval: price.recurring.interval,
      interval_count: price.recurring.interval_count,
    };
    const taxBehavior =
      price.tax_behavior && price.tax_behavior !== "unspecified"
        ? { tax_behavior: price.tax_behavior }
        : {};
    const ref = price.product;
    const usable =
      typeof ref === "string" || ("active" in ref && ref.active !== false);
    if (!usable) {
      const name = "name" in ref && ref.name ? ref.name : "Subscription";
      const created = await this.stripe.prices.create(
        {
          currency: price.currency,
          unit_amount: unitAmount,
          recurring,
          product_data: { name },
          ...taxBehavior,
        },
        account,
      );
      return this.stripe.subscriptions.update(
        subscriptionId,
        {
          items: [{ id: item.id, price: created.id }],
          proration_behavior: "none",
        },
        account,
      );
    }
    return this.stripe.subscriptions.update(
      subscriptionId,
      {
        items: [
          {
            id: item.id,
            price_data: {
              currency: price.currency,
              product: typeof ref === "string" ? ref : ref.id,
              unit_amount: unitAmount,
              recurring,
              ...taxBehavior,
            },
          },
        ],
        proration_behavior: "none",
      },
      account,
    );
  }

  public async retrieveSubscription(
    subscriptionId: string,
    opts: { stripeAccount?: string } = {},
  ): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.retrieve(
      subscriptionId,
      undefined,
      opts.stripeAccount ? { stripeAccount: opts.stripeAccount } : undefined,
    );
  }

  public async cancelSubscription(
    subscriptionId: string,
    opts: { atPeriodEnd?: boolean; stripeAccount?: string } = {},
  ): Promise<Stripe.Subscription> {
    const account = opts.stripeAccount
      ? { stripeAccount: opts.stripeAccount }
      : undefined;
    if (opts.atPeriodEnd === false) {
      return this.stripe.subscriptions.cancel(
        subscriptionId,
        undefined,
        account,
      );
    }
    return this.stripe.subscriptions.update(
      subscriptionId,
      { cancel_at_period_end: true },
      account,
    );
  }

  /**
   * Schedule a subscription to end at `cancelAt` (epoch seconds), or clear
   * the schedule with `null`. A subscription paid in N installments ends
   * right after the Nth: Checkout cannot set this, so it is set once the
   * subscription exists.
   *
   * Never prorated: ending a schedule must neither credit the customer for
   * the rest of a period nor bill a partial one.
   */
  public async setSubscriptionCancelAt(
    subscriptionId: string,
    cancelAt: number | null,
    opts: { stripeAccount?: string } = {},
  ): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.update(
      subscriptionId,
      { cancel_at: cancelAt ?? "", proration_behavior: "none" },
      opts.stripeAccount ? { stripeAccount: opts.stripeAccount } : undefined,
    );
  }

  public async createBillingPortalSession(opts: {
    customerId: string;
    returnUrl: string;
  }): Promise<{ url: string }> {
    const session = await this.stripe.billingPortal.sessions.create({
      customer: opts.customerId,
      return_url: opts.returnUrl,
    });
    return { url: session.url };
  }

  /**
   * Verify + construct a Stripe webhook event using the platform-level
   * webhook secret (STRIPE_WEBHOOK_SECRET). Connect events are verified by
   * {@link parseConnectWebhook} instead.
   */
  public async constructPlatformEvent(
    rawBody: string,
    signature: string,
  ): Promise<Stripe.Event> {
    return this.stripe.webhooks.constructEventAsync(
      rawBody,
      signature,
      this.env.STRIPE_WEBHOOK_SECRET,
      undefined,
      this.getCryptoProvider(),
    );
  }

  /**
   * The reconciliation poll: map the live Stripe state of a checkout
   * session or PaymentIntent to the webhook vocabulary, so a lost
   * webhook can be synthesized instead of stranding a paid checkout.
   *
   * A direct charge lives on the connected account only: without
   * `stripeAccount`, Stripe answers `resource_missing` for it.
   */
  public async retrieveSessionStatus(
    providerRef: string,
    options: { stripeAccount?: string } = {},
  ): Promise<"authorized" | "captured" | "failed" | null> {
    const requestOptions = options.stripeAccount
      ? { stripeAccount: options.stripeAccount }
      : undefined;
    try {
      let paymentIntentRef = providerRef;
      if (providerRef.startsWith("cs_")) {
        const session = await this.stripe.checkout.sessions.retrieve(
          providerRef,
          undefined,
          requestOptions,
        );
        if (session.payment_status === "paid") {
          return "captured";
        }
        // A completed manual-capture session is unpaid: its PaymentIntent
        // holds the authorization. So is one awaiting a delayed payment.
        if (session.status !== "complete" || !session.payment_intent) {
          return session.status === "expired" ? "failed" : null;
        }
        paymentIntentRef =
          typeof session.payment_intent === "string"
            ? session.payment_intent
            : session.payment_intent.id;
      }

      const intent = await this.stripe.paymentIntents.retrieve(
        paymentIntentRef,
        undefined,
        requestOptions,
      );
      switch (intent.status) {
        case "succeeded":
          return "captured";
        case "requires_capture":
          return "authorized";
        case "canceled":
          return "failed";
        default:
          return null;
      }
    } catch (error) {
      this.log.warn(
        `Failed to retrieve Stripe status for ${providerRef}`,
        error,
      );
      return null;
    }
  }

  public async expireSession(
    providerRef: string,
    options: { stripeAccount?: string } = {},
  ): Promise<void> {
    const requestOptions = options.stripeAccount
      ? { stripeAccount: options.stripeAccount }
      : undefined;
    try {
      if (providerRef.startsWith("cs_")) {
        // A lazily created PaymentIntent stores the session id itself, and
        // `sessions.list({ payment_intent })` rejects that filter.
        await this.stripe.checkout.sessions.expire(
          providerRef,
          undefined,
          requestOptions,
        );
        return;
      }
      const sessions = await this.stripe.checkout.sessions.list(
        { payment_intent: providerRef, limit: 1 },
        requestOptions,
      );
      if (sessions.data.length > 0) {
        await this.stripe.checkout.sessions.expire(
          sessions.data[0].id,
          undefined,
          requestOptions,
        );
        return;
      }
      // No Checkout session owns it: a Payment Element PaymentIntent. It
      // never expires on its own, so an abandoned one stays confirmable
      // until it is cancelled here.
      await this.stripe.paymentIntents.cancel(
        providerRef,
        { cancellation_reason: "abandoned" },
        requestOptions,
      );
    } catch (error) {
      this.log.warn(
        `Failed to expire Stripe session for ${providerRef}`,
        error,
      );
    }
  }
}
