import { z } from "alepha";

import { machineNewRunsSchema } from "../../../../api/schemas/machineNewRunsSchema.ts";

/**
 * The one field of a machine's New runs select (#Q6754).
 */
export const machineNewRunsFormSchema = z.object({
  newRuns: machineNewRunsSchema,
});
