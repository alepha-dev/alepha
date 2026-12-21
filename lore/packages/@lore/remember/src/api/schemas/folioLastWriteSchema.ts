import { commentSourceSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * Who changed a folio last, and from where.
 */
export const folioLastWriteSchema = z.object({
  at: z.string(),
  userId: z.uuid().optional(),
  name: z.string().optional(),
  /**
   * Set when an agent or the CLI wrote it, for the member named here.
   */
  source: commentSourceSchema.optional(),
});

export type FolioLastWrite = Infer<typeof folioLastWriteSchema>;
