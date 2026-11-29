import { describe, it } from "vitest";

import {
  findNode,
  mergeSingleLeafFolders,
  type ParamNode,
  parameterLabel,
} from "./adminParametersTree.ts";

const leaf = (path: string): ParamNode => ({
  name: path.split(".").pop() as string,
  path,
  isLeaf: true,
  origin: "both",
  children: [],
});

const folder = (path: string, children: ParamNode[]): ParamNode => ({
  name: path.split(".").pop() as string,
  path,
  isLeaf: false,
  origin: "both",
  children,
});

const labels: Record<string, string> = {
  "parameters.api": "System",
  "parameters.lore.artifact": "Artifacts",
  "parameters.lore.campaign": "Projects",
  "parameters.lore.deploy": "Deployments",
};
const tr = (key: string, options: { default: string }) =>
  labels[key] ?? options.default;

/**
 * What a reader sees: each row's label, indented by depth.
 */
const render = (nodes: ParamNode[], depth = 0): string[] =>
  nodes.flatMap((node) => [
    `${"  ".repeat(depth)}${parameterLabel(tr, node.labelPath ?? node.path)}`,
    ...render(node.children, depth + 1),
  ]);

describe("mergeSingleLeafFolders", () => {
  it("reads Lore > Artifacts, Projects, Deployments, with no Limits level", ({
    expect,
  }) => {
    const tree = [
      folder("lore", [
        folder("lore.artifact", [leaf("lore.artifact.limits")]),
        folder("lore.campaign", [leaf("lore.campaign.limits")]),
        folder("lore.deploy", [leaf("lore.deploy.limits")]),
      ]),
    ];

    const merged = mergeSingleLeafFolders(tree);

    expect(render(merged)).toEqual([
      "Lore",
      "  Artifacts",
      "  Projects",
      "  Deployments",
    ]);
    // The row selects the stored name, untouched.
    expect(merged[0]?.children.map((n) => [n.path, n.isLeaf])).toEqual([
      ["lore.artifact.limits", true],
      ["lore.campaign.limits", true],
      ["lore.deploy.limits", true],
    ]);
  });

  it("finds the merged row of a stored name, for the editor's title", ({
    expect,
  }) => {
    const merged = mergeSingleLeafFolders([
      folder("lore", [folder("lore.artifact", [leaf("lore.artifact.limits")])]),
    ]);

    const row = findNode(merged, "lore.artifact.limits");

    expect(row?.labelPath).toBe("lore.artifact");
    expect(parameterLabel(tr, row?.labelPath ?? "")).toBe("Artifacts");
    expect(findNode(merged, "lore.nope")).toBeUndefined();
  });

  it("keeps a top-level namespace a folder, even with one leaf", ({
    expect,
  }) => {
    const merged = mergeSingleLeafFolders([folder("api", [leaf("api.files")])]);

    expect(render(merged)).toEqual(["System", "  Files"]);
  });

  it("keeps a folder of several leaves, and a folder that is also a leaf", ({
    expect,
  }) => {
    const both = {
      ...folder("app.checkout", [leaf("app.checkout.limits")]),
      isLeaf: true,
    };
    const merged = mergeSingleLeafFolders([
      folder("app", [
        folder("app.courts", [
          leaf("app.courts.pricing"),
          leaf("app.courts.hours"),
        ]),
        both,
      ]),
    ]);

    expect(render(merged)).toEqual([
      "App",
      "  Courts",
      "    Pricing",
      "    Hours",
      "  Checkout",
      "    Limits",
    ]);
  });

  it("merges through a chain of single-child folders", ({ expect }) => {
    const merged = mergeSingleLeafFolders([
      folder("app", [
        folder("app.a", [folder("app.a.b", [leaf("app.a.b.limits")])]),
      ]),
    ]);

    // `app.a.b` merges with its leaf first, then `app.a` with the result.
    expect(render(merged)).toEqual(["App", "  A"]);
    expect(merged[0]?.children[0]?.path).toBe("app.a.b.limits");
  });
});
