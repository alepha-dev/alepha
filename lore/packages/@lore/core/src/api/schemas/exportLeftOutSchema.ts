import { type Infer, z } from "alepha";

import { exportKindSchema } from "./exportKindSchema.ts";

/**
 * One thing a project export did not write, and why (#E198): a protected
 * folio, whose content is ciphertext only its passphrase opens, or an
 * attachment whose bytes could not be read. Named in the manifest, so an
 * export never loses something silently.
 */
export const exportLeftOutSchema = z.object({
  kind: exportKindSchema,
  /**
   * The thing's reference, as Lore writes it: `F52`, `Q123`, `E12`, or a
   * path inside the bundle for an attachment.
   */
  ref: z.text(),
  title: z.text().optional(),
  reason: z.enum(["protected", "unreadable"]),
});

export type ExportLeftOut = Infer<typeof exportLeftOutSchema>;
