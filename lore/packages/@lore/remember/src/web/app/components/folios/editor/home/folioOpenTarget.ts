import {
  directoryTrail,
  type FolioPathDirectory,
} from "../header/folioPath.ts";

export interface FolioOpenEntry {
  id: string;
  title: string;
  shortId: number;
  directoryId?: string;
}

/**
 * The folios a query finds, best first: by title, then by a word of the path.
 * `F12` and `#F12` find the folio of that number.
 */
export const matchFolios = <T extends FolioOpenEntry>(
  folios: T[],
  directories: FolioPathDirectory[],
  query: string,
  limit: number,
): T[] => {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return [];
  const number = /^#?f?(\d+)$/.exec(wanted)?.[1];
  const scored: { folio: T; score: number }[] = [];
  for (const folio of folios) {
    const title = folio.title.toLowerCase();
    const path = [
      ...directoryTrail(directories, folio.directoryId).map((d) => d.name),
      folio.title,
    ]
      .join("/")
      .toLowerCase();
    const score =
      number !== undefined && folio.shortId === Number(number)
        ? 5
        : title === wanted
          ? 4
          : title.startsWith(wanted)
            ? 3
            : title.includes(wanted)
              ? 2
              : path.includes(wanted) ||
                  wanted.split(/[\s/]+/).every((word) => path.includes(word))
                ? 1
                : 0;
    if (score > 0) scored.push({ folio, score });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.folio);
};

export interface FolioCreateTarget {
  title: string;
  directoryId?: string;
}

/**
 * Where a typed name creates a folio: `infra/dns` lands in the directory
 * `infra` when there is one, and is a title with a slash in it otherwise.
 */
export const folioCreateTarget = (
  directories: FolioPathDirectory[],
  typed: string,
): FolioCreateTarget | undefined => {
  const text = typed.trim();
  if (!text) return undefined;
  const parts = text.split("/").map((part) => part.trim());
  const title = parts.pop();
  if (parts.length === 0 || !title) return { title: text };
  let parentId: string | undefined;
  for (const name of parts) {
    const directory = directories.find(
      (d) =>
        (d.parentId ?? undefined) === parentId &&
        d.name.toLowerCase() === name.toLowerCase(),
    );
    if (!directory) return { title: text };
    parentId = directory.id;
  }
  return { title, directoryId: parentId };
};
