import { rewriteWikiLinks } from "@lore/core/web";
import { describe, it } from "vitest";

import { chatMarkdown } from "./chatMarkdown.ts";

/**
 * A mention becomes a link the room can tell apart, and draws as a pill:
 * its URL carries `?mention=`.
 */
describe("chatMarkdown mentions", () => {
  const members = [{ name: "nfo" }, { name: "lore" }];

  it("marks a member's or an agent's handle as a mention", ({ expect }) => {
    const out = chatMarkdown("@lore and @nfo, look", {
      projectSlug: "acme",
      members,
    });

    expect(out).toContain("[@lore](/acme/settings/members?mention=lore)");
    expect(out).toContain("[@nfo](/acme/settings/members?mention=nfo)");
  });

  it("leaves an unknown handle and code alone", ({ expect }) => {
    const out = chatMarkdown("@ghost `@nfo`", { projectSlug: "acme", members });

    expect(out).toBe("@ghost `@nfo`");
  });
});

/**
 * A message listing quests the way the assistant writes a list (#Q4686,
 * #Q4687): each reference followed by its title. In a room the reference
 * reads as the title, so the room shows each title once; read as `#Q12`,
 * as the assistant's card reads it, the title after it is the only one and
 * stays. Each item keeps its own line either way.
 */
describe("chatMarkdown references with their title", () => {
  const rewrite = (label?: "title" | "reference") =>
    rewriteWikiLinks(
      chatMarkdown("**To do**\n#Q12 Fix the cart\n#Q13 - Ship it", {
        projectSlug: "acme",
        members: [],
      }),
      {
        projectSlug: "acme",
        kinds: [
          {
            kind: "quest",
            href: (slug: string, ref: { number: number }) =>
              `/${slug}/quests/${ref.number}`,
          } as never,
        ],
        refs: {
          quest: [
            { number: 12, title: "Fix the cart" },
            { number: 13, title: "Ship it" },
          ],
        },
      },
      label,
    );

  it("renders each title once, one item per line", ({ expect }) => {
    expect(rewrite()).toBe(
      "**To do**  \n[Fix the cart](/acme/quests/12)  \n[Ship it](/acme/quests/13)",
    );
  });

  it("reads a reference as itself and keeps the title after it", ({
    expect,
  }) => {
    expect(rewrite("reference")).toBe(
      "**To do**  \n[#Q12](/acme/quests/12) Fix the cart  \n[#Q13](/acme/quests/13) - Ship it",
    );
  });

  it("reads a broken reference without its brackets", ({ expect }) => {
    const broken = (label: "title" | "reference") =>
      rewriteWikiLinks(
        "See [[#Q99]].",
        { projectSlug: "acme", kinds: [], refs: {} },
        label,
      );

    expect(broken("reference")).toBe(
      "See [#Q99](#lore-broken:quest-not-found).",
    );
    expect(broken("title")).toBe(
      "See [\\[\\[#Q99\\]\\]](#lore-broken:quest-not-found).",
    );
  });

  it("expands bare #PR<id> and #pr<id> without colliding with #P<id> (#Q5696)", ({
    expect,
  }) => {
    const out = chatMarkdown("Land #PR42 and #pr7, check #P42, keep `#PR9`.", {
      projectSlug: "acme",
      members: [],
    });
    expect(out).toBe(
      "Land [[#PR42]] and [[#PR7]], check [[#P42]], keep `#PR9`.",
    );
  });
});
