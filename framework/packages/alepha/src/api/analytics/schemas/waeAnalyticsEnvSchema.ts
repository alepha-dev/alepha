import { z } from "alepha";

/**
 * `CLOUDFLARE_ANALYTICS_DATASET` is the dataset name: the table spliced into
 * `FROM` for reads, and what selects this provider. The write binding is not
 * looked up under it: that is the fixed `BINDING` on `WaeAnalyticsProvider`.
 * All three variables are `.optional()` so the provider can be registered (and
 * constructed) in non-Workers contexts, Node `yarn start`, build-time
 * introspection, under `alepha.isTest()` where it is never selected, without
 * forcing every dev to set them.
 */
export const waeAnalyticsEnvSchema = z.object({
  CLOUDFLARE_ANALYTICS_DATASET: z
    .text({
      secret: false,
      description:
        "Analytics Engine dataset name, the SQL FROM table for reads (writes go through the `ANALYTICS` binding). Unset means this provider is never selected; see index.workerd.ts.",
    })
    .optional(),
  CLOUDFLARE_ACCOUNT_ID: z
    .text({
      description:
        "Cloudflare account id, for the Analytics Engine SQL read API (there is no read binding - see AnalyticsEngineSql).",
    })
    .optional(),
  // Deliberately NOT named CLOUDFLARE_API_TOKEN: wrangler treats that name as
  // its own credential, so setting it in .env.<env> makes `wrangler auth token`
  // return this read-only token and every provisioning call fails with an
  // authentication error.
  CLOUDFLARE_ANALYTICS_TOKEN: z
    .text({
      description:
        "API token scoped to Account Analytics Read, for the Analytics Engine SQL read API. Never a deploy credential.",
    })
    .optional(),
});
