import type { PaymentIntentEntity } from "../entities/paymentIntents.ts";

export interface CreateSessionResult {
  url: string;
  providerRef: string;
}

export interface RefundResult {
  providerRef: string;
}

export interface WebhookEvent {
  providerRef: string;
  /**
   * Secondary reference to try when `providerRef` matches no stored intent.
   * Checkout-session events carry BOTH a session id and a PaymentIntent id,
   * while the stored intent ref is whichever existed at session-creation
   * time (the PI when eager, the session id when the PSP creates the PI
   * lazily, e.g. Stripe Checkout on connected accounts).
   */
  providerRefAlt?: string;
  status: string;
  /**
   * PSP account that emitted the event, when delivered by a
   * connected-accounts endpoint (Stripe: `acct_…` on `connect: true`
   * endpoints). Lets multi-tenant consumers route the event to the right
   * tenant before resolving the intent.
   */
  account?: string;
  raw: unknown;
}

/**
 * What a browser needs to mount the PSP's own card field, rather than being
 * redirected to its hosted page.
 */
export interface ElementSessionResult {
  /**
   * Per-payment secret the PSP's browser SDK confirms against.
   */
  clientSecret: string;
  /**
   * Browser-safe key for the SDK. Never a secret key.
   */
  publishableKey: string;
  /**
   * Which SDK the browser should load, `"stripe"`, `"mollie"`, … The front end
   * dispatches on it, so swapping PSP changes no component code.
   */
  provider: string;
  /**
   * The PSP's own reference for the payment the browser confirms (Stripe: the
   * PaymentIntent id). Stored on the intent like a redirect session's ref:
   * webhooks are matched on it, and the stale-intent sweep polls and expires
   * through it.
   */
  providerRef: string;
}

/**
 * Where a PSP call runs. Every call about an intent names the sub-account its
 * session was created on (recorded as `providerAccount`): a Stripe direct
 * charge lives on the connected account only, and the platform account
 * cannot see it.
 */
export interface ProviderAccountOptions {
  /**
   * Stripe connected account (`acct_…`). Omitted for the platform account.
   */
  stripeAccount?: string;
  idempotencyKey?: string;
}

export interface CreatePaymentMethodResult {
  providerRef: string;
  type: string;
  brand?: string;
  last4?: string;
  expMonth?: number;
  expYear?: number;
}

export interface SetupSessionOptions extends ProviderAccountOptions {
  returnUrl: string;
  currency?: string;
  metadata?: Record<string, string>;
}

export interface OffSessionOptions extends ProviderAccountOptions {
  currency?: string;
  applicationFeeAmount?: number;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
}

export interface OffSessionResult {
  status: "succeeded" | "requires_action" | "failed";
  providerRef?: string;
  code?: string;
}

export abstract class PaymentProvider {
  abstract retrieveSavedPaymentMethod(
    userId: string,
    providerRef: string,
    options?: ProviderAccountOptions,
  ): Promise<CreatePaymentMethodResult | null>;
  abstract createSetupSession(
    userId: string,
    options: SetupSessionOptions,
  ): Promise<CreateSessionResult>;
  abstract chargeOffSession(
    userId: string,
    paymentMethodRef: string,
    amount: number,
    options: OffSessionOptions,
  ): Promise<OffSessionResult>;

  /**
   * Create a checkout session with the PSP.
   * Returns a URL to redirect the user to, and the PSP's reference ID.
   */
  abstract createSession(
    intent: PaymentIntentEntity,
    options: {
      returnUrl: string;
      authorize?: boolean;
      saveCard?: boolean;
      stripeAccount?: string;
      applicationFeeAmount?: number;
      idempotencyKey?: string;
      /**
       * Pre-fill the payer's email on the hosted checkout page.
       */
      customerEmail?: string;
      /**
       * What the payer sees they are paying for on the hosted checkout page
       * (the line item's name). A provider without one ignores it.
       */
      label?: string;
    },
  ): Promise<CreateSessionResult>;

  /**
   * Create a session the browser can mount a card field against, keeping the
   * payer on the merchant's own domain.
   *
   * **Optional on purpose.** Not every PSP has an embeddable field, and those
   * that do expose incompatible SDKs, Stripe's Payment Element and Mollie's
   * Components share no API. Declaring this as an optional method rather than a
   * required one is what keeps the abstraction honest: a consumer asks whether
   * the installed provider has it, instead of calling something that silently
   * does nothing.
   *
   * A provider that does not implement it is used through
   * {@link createSession}, a redirect, which every PSP supports.
   */
  createElementSession?(
    intent: PaymentIntentEntity,
    options?: { stripeAccount?: string },
  ): Promise<ElementSessionResult>;

  /**
   * Capture a previously authorized payment.
   * Amount can differ from the original authorization (partial capture).
   */
  abstract capturePayment(
    providerRef: string,
    amount: number,
    options?: ProviderAccountOptions,
  ): Promise<void>;

  /**
   * Void/cancel a previously authorized payment before capture.
   */
  abstract voidPayment(
    providerRef: string,
    options?: ProviderAccountOptions,
  ): Promise<void>;

  /**
   * Refund a captured payment (partial or full).
   */
  abstract refundPayment(
    providerRef: string,
    amount: number,
    options?: ProviderAccountOptions,
  ): Promise<RefundResult>;

  /**
   * Parse and verify the authenticity of an incoming PSP webhook request.
   *
   * Implementations MUST establish authenticity before returning. Two
   * common strategies, both acceptable:
   *
   * - Signature verification (Stripe, Adyen): verify an HMAC header
   *   against the raw body using a shared secret. Throw if invalid.
   * - Re-fetch (Mollie, legacy webhooks): the body only carries an id;
   *   call back into the PSP API with your authenticated client to
   *   fetch the real resource state. The fetch itself is the auth,
   *   an attacker can POST a fake id but cannot influence the result.
   *
   * Throw an error if authenticity cannot be established. This endpoint
   * has no $secure middleware; provider verification is its only auth.
   */
  abstract parseWebhook(request: Request): Promise<WebhookEvent>;

  /**
   * Store a payment method token with the PSP and return the saved
   * instrument's reference. Implementations that don't support
   * tokenize-then-attach (e.g. Mollie, where mandates are created by
   * making a "first" payment) MAY throw to signal the host app to use
   * the checkout flow with `setup_future_usage`-style options instead.
   */
  abstract createPaymentMethod(
    userId: string,
    token: string,
    options?: ProviderAccountOptions,
  ): Promise<CreatePaymentMethodResult>;

  /**
   * Delete a stored payment method from the PSP. Implementations that
   * don't manage payment methods directly MAY no-op.
   */
  abstract deletePaymentMethod(
    providerRef: string,
    options?: ProviderAccountOptions,
  ): Promise<void>;

  /**
   * Expire/cancel a checkout session on the PSP side.
   * Called during stale session cleanup.
   *
   * `providerRef` is whatever the session stored: a redirect session's ref, or
   * an embedded session's payment. Either way, the payer must no longer be
   * able to complete it afterwards.
   */
  abstract expireSession(
    providerRef: string,
    options?: ProviderAccountOptions,
  ): Promise<void>;

  /**
   * Ask the PSP for the current status of a session/intent, mapped to the
   * webhook vocabulary. This is the reconciliation path for deployments
   * where webhooks are missing or unreliable (e.g. Mollie without
   * `MOLLIE_WEBHOOK_URL`): a poller can synthesize the transition the
   * webhook never delivered.
   *
   * Non-abstract on purpose: `null` means "this provider cannot be
   * polled", and reconciliation quietly does nothing. Providers SHOULD
   * override it.
   */
  public async retrieveSessionStatus(
    providerRef: string,
    options?: ProviderAccountOptions,
  ): Promise<"authorized" | "captured" | "failed" | null> {
    void providerRef;
    void options;
    return null;
  }
}
