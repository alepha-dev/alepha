import { type Infer, z } from "alepha";

import { exportFiltersSchema } from "./exportFiltersSchema.ts";
import { exportFormatSchema } from "./exportFormatSchema.ts";
import { exportKindSchema } from "./exportKindSchema.ts";
import { exportManifestSchema } from "./exportManifestSchema.ts";

/**
 * A project export as its requester reads it (#E198): pending while the
 * job builds it; ready with the link that downloads it until `expiresAt`;
 * or failed, with why.
 */
export const projectExportSchema = z.object({
  id: z.uuid(),
  projectId: z.integer(),
  kinds: z.array(exportKindSchema),
  format: exportFormatSchema,
  filters: exportFiltersSchema,
  status: z.enum(["pending", "ready", "failed"]),
  createdAt: z.datetime(),
  expiresAt: z.datetime(),
  /**
   * The path that downloads the bundle, for its requester only, until
   * `expiresAt`. Present once ready.
   */
  downloadUrl: z.text().optional(),
  /**
   * The file name the bundle downloads as.
   */
  filename: z.text().optional(),
  manifest: exportManifestSchema.optional(),
  error: z.string().optional(),
});

export type ProjectExportResource = Infer<typeof projectExportSchema>;
