import { $atom, z } from "alepha";

import { jobCiRunSchema } from "../../../api/schemas/jobCiRunSchema.ts";

/**
 * The CI runs that move in the open project and that an agent job started
 * (#E266): what the lists and the tab's title say a job waits on. Empty once
 * all of them ended.
 */
export const jobCiRunsAtom = $atom({
  name: "lore.jobs.ciRuns",
  schema: z.array(jobCiRunSchema),
  default: [],
});
