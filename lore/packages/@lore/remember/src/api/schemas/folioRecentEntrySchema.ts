import { type Infer, z } from "alepha";

import { folioLastWriteSchema } from "./folioLastWriteSchema.ts";

/**
 * One folio changed lately and who changed it: `/folios` draws the rest from
 * the tree it already holds.
 */
export const folioRecentEntrySchema = z.object({
  folioId: z.uuid(),
  write: folioLastWriteSchema,
});

export type FolioRecentEntry = Infer<typeof folioRecentEntrySchema>;
