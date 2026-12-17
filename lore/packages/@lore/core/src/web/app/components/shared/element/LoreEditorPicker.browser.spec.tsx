import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { describe, it } from "vitest";

import { ElementReferenceRegistry } from "../../../registries/ElementReferenceRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import { preloadMarkdownEditor } from "../markdown-editor/MarkdownEditor.tsx";
import LoreEditor from "./LoreEditor.tsx";
import LoreViewer from "./LoreViewer.tsx";

// Loaded up front so the editor's lazy chunk is in the module graph before a
// render waits on it: a lazy import races a jsdom `waitFor`.
await import("../markdown-editor/LoreMarkdownEditor.client.tsx");
preloadMarkdownEditor();

/**
 * The `[[` picker's lists are wanted by a focused editor only (#Q4817). A
 * quest page always mounts the Discussion composer, so a kind that fetched
 * its list for any mounted editor fetched it on every quest page: about
 * 1.2 MB of JSON on a real project, to draw a handful of links.
 */
describe("the picker flag reference kinds receive", () => {
  const mount = async (ui: (seen: boolean[]) => React.ReactNode) => {
    const seen: boolean[] = [];
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(ElementReferenceRegistry).register({
      kind: "quest",
      order: 0,
      brokenKey: "quest.broken",
      href: (slug, ref) => `/${slug}/quests/${ref.number}`,
      match: () => undefined,
      preview: () => null,
      useReferences: (_element, _content, picker) => {
        seen.push(picker);
        return { refs: [] };
      },
    });
    alepha.inject(I18n);
    await alepha.start();
    const view = render(
      <AlephaContext.Provider value={alepha}>
        {ui(seen)}
      </AlephaContext.Provider>,
    );
    return { view, seen };
  };

  const element = {
    kind: "quest",
    id: 1,
    projectId: 1,
    projectSlug: "acme",
  } as never;

  it("is never set for a viewer", async ({ expect }) => {
    const { seen } = await mount(() => (
      <LoreViewer element={element} content="See [[#Q2]]" />
    ));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((picker) => picker === false)).toBe(true);
  });

  it("is set for an editor once it is focused, not when it mounts", async ({
    expect,
  }) => {
    const { view, seen } = await mount(() => (
      <LoreEditor element={element} value="" onChange={() => {}} />
    ));
    const content = await waitFor(() => {
      const node = view.container.querySelector(".cm-content");
      if (!node) throw new Error("editor not mounted yet");
      return node;
    });
    expect(seen.every((picker) => picker === false)).toBe(true);

    fireEvent.focus(content);
    await waitFor(() => expect(seen.at(-1)).toBe(true));
  });
});
