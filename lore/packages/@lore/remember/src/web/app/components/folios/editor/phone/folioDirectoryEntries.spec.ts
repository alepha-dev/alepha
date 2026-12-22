import { describe, expect, it } from "vitest";

import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import { folioDirectoryEntries } from "./folioDirectoryEntries.ts";

const directory = (shortId: number, name: string, parentId?: string) => ({
  id: name,
  shortId,
  name,
  parentId,
});
const folio = (title: string, directoryId?: string) =>
  ({ id: title, title, directoryId }) as FolioTreeEntry;

const DIRECTORIES = [
  directory(1, "infra"),
  directory(2, "articles"),
  directory(3, "drafts", "articles"),
];
const FOLIOS = [
  folio("dns", "infra"),
  folio("cloudflare", "articles"),
  folio("bay", "articles"),
  folio("notes"),
];

describe("folioDirectoryEntries", () => {
  it("lists the root by name, each directory with what it holds itself", () => {
    const root = folioDirectoryEntries(DIRECTORIES, FOLIOS);

    expect(root.directories.map((d) => [d.directory.name, d.size])).toEqual([
      ["articles", 3],
      ["infra", 1],
    ]);
    expect(root.folios.map((f) => f.title)).toEqual(["notes"]);
  });

  it("lists one directory", () => {
    const articles = folioDirectoryEntries(DIRECTORIES, FOLIOS, "articles");

    expect(articles.directories.map((d) => d.directory.name)).toEqual([
      "drafts",
    ]);
    expect(articles.folios.map((f) => f.title)).toEqual(["bay", "cloudflare"]);
  });
});
