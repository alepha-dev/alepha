import type { FolioFile } from "../../../../api/schemas/folioFileSchema.ts";
import type { FolioType } from "../../../../api/schemas/folioTypeSchema.ts";

/**
 * What a folio is drawn as, wherever one is listed.
 */
export type FolioIconKind =
  | "text"
  | "table"
  | "calendar"
  | "protected"
  | "image"
  | "pdf"
  | "archive"
  | "file";

const ARCHIVE = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i;

export const folioIconKind = (folio: {
  type?: FolioType;
  protected?: boolean;
  file?: Pick<FolioFile, "name" | "mimeType">;
}): FolioIconKind => {
  if (folio.protected) return "protected";
  if (folio.type !== "file") return folio.type ?? "text";
  const { name = "", mimeType = "" } = folio.file ?? {};
  if (mimeType.startsWith("image/")) return "image";
  if (isPdf({ name, mimeType })) return "pdf";
  if (ARCHIVE.test(name)) return "archive";
  return "file";
};

export const isPdf = (file: Pick<FolioFile, "name" | "mimeType">): boolean =>
  file.mimeType === "application/pdf" || /\.pdf$/i.test(file.name);
