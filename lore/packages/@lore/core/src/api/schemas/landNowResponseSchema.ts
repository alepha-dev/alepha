import { z } from "alepha";

/**
 * What Land now and Land the PR answer (#Q5101): what Lore did, and the
 * landing job when one started.
 */
export const landNowResponseSchema = z.object({
  /**
   * `merged`: the App merged a lone pull request; `auto-merge`: it turned
   * GitHub's auto-merge on instead; `landing`: a batch opened and its
   * landing job started; `waiting`: a lone pull request whose checks still
   * run, landed when they pass.
   */
  outcome: z.enum(["merged", "auto-merge", "landing", "waiting"]),
  /**
   * The landing job, when one started.
   */
  jobId: z.uuid().optional(),
});
