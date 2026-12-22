import { openSearchPanel } from "@codemirror/search";
import { EditorView } from "@codemirror/view";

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
}

export const createEditorControls = (
  view: EditorView,
): MarkdownEditorControls => ({
  scrollToLine: (line) => {
    const { doc } = view.state;
    view.dispatch({
      effects: EditorView.scrollIntoView(
        doc.line(Math.max(1, Math.min(line, doc.lines))).from,
        { y: "start", yMargin: 24 },
      ),
    });
  },
  search: () => {
    openSearchPanel(view);
  },
});
