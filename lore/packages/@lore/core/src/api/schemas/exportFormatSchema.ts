import { type Infer, z } from "alepha";

/**
 * The shape of a project export (#E198): `md`, a `.zip` of Markdown files
 * with YAML frontmatter and a `manifest.json`; or `csv`, the quests alone as
 * one spreadsheet-ready file.
 */
export const exportFormatSchema = z.enum(["md", "csv"]);

export type ExportFormat = Infer<typeof exportFormatSchema>;
