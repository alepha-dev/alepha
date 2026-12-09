import { type Infer, z } from "alepha";

import { exportFiltersSchema } from "./exportFiltersSchema.ts";
import { exportFormatSchema } from "./exportFormatSchema.ts";
import { exportKindSchema } from "./exportKindSchema.ts";

/**
 * What starts a project export (#E198). No kind means every kind the project
 * has on and the reader may read; `csv` holds quests only.
 */
export const projectExportStartSchema = z.object({
  kinds: z.array(exportKindSchema).max(3).optional(),
  format: exportFormatSchema.optional(),
  filters: exportFiltersSchema.optional(),
});

export type ProjectExportStart = Infer<typeof projectExportStartSchema>;
