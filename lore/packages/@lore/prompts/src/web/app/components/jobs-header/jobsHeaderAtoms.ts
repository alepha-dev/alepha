import { $atom, z } from "alepha";

/**
 * The jobs this tab started (#Q4514), so the header's jobs button names the
 * one that ends: in memory, gone with the tab, and never another member's
 * or another tab's.
 */
export const jobsStartedHereAtom = $atom({
  name: "lore.prompts.jobsStartedHere",
  schema: z.array(z.string()),
  default: [],
});

/**
 * What the header's jobs button says for a few seconds (#Q4514): a job of
 * this tab queued or ended. `at` tells two announcements of the same job
 * apart, so each one is shown its full time.
 */
export const jobsAnnouncementAtom = $atom({
  name: "lore.prompts.jobsAnnouncement",
  schema: z
    .object({
      jobId: z.string(),
      prompt: z.string().optional(),
      args: z.string().optional(),
      word: z.enum(["queued", "succeeded", "failed", "timed_out", "cancelled"]),
      at: z.number(),
    })
    .optional(),
  default: undefined,
});

/**
 * The jobs item's list, opened from the status bar or from the mobile app's
 * tab bar (#Q5948), and what that tab counts. `shown` is false where the
 * project or the member has no jobs to see.
 */
export const jobsListAtom = $atom({
  name: "lore.prompts.jobsList",
  schema: z.object({
    open: z.boolean(),
    shown: z.boolean(),
    inFlight: z.integer(),
  }),
  default: { open: false, shown: false, inFlight: 0 },
});
