import { describe, it } from "vitest";

import { directoryTrail, folioCopyForms, folioPath } from "./folioPath.ts";

const directories = [
  { id: "a", shortId: 1, name: "articles" },
  { id: "b", shortId: 2, name: "drafts", parentId: "a" },
];

describe("a folio's path", () => {
  it("names the project, the directories from the root, and the title", ({
    expect,
  }) => {
    const trail = directoryTrail(directories, "b");
    expect(trail.map((d) => d.name)).toEqual(["articles", "drafts"]);
    expect(folioPath("acme", trail, "cloudflare")).toBe(
      "acme/articles/drafts/cloudflare",
    );
    expect(folioPath("acme", trail)).toBe("acme/articles/drafts");
    expect(folioPath("acme", directoryTrail(directories), "readme")).toBe(
      "acme/readme",
    );
  });

  it("stops on a parent cycle", ({ expect }) => {
    const loop = [
      { id: "a", shortId: 1, name: "a", parentId: "b" },
      { id: "b", shortId: 2, name: "b", parentId: "a" },
    ];
    expect(directoryTrail(loop, "a").map((d) => d.name)).toEqual(["b", "a"]);
  });

  it("is written four ways, the agents' first", ({ expect }) => {
    expect(
      folioCopyForms({
        projectSlug: "acme",
        path: "acme/articles/cloudflare",
        shortId: 26,
        url: "https://lore.example.app/acme/folios/26",
      }).map((form) => form.value),
    ).toEqual([
      "acme/articles/cloudflare (#F26)",
      "[[#F26]]",
      "https://lore.example.app/acme/folios/26",
      "lore folio get F26 -p acme",
    ]);
  });
});
