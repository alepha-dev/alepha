import { describe, it } from "vitest";

import { buildFolioGraph, folioGraphColor } from "./folioGraphModel.ts";

const directories = [
  { id: "i", shortId: 2, name: "infra" },
  { id: "a", shortId: 1, name: "articles" },
  { id: "d", shortId: 3, name: "dns", parentId: "i" },
];

const folios = [
  { id: "1", type: "text" as const, directoryId: "a" },
  { id: "2", type: "table" as const, directoryId: "d" },
  { id: "3", type: "file" as const },
  { id: "4", type: "text" as const, directoryId: "a" },
];

const data = {
  nodes: folios.map((folio, index) => ({
    id: folio.id,
    shortId: index + 1,
    title: `Folio ${folio.id}`,
  })),
  edges: [
    { from: "1", to: "2" },
    { from: "2", to: "3" },
    { from: "4", to: "gone" },
  ],
};

describe("buildFolioGraph", () => {
  it("draws each folio by its kind, in its top directory's group", ({
    expect,
  }) => {
    const graph = buildFolioGraph({ data, folios, directories });

    expect(graph.groups).toEqual(["articles", "infra"]);
    expect(graph.nodes.map((n) => [n.shape, n.group])).toEqual([
      ["dot", 0],
      ["square", 1],
      ["file", -1],
      ["dot", 0],
    ]);
    expect(graph.edges).toEqual([
      [0, 1],
      [1, 2],
    ]);
    expect(graph.degree).toEqual([1, 2, 1, 0]);
  });

  it("keeps the folios a link away from the one asked for", ({ expect }) => {
    const graph = buildFolioGraph({ data, folios, directories, around: "1" });

    expect(graph.nodes.map((n) => n.id)).toEqual(["1", "2"]);
    expect(graph.edges).toEqual([[0, 1]]);
  });

  it("gives every directory its own colour and the root none", ({ expect }) => {
    expect(folioGraphColor(-1)).toBeUndefined();
    const colors = [0, 1, 2, 3, 4, 5, 6, 7].map(folioGraphColor);
    expect(new Set(colors).size).toBe(8);
  });
});
