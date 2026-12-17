import { $error, z } from "alepha";

/**
 * A Cloudflare API call that did not do what was asked, with Cloudflare's
 * own answer. Shown on the host, never swallowed (#Q4859); never carries the
 * token, which the calls take as an argument and nothing here keeps.
 */
export const CloudflareApiError = $error({
  name: "CLOUDFLARE_API_ERROR",
  schema: z.object({
    what: z.string(),
    answer: z.object({
      ok: z.boolean(),
      status: z.number(),
      errors: z.array(z.number()),
      result: z.record(z.string(), z.any()).optional(),
      data: z.any().optional(),
    }),
  }),
  message: ({ what, answer }) =>
    answer.status === 0
      ? `${what}: Cloudflare could not be reached`
      : `${what}: Cloudflare answered ${answer.status}${
          answer.errors.length ? ` (error ${answer.errors.join(", ")})` : ""
        }`,
});

export type CloudflareApiError = InstanceType<typeof CloudflareApiError>;
