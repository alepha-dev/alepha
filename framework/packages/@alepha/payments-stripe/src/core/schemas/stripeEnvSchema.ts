import { type Infer, z } from "alepha";

export const stripeEnvSchema = z.object({
  STRIPE_SECRET_KEY: z.string(),
  /**
   * Platform publishable key (`pk_…`). Browser-safe; needed to initialize
   * ConnectJS for embedded Connect components (in-app onboarding). Optional:
   * platforms that only use hosted onboarding / server-side charges don't
   * need it, and consumers should fall back to the hosted flow when unset.
   */
  // Publishable by name: it is handed to the browser to mount Payment
  // Element. The secret half is STRIPE_SECRET_KEY.
  STRIPE_PUBLISHABLE_KEY: z.string().meta({ secret: false }).optional(),
  STRIPE_WEBHOOK_SECRET: z.string(),
  /**
   * Signing secret of the `connect: true` webhook endpoint (events emitted
   * BY CONNECTED ACCOUNTS: direct charges, Checkout on a connected
   * account). Distinct from STRIPE_WEBHOOK_SECRET, which signs the
   * platform-account endpoint. Optional: platforms without Connect (or
   * before the endpoint is declared) simply can't parse connect webhooks.
   */
  STRIPE_CONNECT_WEBHOOK_SECRET: z.string().optional(),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof stripeEnvSchema>> {}
}
