import { type Infer, z } from "alepha";

/**
 * The shape of a project export (#E198): `md`, a `.zip` of Markdown files
 * with YAML frontmatter and a `manifest.json`; `csv`, the quests alone as
 * one spreadsheet-ready file; or `native` (#Q4889), each kind in its own
 * format, quests and epics as CSV and folios as Markdown, several kinds
 * zipped together with a `manifest.json`, a CSV kind alone served as its
 * file.
 */
export const exportFormatSchema = z.enum(["md", "csv", "native"]);

export type ExportFormat = Infer<typeof exportFormatSchema>;
