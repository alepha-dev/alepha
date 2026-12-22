import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import type { FolioPathDirectory } from "../header/folioPath.ts";

export interface FolioDirectoryEntries<D extends FolioPathDirectory> {
  directories: Array<{ directory: D; size: number }>;
  folios: FolioTreeEntry[];
}

/**
 * What one directory holds, by name, the root's when `id` is absent. A
 * directory's size is what it holds itself, not what is further down.
 */
export const folioDirectoryEntries = <D extends FolioPathDirectory>(
  directories: D[],
  folios: FolioTreeEntry[],
  id?: string,
): FolioDirectoryEntries<D> => {
  const sizes = new Map<string, number>();
  const count = (parent?: string | null) => {
    if (parent) sizes.set(parent, (sizes.get(parent) ?? 0) + 1);
  };
  for (const directory of directories) count(directory.parentId);
  for (const folio of folios) count(folio.directoryId);

  return {
    directories: directories
      .filter((d) => (d.parentId ?? undefined) === id)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((directory) => ({ directory, size: sizes.get(directory.id) ?? 0 })),
    folios: folios
      .filter((f) => (f.directoryId ?? undefined) === id)
      .sort((a, b) => a.title.localeCompare(b.title)),
  };
};
