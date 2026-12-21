import { type Infer, z } from "alepha";

/**
 * What a folio is: `text`, a Markdown note in `content`; `table`, typed
 * columns and rows shown as a grid; `calendar`, the same rows shown as a
 * month (#Q3717); or `file`, one stored file of any kind (#Q5961).
 */
export const folioTypeSchema = z.enum(["text", "table", "calendar", "file"]);

export type FolioType = Infer<typeof folioTypeSchema>;

/**
 * Whether a folio of this type holds rows rather than a text or a file.
 */
export const isRowsFolio = (type: FolioType | undefined): boolean =>
  type === "table" || type === "calendar";
