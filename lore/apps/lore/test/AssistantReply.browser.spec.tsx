import {
  ElementReferenceRegistry,
  type ElementReferenceSet,
  I18n,
  type WikiLinkPreviewProps,
} from "@lore/core/web";
import { act, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { describe, it } from "vitest";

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
 * An assistant reply reads as a Lore Chat message does (#Q4569): its quest,
 * epic and folio references, bracketed or bare, are links to their page,
 * and hovering one opens its card.
 */
describe("AssistantReply", () => {
  const mount = async (content: string) => {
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
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return render(
      <AlephaContext.Provider value={alepha}>
        <AssistantReply content={content} projectId={1} projectSlug="acme" />
      </AlephaContext.Provider>,
    );
  };

  it("links a quest, an epic and a folio reference to their page", async ({
    expect,
  }) => {
    await mount("Start with [[#Q12]], then #E3, as [[#F42]] says.");
    const href = (name: string) =>
      screen.getByRole("link", { name }).getAttribute("href");
    expect(href("Fix the cart")).toBe("/acme/quests/12");
    expect(href("Checkout v2")).toBe("/acme/epics/3");
    expect(href("Pricing rules")).toBe("/acme/folios/42");
    expect(screen.queryByText(/\[\[#/)).toBeNull();
  });

  it("opens a reference's hover card", async ({ expect }) => {
    await mount("See [[#E3]].");
    act(() => screen.getByRole("link", { name: "Checkout v2" }).focus());
    const preview = await screen.findByTestId("fake-preview");
    expect(preview.textContent).toBe("Card 3");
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

  // #Q4686: a list the model wrote as "reference and title, one per line",
  // as its prompt asked before. The reference already reads as the title.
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
    expect(view.container.querySelectorAll("br")).toHaveLength(2);
    expect(view.container.querySelectorAll("li")).toHaveLength(1);
  });
});
