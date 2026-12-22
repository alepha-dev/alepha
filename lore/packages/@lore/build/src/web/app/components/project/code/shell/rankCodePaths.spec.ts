import { describe, it } from "vitest";

import { rankCodePaths } from "./rankCodePaths.ts";

describe("go to file", () => {
  const paths = [
    "docs/tree.md",
    "src/tree/TreeView.tsx",
    "src/tree/index.ts",
    "src/web/CodeTree.tsx",
    "package.json",
  ];

  it("lists a name that starts with it, then one that holds it, then a folder", ({
    expect,
  }) => {
    expect(rankCodePaths(paths, "tree", 9)).toEqual([
      "docs/tree.md",
      "src/tree/TreeView.tsx",
      "src/web/CodeTree.tsx",
      "src/tree/index.ts",
    ]);
  });

  it("finds a file from letters scattered in its path", ({ expect }) => {
    expect(rankCodePaths(paths, "tvw", 9)).toEqual(["src/tree/TreeView.tsx"]);
    expect(rankCodePaths(paths, "src idx", 9)).toEqual(["src/tree/index.ts"]);
    expect(rankCodePaths(paths, "zzz", 9)).toEqual([]);
  });
});
