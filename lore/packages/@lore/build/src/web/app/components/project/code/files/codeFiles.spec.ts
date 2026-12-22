import { describe, it } from "vitest";

import { codeOutline } from "./codeOutline.ts";
import { codeTree, foldersAbove } from "./codeTree.ts";

describe("codeTree", () => {
  const tree = codeTree([
    "src/web/app/b10.ts",
    "src/web/app/b2.ts",
    "README.md",
    "src/web/app/deep/x.ts",
    "a.ts",
    "README.md",
  ]);

  it("puts folders first and merges a chain of lone folders into one row", ({
    expect,
  }) => {
    expect(tree.nodes.map((it) => it.name)).toEqual([
      "src/web/app",
      "a.ts",
      "README.md",
    ]);
    expect(tree.nodes[0]?.children?.map((it) => it.name)).toEqual([
      "deep",
      "b2.ts",
      "b10.ts",
    ]);
    expect(tree.folders.sort()).toEqual(["src/web/app", "src/web/app/deep"]);
  });

  it("finds the row a path is shown on", ({ expect }) => {
    expect(tree.rowOf("src")).toBe("src/web/app");
    expect(tree.rowOf("src/web/app/deep")).toBe("src/web/app/deep");
    expect(tree.rowOf("a.ts")).toBe("a.ts");
    expect(tree.rowOf("gone.ts")).toBeUndefined();
  });

  it("lists the folders above a path", ({ expect }) => {
    expect(foldersAbove("a/b/c.ts")).toEqual(["a/b", "a"]);
    expect(foldersAbove("c.ts")).toEqual([]);
  });
});

describe("codeOutline", () => {
  it("reads a source file's declarations and its classes' members", ({
    expect,
  }) => {
    const text = [
      "export interface Props {",
      "  open(): void;",
      "}",
      "export const LIMIT = 3;",
      "export const run = (a: number) => {",
      "  if (a) return;",
      "  call(a);",
      "};",
      "export class Orders {",
      "  protected readonly repo = $repository(orders);",
      "  public async list(): Promise<void> {",
      "    this.x();",
      "  }",
      "}",
    ].join("\n");
    expect(
      codeOutline("src/orders.ts", text).map((it) => [
        it.line,
        it.name,
        it.kind,
        it.depth,
      ]),
    ).toEqual([
      [1, "Props", "type", 0],
      [4, "LIMIT", "value", 0],
      [5, "run", "function", 0],
      [9, "Orders", "function", 0],
      [10, "repo", "value", 1],
      [11, "list", "function", 1],
    ]);
  });

  it("reads Markdown's headings, not a comment in a fence", ({ expect }) => {
    expect(
      codeOutline(
        "README.md",
        "# Acme\n\n```bash\n# not a heading\n```\n\n## `Install`\n",
      ),
    ).toEqual([
      { line: 1, name: "Acme", kind: "heading", depth: 0 },
      { line: 7, name: "Install", kind: "heading", depth: 1 },
    ]);
  });

  it("has nothing to say of a language it does not know", ({ expect }) => {
    expect(codeOutline("a.css", ".a { color: red }")).toEqual([]);
  });
});
