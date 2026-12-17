import { ChatI18n } from "@lore/chat/web";
import {
  ElementReferenceRegistry,
  type ElementReferenceSet,
  I18n,
  type WikiLinkPreviewProps,
} from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import { PlanI18n } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { describe, it } from "vitest";

import { AppI18n } from "@/web/AppI18n.ts";
import AssistantReply from "@/web/assistant/AssistantReply.tsx";

class Routes {
  quest = $page({
    name: "quest",
    path: "/:projectSlug/quests/:shortId",
    component: () => null,
  });
  epic = $page({
    name: "epic",
    path: "/:projectSlug/epics/:number",
    component: () => null,
  });
  folio = $page({
    name: "folio",
    path: "/:projectSlug/folios/:number",
    component: () => null,
  });
}

/**
 * A card naming what it previews, the same for every kind.
 */
const Card = (props: WikiLinkPreviewProps) => (
  <span data-testid="fake-preview">{`Card ${props.id}`}</span>
);

/**
 * An assistant reply reads as a quest comment does (#Q4569, #Q4687): its
 * quest, epic and folio references, bracketed or bare, are links to their
 * page, underlined as every link of the prose, and hovering one opens its
 * card. A reference reads as itself, `#Q12`, not as its item's title.
 */
describe("AssistantReply", () => {
  const mount = async (content: string, wrapper?: string) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    const registry = alepha.inject(ElementReferenceRegistry);
    const kinds = [
      { kind: "quest", path: "quests", number: 12, title: "Fix the cart" },
      { kind: "epic", path: "epics", number: 3, title: "Checkout v2" },
      { kind: "folio", path: "folios", number: 42, title: "Pricing rules" },
    ];
    kinds.forEach((it, order) => {
      const set: ElementReferenceSet = {
        refs: [{ number: it.number, title: it.title }],
      };
      registry.register({
        kind: it.kind,
        order,
        brokenKey: "folios.wikilink.broken.questNotFound",
        href: (slug, ref) => `/${slug}/${it.path}/${ref.number}`,
        match: (path, slug) =>
          new RegExp(`^/${slug}/${it.path}/(\\d+)$`).exec(path)?.[1],
        preview: Card,
        useReferences: () => set,
      });
    });
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(PlanI18n);
    alepha.inject(RememberI18n);
    alepha.inject(ShipI18n);
    alepha.inject(PlanRequirementsI18n);
    alepha.inject(ChatI18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return render(
      <AlephaContext.Provider value={alepha}>
        <div style={wrapper ? { transform: wrapper } : undefined}>
          <AssistantReply content={content} projectId={1} projectSlug="acme" />
        </div>
      </AlephaContext.Provider>,
    );
  };

  it("links a quest, an epic and a folio reference to their page", async ({
    expect,
  }) => {
    await mount("Start with [[#Q12]], then #E3, as [[#F42]] says.");
    const href = (name: string) =>
      screen.getByRole("link", { name }).getAttribute("href");
    expect(href("#Q12")).toBe("/acme/quests/12");
    expect(href("#E3")).toBe("/acme/epics/3");
    expect(href("#F42")).toBe("/acme/folios/42");
    expect(screen.queryByText(/\[\[#/)).toBeNull();
    expect(screen.queryByText(/Fix the cart|Checkout v2|Pricing rules/)).toBe(
      null,
    );
  });

  // #Q4687: a custom link lost MarkdownView's underline.
  it("underlines a reference as every link of the prose", async ({
    expect,
  }) => {
    await mount("See [[#Q12]].");
    const link = screen.getByRole("link", { name: "#Q12" });
    expect(link.className).toContain("underline");
    expect(link.className).toContain("hover:decoration-current");
    // #Q4756: in the link blue of every markdown link, kept on hover.
    expect(link.className.split(/\s+/)).toContain("text-link");
    expect(link.className).not.toContain("hover:text-foreground");
  });

  it("opens a reference's hover card", async ({ expect }) => {
    await mount("See [[#E3]].");
    act(() => screen.getByRole("link", { name: "#E3" }).focus());
    const preview = await screen.findByTestId("fake-preview");
    expect(preview.textContent).toBe("Card 3");
  });

  // #Q4687: a dragged assistant card carries a `transform`, which made the
  // card's `position: fixed` relative to it, and its `overflow: hidden`
  // clipped the card away. It is drawn on the body.
  it("opens the card on hover inside a moved card", async ({ expect }) => {
    await mount("See [[#Q12]].", "translate(-400px, -60px)");
    const link = screen.getByRole("link", { name: "#Q12" });
    fireEvent.mouseOver(link);
    const preview = await screen.findByTestId("fake-preview", undefined, {
      timeout: 2000,
    });
    expect(preview.textContent).toBe("Card 12");
    const card = preview.closest<HTMLElement>(
      "[data-slot='wiki-link-hover-card']",
    )!;
    // On the body, out of every transformed ancestor: the one thing that
    // keeps `fixed` relative to the viewport. (jsdom lays nothing out, so
    // where it lands was checked in a browser.)
    expect(card.parentElement).toBe(document.body);
    expect(card.style.position).toBe("fixed");
  });

  it("keeps a link the model labelled with a reference as one link", async ({
    expect,
  }) => {
    const view = await mount("Read [#Q12](/acme/quests/12) first.");
    const links = view.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]!.textContent).toBe("#Q12");
    expect(links[0]!.getAttribute("href")).toBe("/acme/quests/12");
  });

  it("shows a reference still streaming as text, not as a broken one", async ({
    expect,
  }) => {
    const view = await mount("Start with [[#Q1");
    expect(view.queryByRole("link")).toBeNull();
    expect(view.container.querySelector("a")).toBeNull();
    expect(view.container.textContent).toContain("[[#Q1");
  });

  it("keeps a reference in a code span as text", async ({ expect }) => {
    await mount("Type `#Q12` to link a quest.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  // #Q4686, #Q4687: a list the model wrote as "reference and title, one per
  // line", as its prompt asks. The reference reads as `#Q12`, so the title
  // after it is the item's only one, and is kept.
  it("shows a title written after its reference once, one item per line", async ({
    expect,
  }) => {
    const view = await mount(
      "**To do**\n#Q12 Fix the cart\n[[#E3]]: Checkout v2\n- [[#F42]] Pricing rules",
    );
    const text = view.container.textContent ?? "";
    for (const title of ["Fix the cart", "Checkout v2", "Pricing rules"]) {
      expect(text.split(title)).toHaveLength(2);
    }
    expect(text).toContain("#Q12 Fix the cart");
    expect(text).toContain("#E3: Checkout v2");
    expect(view.container.querySelectorAll("br")).toHaveLength(2);
    expect(view.container.querySelectorAll("li")).toHaveLength(1);
  });
});
