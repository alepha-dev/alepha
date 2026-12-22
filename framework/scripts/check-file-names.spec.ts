import { describe, it } from "vitest";

import { findCaseTwins } from "./conventions/check-file-names.ts";

describe("findCaseTwins", () => {
  it("names both files of a pair that differs only by case", ({ expect }) => {
    const found = findCaseTwins([
      "src/ui/LiveBlocks.tsx",
      "src/ui/liveBlocks.ts",
      "src/ui/Other.tsx",
    ]);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("src/ui/LiveBlocks.tsx");
    expect(found[0]).toContain("src/ui/liveBlocks.ts");
  });

  it("catches a pair with one extension", ({ expect }) => {
    expect(findCaseTwins(["src/Foo.ts", "src/foo.ts"])).toHaveLength(1);
  });

  it("leaves alone one name twice, another folder, and what is no source file", ({
    expect,
  }) => {
    expect(
      findCaseTwins([
        "src/Tree.ts",
        "src/Tree.tsx",
        "src/other/tree.ts",
        "src/tree.md",
        "src/tree.css",
        "src/tree.spec.ts",
      ]),
    ).toEqual([]);
  });
});
