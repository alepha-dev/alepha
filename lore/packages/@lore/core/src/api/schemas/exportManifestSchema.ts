import { type Infer, z } from "alepha";

import { exportFiltersSchema } from "./exportFiltersSchema.ts";
import { exportFormatSchema } from "./exportFormatSchema.ts";
import { exportKindSchema } from "./exportKindSchema.ts";
import { exportLeftOutSchema } from "./exportLeftOutSchema.ts";

/**
 * `manifest.json`, at the root of a project export (#E198): what it holds,
 * which filters made it, when and by whom, and what was left out.
 */
export const exportManifestSchema = z.object({
  /**
   * The bundle's layout version. A reader checks it before trusting paths.
   */
  version: z.literal(1),
  project: z.object({
    id: z.integer(),
    slug: z.text(),
    title: z.text(),
  }),
  kinds: z.array(exportKindSchema),
  format: exportFormatSchema,
  filters: exportFiltersSchema,
  generatedAt: z.datetime(),
  /**
   * Who asked, by the name the project shows them under: an email only for
   * an exporter who may read members' emails.
   */
  exportedBy: z.text(),
  counts: z.object({
    quests: z.integer(),
    epics: z.integer(),
    folios: z.integer(),
    attachments: z.integer(),
  }),
  leftOut: z.array(exportLeftOutSchema),
  /**
   * The one file served in place of a zip, by its path in the bundle: a
   * single folio with no attachment and nothing left out. Absent for a zip.
   */
  file: z.text().optional(),
});

export type ExportManifest = Infer<typeof exportManifestSchema>;
