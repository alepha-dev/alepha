import { type Infer, z } from "alepha";

/**
 * An agent account out of credit (#Q5162): its provider stopped a job of it
 * for want of credit ("Credit balance is too low"), and Lore starts no job
 * on it until it works again.
 *
 * - `at` is when the first job stopped, `reason` what it said.
 * - `jobId` is the job that stopped last.
 * - `retryAt` is when one job may try it again: a job started then is the
 *   probe, and a probe that stops out of credit again pushes `retryAt`
 *   further (`strikes`, a doubling backoff).
 *
 * It ends when a job of the account succeeds, or when a member verifies the
 * account by hand once it is topped up.
 */
export const accountExhaustionSchema = z.object({
  at: z.string().max(40),
  reason: z.string().max(500),
  jobId: z.string().max(40).optional(),
  retryAt: z.string().max(40),
  strikes: z.integer().min(1),
});

export type AccountExhaustion = Infer<typeof accountExhaustionSchema>;
