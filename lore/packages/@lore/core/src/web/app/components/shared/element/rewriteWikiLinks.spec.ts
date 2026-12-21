import { describe, it } from "vitest";

import { rewriteWikiLinks } from "./rewriteWikiLinks.ts";
import type { WikiLinkResolverInput } from "./wikiLinkResolver.ts";

/**
 * A reference whose kind is still loading reads as loading, never as broken:
 * a quest body read on a cold page showed every `[[#Q…]]` in red until the
 * lookups landed.
 */
describe("rewriteWikiLinks pending references", () => {
  const input = (
    over: Partial<WikiLinkResolverInput> = {},
  ): WikiLinkResolverInput => ({
    projectSlug: "acme",
    kinds: [
      {
        kind: "quest",
        href: (slug, ref) => `/${slug}/quests/${ref.number}`,
      },
    ],
    refs: { quest: [] },
    ...over,
  });

  it("renders an unknown reference as loading while its kind loads", ({
    expect,
  }) => {
    const out = rewriteWikiLinks(
      "See [[#Q12]] first",
      input({ pending: { quest: true } }),
    );
    expect(out).toBe("See [#Q12](#lore-pending:quest) first");
  });

  it("renders it broken once its kind has loaded", ({ expect }) => {
    const out = rewriteWikiLinks("See [[#Q12]]", input());
    expect(out).toBe("See [\\[\\[#Q12\\]\\]](#lore-broken:quest-not-found)");
  });

  it("renders a reference already held as its title, loading or not", ({
    expect,
  }) => {
    const out = rewriteWikiLinks(
      "See [[#Q12]]",
      input({
        refs: { quest: [{ number: 12, title: "Fix the cart" }] },
        pending: { quest: true },
      }),
    );
    expect(out).toBe("See [Fix the cart](/acme/quests/12)");
  });

  it("keeps a malformed token broken while loading", ({ expect }) => {
    const out = rewriteWikiLinks(
      "See [[not a ref]]",
      input({ pending: { quest: true } }),
    );
    expect(out).toContain("#lore-broken:not-a-reference");
  });

  it("does not swallow the text after a loading reference", ({ expect }) => {
    const out = rewriteWikiLinks(
      "[[#Q12]] #Q12",
      input({ pending: { quest: true } }),
    );
    expect(out).toBe("[#Q12](#lore-pending:quest) #Q12");
  });
});

/**
 * `![[#F12]]` embeds a file folio (#Q5961).
 */
describe("rewriteWikiLinks embeds", () => {
  const render = (content: string, mimeType: string) =>
    rewriteWikiLinks(content, {
      projectSlug: "acme",
      kinds: [
        { kind: "folio", href: (slug, ref) => `/${slug}/folios/${ref.number}` },
      ],
      refs: {
        folio: [
          {
            number: 12,
            title: "Network",
            file: { id: "f-1", name: "network", mimeType, size: 2048 },
          },
          { number: 13, title: "Notes" },
        ],
      },
    });

  it("shows an image", ({ expect }) => {
    expect(render("See ![[#F12]]", "image/png")).toBe(
      "See ![Network](/api/files/f-1)",
    );
  });

  it("links any other file, with its size", ({ expect }) => {
    expect(render("![[#F12]]", "application/pdf")).toBe(
      "[📎 Network (2 KB)](/acme/folios/12)",
    );
  });

  it("reads as the plain link for a folio that is no file", ({ expect }) => {
    expect(render("![[#F13]]", "image/png")).toBe("[Notes](/acme/folios/13)");
  });

  it("links a file that is only referenced", ({ expect }) => {
    expect(render("[[#F12]]", "image/png")).toBe("[Network](/acme/folios/12)");
  });

  it("leaves an embed in code alone", ({ expect }) => {
    expect(render("`![[#F12]]`", "image/png")).toBe("`![[#F12]]`");
  });
});
