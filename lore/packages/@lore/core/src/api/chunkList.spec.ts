import { describe, it } from "vitest";

import { chunkList, collectKeysetPages } from "./chunkList.ts";

describe("chunkList", () => {
  it("splits a list into batches of at most the given size", ({ expect }) => {
    const ids = Array.from({ length: 1_001 }, (_, i) => i);
    const batches = chunkList(ids);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(1_000);
    expect(batches[1]).toHaveLength(1);
    expect(batches.flat()).toEqual(ids);
  });

  it("returns no batches for an empty list", ({ expect }) => {
    expect(chunkList([])).toEqual([]);
  });

  it("returns one batch when the list fits", ({ expect }) => {
    expect(chunkList(["a", "b", "c"], 10)).toEqual([["a", "b", "c"]]);
  });
});

describe("collectKeysetPages", () => {
  it("pages by ascending id until a short page is returned", async ({
    expect,
  }) => {
    const all = Array.from({ length: 5 }, (_, i) => ({ id: i + 1 }));
    const cursors: Array<number | undefined> = [];
    const rows = await collectKeysetPages(async (limit, afterId) => {
      cursors.push(afterId);
      return all
        .filter((r) => afterId === undefined || r.id > afterId)
        .slice(0, limit);
    }, 2);
    expect(rows).toEqual(all);
    expect(cursors).toEqual([undefined, 2, 4]);
  });
});
