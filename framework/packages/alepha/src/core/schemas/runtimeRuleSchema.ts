import { z } from "../providers/ZodProvider.ts";

/**
 * One runtime rule's settings, the same shape in every module's rules atom
 * (`alepha.server.rules.options`, `alepha.orm.rules.options`): on or off, the
 * limit, a wider limit for a cold start, and what it does not judge.
 */
export const runtimeRuleSchema = z.object({
  enabled: z.boolean().describe("Whether the rule judges anything."),
  limit: z
    .number()
    .min(0)
    .describe("The limit, in the rule's unit. Crossing it is a violation."),
  coldStartLimit: z
    .number()
    .min(0)
    .describe(
      "The limit for a cold start: the first hit of a route on this instance, or a hit just after the app became ready. Defaults to the limit.",
    )
    .optional(),
  exclude: z
    .array(z.text())
    .describe(
      "Route patterns the rule never judges: `/api/reports`, or a prefix as `/api/admin/*`.",
    )
    .optional(),
  excludeMethods: z
    .array(z.text())
    .describe("HTTP methods the rule never judges (`OPTIONS`).")
    .optional(),
});
