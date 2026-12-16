import { type Infer, z } from "alepha";

/**
 * One rate-limit window of an agent account, as its last job reported it
 * (#Q5010): Claude Code's stream-json `rate_limit_event` names the window
 * (`five_hour`, `seven_day`, a per-model one), its status and, since late
 * 2026, its utilization and reset time; a Copilot account's is `monthly`,
 * which Bay reports at a job's end (#Q5257). Kept on the account so its page can
 * draw the same bar as a host's sign-in, "as of" `seenAt`, since it is the
 * last job's value and not a live read.
 */
export const accountQuotaWindowSchema = z.object({
  window: z.string().max(40),
  /**
   * `allowed`, `allowed_warning` or `rejected`: a rejected window refuses
   * the account's jobs until `resetsAt`.
   */
  status: z.string().max(32),
  /**
   * From 0 to 1. Absent when the event carried none: the last known value
   * stands then.
   */
  utilization: z.number().min(0).max(1).optional(),
  resetsAt: z.string().max(40).optional(),
  /**
   * The plan is paying past this window (`isUsingOverage`): a rejected
   * window then refuses nothing.
   */
  overage: z.boolean().optional(),
  seenAt: z.string().max(40),
});

export type AccountQuotaWindow = Infer<typeof accountQuotaWindowSchema>;
