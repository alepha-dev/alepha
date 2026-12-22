import { describe, it } from "vitest";

import { folioCreateTarget, matchFolios } from "./folioOpenTarget.ts";

const directories = [
  { id: "a", shortId: 1, name: "articles" },
  { id: "i", shortId: 2, name: "infra" },
  { id: "d", shortId: 3, name: "dns", parentId: "i" },
];

const folios = [
  { id: "1", title: "Notes on cloudflare", shortId: 1, directoryId: "i" },
  { id: "2", title: "cloudflare", shortId: 12, directoryId: "a" },
  { id: "3", title: "records", shortId: 3, directoryId: "d" },
];

const titles = (query: string) =>
  matchFolios(folios, directories, query, 8).map((f) => f.title);

describe("matchFolios", () => {
  it("puts the title that is the query ahead of one that holds it", ({
    expect,
  }) => {
    expect(titles("Cloudflare")).toEqual(["cloudflare", "Notes on cloudflare"]);
  });

  it("finds a folio by its path and by its number", ({ expect }) => {
    expect(titles("infra/dns")).toEqual(["records"]);
    expect(titles("#F12")).toEqual(["cloudflare"]);
  });

  it("finds nothing for a blank query", ({ expect }) => {
    expect(titles("  ")).toEqual([]);
  });
});

describe("folioCreateTarget", () => {
  it("creates in the directory the path names", ({ expect }) => {
    expect(folioCreateTarget(directories, "infra/dns/zones")).toEqual({
      title: "zones",
      directoryId: "d",
    });
  });

  it("keeps the whole text as the title when a directory is missing", ({
    expect,
  }) => {
    expect(folioCreateTarget(directories, "and/or")).toEqual({
      title: "and/or",
    });
    expect(folioCreateTarget(directories, " Payment flow ")).toEqual({
      title: "Payment flow",
    });
  });

  it("creates nothing from a blank name", ({ expect }) => {
    expect(folioCreateTarget(directories, " ")).toBeUndefined();
  });
});
