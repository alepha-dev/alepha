const MAX_FOLIO_TITLE_LENGTH = 200;

const isCsvFile = (file: File): boolean =>
  /\.csv$/i.test(file.name) ||
  (!file.name.includes(".") && file.type === "text/csv");

const isTextOrMarkdownFile = (file: File): boolean =>
  /\.(txt|md|markdown)$/i.test(file.name) ||
  (!file.name.includes(".") &&
    (file.type === "text/plain" || file.type === "text/markdown"));

export interface ClassifiedFolioDrop {
  csvFile?: File;
  textFiles: File[];
  otherFiles: File[];
}

/**
 * Partition OS files dropped on the folio tree (#Q5586):
 * - `.csv` → table folio import dialog
 * - `.txt`, `.md`, `.markdown` (or extensionless `text/plain` / `text/markdown`)
 *   → text folio creation
 * - anything else, a second `.csv` included → a file folio (#Q5962)
 */
export const classifyDroppedFolioFiles = (
  files: File[],
): ClassifiedFolioDrop => {
  let csvFile: File | undefined;
  const textFiles: File[] = [];
  const otherFiles: File[] = [];
  for (const file of files) {
    if (isCsvFile(file) && !csvFile) {
      csvFile = file;
    } else if (isTextOrMarkdownFile(file)) {
      textFiles.push(file);
    } else {
      otherFiles.push(file);
    }
  }
  return { csvFile, textFiles, otherFiles };
};

/**
 * Derive a folio title from a dropped filename: strip `.txt`, `.md`, or
 * `.markdown`, fall back to `fallback`, and clamp to `FolioController.create`'s
 * 200-character limit.
 */
export const folioTitleFromFileName = (
  name: string,
  fallback: string,
): string => {
  const stripped = name.replace(/\.(txt|md|markdown)$/i, "").trim();
  return (stripped || fallback).slice(0, MAX_FOLIO_TITLE_LENGTH);
};
