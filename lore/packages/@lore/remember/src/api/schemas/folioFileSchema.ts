import { type Infer, z } from "alepha";

/**
 * The stored file of a `file` folio, as a list or a reference carries it:
 * enough to draw its icon, show it when it is an image, and download it from
 * `/api/files/<id>`.
 */
export const folioFileSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number(),
});

export type FolioFile = Infer<typeof folioFileSchema>;
