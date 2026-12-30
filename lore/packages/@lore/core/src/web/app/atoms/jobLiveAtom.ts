import { $atom, z } from "alepha";

/**
 * How far the running jobs of the open project are, by session (#Q6544):
 * what the sessions list, the jobs list, the status bar and the tab's title
 * say of a job without opening it. Written from the member's live feed, in
 * memory: a job that has said nothing since the page loaded is not here.
 */
export const jobLiveAtom = $atom({
  name: "lore.jobs.live",
  schema: z.record(
    z.string(),
    z.object({
      jobId: z.string().optional(),
      /**
       * The step its check is at. Absent for tests run on their own.
       */
      step: z.string().optional(),
      /**
       * It runs a command that says how far it is.
       */
      running: z.boolean(),
      /**
       * How far that step is, from 0 to 100, when it can be told.
       */
      percent: z.integer().optional(),
      /**
       * How far the whole command is, from 0 to 100.
       */
      progress: z.integer().optional(),
      /**
       * Something failed in it already.
       */
      failed: z.boolean(),
      /**
       * When the job was last seen moving, in milliseconds.
       */
      at: z.number(),
    }),
  ),
  default: {},
});
