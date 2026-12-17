import { type Infer, z } from "alepha";

/**
 * A runtime rule violation, carried beside an error report: the rule crossed,
 * what was measured against which limit, and whether the limit was the
 * cold-start one.
 *
 * Typed rather than squeezed into the error's `context`, whose values are
 * identifiers only: a measure and a limit are numbers, and the sink stores and
 * shows them as such. Its presence is also what tells a violation apart from a
 * crash.
 *
 * Optional, and it stays optional: an older sender sends none, and only a
 * server reports one (the proxy drops it from a browser's report).
 */
export const sigilViolation = z.object({
  rule: z.string().max(100),
  measured: z.number(),
  limit: z.number(),
  unit: z.string().max(20),
  coldStart: z.boolean(),
});

export type SigilViolation = Infer<typeof sigilViolation>;
