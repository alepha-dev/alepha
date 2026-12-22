import { startCompletion } from "@codemirror/autocomplete";
import { openSearchPanel } from "@codemirror/search";
import type { EditorView } from "@codemirror/view";

import { scrollToLine } from "./scrollToLine.ts";

/**
 * What a page does to a mounted editor beyond formatting. Handed over with
 * the view, so a server-rendered page never imports CodeMirror for them.
 */
export interface MarkdownEditorControls {
  /**
   * Scrolls a line of the source, counted from 1, to the top.
   */
  scrollToLine: (line: number) => void;
  /**
   * Opens the search panel, which sees the whole text where the page's own
   * find only sees the lines drawn.
   */
  search: () => void;
  /**
   * Uploads a file and inserts what stands for it at the cursor, as a drop
   * would. Does nothing without an upload handler.
   */
  addFile: (file: File) => Promise<void>;
  /**
   * Types a text at the cursor and opens the completions on it, for a button
   * that starts a reference the author has yet to pick.
   */
  insertAndComplete: (text: string) => void;
}

export const createEditorControls = (
  view: EditorView,
  addFile: MarkdownEditorControls["addFile"],
): MarkdownEditorControls => ({
  scrollToLine: (line) => scrollToLine(view, line),
  search: () => {
    openSearchPanel(view);
  },
  addFile,
  insertAndComplete: (text) => {
    view.dispatch({
      ...view.state.replaceSelection(text),
      userEvent: "input",
      scrollIntoView: true,
    });
    view.focus();
    startCompletion(view);
  },
});
