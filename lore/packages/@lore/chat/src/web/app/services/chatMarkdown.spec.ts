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
 * A message listing quests the way the assistant used to (#Q4686): each
 * reference followed by its title. The reference reads as the title, so
 * the room shows each title once, and each item keeps its own line.
 */
describe("chatMarkdown references with their title", () => {
  it("renders each title once, one item per line", ({ expect }) => {
    const body = chatMarkdown("**To do**\n#Q12 Fix the cart\n#Q13 - Ship it", {
      projectSlug: "acme",
      members: [],
    });
    const out = rewriteWikiLinks(body, {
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
    });

    expect(out).toBe(
      "**To do**  \n[Fix the cart](/acme/quests/12)  \n[Ship it](/acme/quests/13)",
    );
  });
});
