import { z } from "alepha";

/**
 * Environment variables for Cloudflare email configuration.
 *
 * `EMAIL_FROM` is `optional` at the schema level so the provider can be
 * registered (and constructed) in non-Workers contexts — Node `yarn
 * start`, build-time introspection, etc. — without forcing every dev to
 * set it. `send()` re-checks at call time and throws a clear error if
 * it's missing then.
 */
export const cloudflareEmailEnvSchema = z.object({
  EMAIL_FROM: z
    .text({
      // On the From header of every mail this app sends.
      secret: false,
      description:
        "Default sender (a verified sender address). Accepts a bare address or an RFC 5322 display-name form, e.g. `Lore <noreply@lore.alepha.dev>`.",
    })
    .optional(),
  CLOUDFLARE_ACCOUNT_ID: z
    .text({
      description:
        "Cloudflare account id. Only needed off Workers, where the REST API stands in for the `SEND_EMAIL` binding.",
    })
    .optional(),
  CLOUDFLARE_API_TOKEN: z
    .text({
      description:
        "Cloudflare API token with the Email Sending scope. Only needed off Workers, alongside `CLOUDFLARE_ACCOUNT_ID`.",
    })
    .optional(),
});
