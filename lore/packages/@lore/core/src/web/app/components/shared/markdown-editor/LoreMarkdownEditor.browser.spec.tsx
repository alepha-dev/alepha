import { completionStatus, currentCompletions } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import { render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { describe, it } from "vitest";

import type { WikiLinkSuggestion } from "../element/wikiLinkSuggestion.ts";
import LoreMarkdownEditor from "./LoreMarkdownEditor.client.tsx";
import { preloadMarkdownEditor } from "./MarkdownEditor.tsx";

preloadMarkdownEditor();

const EPIC: WikiLinkSuggestion = {
  key: "epic:3",
  kind: "epic",
  token: "#E3",
  label: "Quality epic",
};

const QUEST: WikiLinkSuggestion = {
  key: "quest:12",
  kind: "quest",
  token: "#Q12",
  label: "Seeded quest",
};

/**
 * The `[[` lists load on the editor's first focus (#Q4817), so an author can
 * type `[[#Q` before they arrive. The picker must open once they do, and
 * take in a list that arrives while it is already open (#Q5833).
 */
describe("LoreMarkdownEditor completions", () => {
  const mount = async () => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    await alepha.start();
    let view: EditorView | null = null;
    const ui = (suggestions?: WikiLinkSuggestion[]) => (
      <AlephaContext.Provider value={alepha}>
        <LoreMarkdownEditor
          value=""
          mode="edit"
          onChange={() => {}}
          wikiLinkSuggestions={suggestions}
          onViewReady={(next) => {
            view = next;
          }}
        />
      </AlephaContext.Provider>
    );
    const result = render(ui([]));
    const editor = await waitFor(
      () => {
        if (!view) throw new Error("editor not mounted yet");
        return view as EditorView;
      },
      { timeout: 5_000 },
    );
    return {
      editor,
      rerender: (s?: WikiLinkSuggestion[]) => result.rerender(ui(s)),
    };
  };

  it("opens the picker over a query typed before the list arrived", async ({
    expect,
  }) => {
    const { editor, rerender } = await mount();
    editor.focus();
    editor.dispatch({
      changes: { from: 0, insert: "[[#Q" },
      selection: { anchor: 4 },
    });
    // Nothing to offer yet: no picker.
    expect(completionStatus(editor.state)).toBeNull();

    rerender([QUEST]);

    await waitFor(() => expect(completionStatus(editor.state)).not.toBeNull());
  });

  it("leaves the picker shut when the list arrives with no query typed", async ({
    expect,
  }) => {
    const { editor, rerender } = await mount();
    editor.focus();
    editor.dispatch({
      changes: { from: 0, insert: "plain text" },
      selection: { anchor: 10 },
    });

    rerender([QUEST]);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(completionStatus(editor.state)).toBeNull();
  });

  it("takes in a list that arrives while the picker is already open", async ({
    expect,
  }) => {
    const { editor, rerender } = await mount();
    editor.focus();
    editor.dispatch({
      changes: { from: 0, insert: "[[#Q" },
      selection: { anchor: 4 },
    });

    rerender([EPIC]);
    await waitFor(() =>
      expect(currentCompletions(editor.state).map((it) => it.label)).toEqual([
        "Quality epic",
      ]),
    );

    rerender([EPIC, QUEST]);
    await waitFor(() =>
      expect(currentCompletions(editor.state).map((it) => it.label)).toEqual([
        "Quality epic",
        "Seeded quest",
      ]),
    );
  });
});
