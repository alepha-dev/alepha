import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { afterEach, describe, it } from "vitest";

import {
  ElementReferenceRegistry,
  type ElementReferenceSet,
  type WikiLinkPreviewProps,
} from "../../../registries/ElementReferenceRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import InlineTypedReferences from "./InlineTypedReferences.tsx";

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

const PreviewCard = (props: WikiLinkPreviewProps) => (
  <span data-testid="inline-ref-preview">{`Preview ${props.id}`}</span>
);

describe("InlineTypedReferences (#Q5622)", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    text: string,
    options: {
      onReferenceClick?: (href: string) => boolean;
      wrapHeading?: boolean;
    } = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    const registry = alepha.inject(ElementReferenceRegistry);
    const kinds = [
      {
        kind: "quest",
        path: "quests",
        refs: [
          { number: 5348, title: "First quest" },
          { number: 5349, title: "Second quest" },
        ],
      },
      {
        kind: "epic",
        path: "epics",
        refs: [{ number: 3, title: "Epic three" }],
      },
      {
        kind: "folio",
        path: "folios",
        refs: [{ number: 42, title: "Design note" }],
      },
    ];
    kinds.forEach((it, order) => {
      const set: ElementReferenceSet = { refs: it.refs };
      registry.register({
        kind: it.kind,
        order,
        brokenKey: "folios.wikilink.broken.questNotFound",
        href: (slug, ref) => `/${slug}/${it.path}/${ref.number}`,
        match: (path, slug) =>
          new RegExp(`^/${slug}/${it.path}/(\\d+)$`).exec(path)?.[1],
        preview: PreviewCard,
        useReferences: () => set,
      });
    });
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const node = (
      <InlineTypedReferences
        text={text}
        projectId={1}
        projectSlug="acme"
        onReferenceClick={options.onReferenceClick}
      />
    );

    return render(
      <AlephaContext.Provider value={alepha}>
        {options.wrapHeading ? (
          <h2 className="min-w-0 truncate text-sm font-semibold">{node}</h2>
        ) : (
          <div className="whitespace-pre-wrap">{node}</div>
        )}
      </AlephaContext.Provider>,
    );
  };

  it("links #<Letter><ID> inline inside a single-line heading with hover card and click interception", async ({
    expect,
  }) => {
    const clicked: string[] = [];
    const { container } = await mount("#Q5349, #Q5348 are they done?", {
      wrapHeading: true,
      onReferenceClick: (href) => {
        clicked.push(href);
        return true;
      },
    });

    const heading = container.querySelector("h2")!;
    // Inline span only inside h2 — no block div/p/h1 elements.
    expect(heading.querySelector("div, p, h1")).toBeNull();

    const q5349 = screen.getByRole("link", { name: "#Q5349" });
    const q5348 = screen.getByRole("link", { name: "#Q5348" });
    expect(q5349.getAttribute("href")).toBe("/acme/quests/5349");
    expect(q5348.getAttribute("href")).toBe("/acme/quests/5348");
    expect(q5349.className).toContain("text-link");
    expect(q5349.className).toContain("underline");
    // Compact referenceLabel="reference" keeps #Q5349 rather than expanding titles.
    expect(heading.textContent).toBe("#Q5349, #Q5348 are they done?");

    // Hover/focus opens the shared WikiLinkHoverProvider card.
    act(() => q5349.focus());
    const preview = await screen.findByTestId("inline-ref-preview");
    expect(preview.textContent).toBe("Preview 5349");

    // Plain click delegates to onReferenceClick (inspector pane in Agents mode).
    fireEvent.click(q5349);
    expect(clicked).toEqual(["/acme/quests/5349"]);
  });

  it("skips code spans, fenced blocks, existing markdown links, untyped ids, and non-reference brackets while preserving newlines", async ({
    expect,
  }) => {
    await mount(
      "Line 1 `#Q5349` and [#Q5348](/acme/quests/5348)\nLine 2 #E3, #123, #Z9, arr[[0]], and ```\n#F42\n```",
    );

    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]!.textContent).toBe("#E3");
    expect(links[0]!.getAttribute("href")).toBe("/acme/epics/3");
    expect(screen.queryByRole("link", { name: "#Q5349" })).toBeNull();
    expect(screen.queryByRole("link", { name: "#Q5348" })).toBeNull();
    expect(screen.queryByRole("link", { name: "#F42" })).toBeNull();
  });

  it("renders broken references with underline for wavy red styling and pending references without underline (#Q5622)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    const registry = alepha.inject(ElementReferenceRegistry);
    const emptyQuests: ElementReferenceSet = { refs: [] };
    const pendingEpics: ElementReferenceSet = { refs: [], pending: true };
    registry.register({
      kind: "quest",
      order: 0,
      brokenKey: "folios.wikilink.broken.questNotFound",
      href: (slug, ref) => `/${slug}/quests/${ref.number}`,
      match: (path, slug) =>
        new RegExp(`^/${slug}/quests/(\\d+)$`).exec(path)?.[1],
      preview: PreviewCard,
      useReferences: () => emptyQuests,
    });
    registry.register({
      kind: "epic",
      order: 1,
      brokenKey: "folios.wikilink.broken.questNotFound",
      href: (slug, ref) => `/${slug}/epics/${ref.number}`,
      match: (path, slug) =>
        new RegExp(`^/${slug}/epics/(\\d+)$`).exec(path)?.[1],
      preview: PreviewCard,
      useReferences: () => pendingEpics,
    });
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <InlineTypedReferences
          text="Missing #Q99999 and loading #E7"
          projectId={1}
          projectSlug="acme"
        />
      </AlephaContext.Provider>,
    );

    const broken = screen.getByRole("link", { name: "#Q99999" });
    expect(broken.getAttribute("href")).toBe("#lore-broken:quest-not-found");
    expect(broken.className).toContain("underline");
    expect(broken.className).not.toContain("text-link");

    const pending = screen.getByRole("link", { name: "#E7" });
    expect(pending.getAttribute("href")).toBe("#lore-pending:epic");
    expect(pending.className).not.toContain("underline");
    expect(pending.className).not.toContain("text-link");
  });
});
