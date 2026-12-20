import { z } from "alepha";

/**
 * What Land now answers (#Q5101, #E246): the landing job it started.
 */
export const landNowResponseSchema = z.object({
  /**
   * `landing`: the landing job started, or queued behind a running one.
   */
  outcome: z.enum(["landing"]),
  /**
   * The landing job, when one started.
   */
  jobId: z.uuid().optional(),
});
