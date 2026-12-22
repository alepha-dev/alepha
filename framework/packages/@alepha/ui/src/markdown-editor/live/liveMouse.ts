import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import { setPointerDown } from "./liveSource.ts";
import { tableCellOffset } from "./tableCellOffset.ts";

const anchorAt = (event: Event): HTMLAnchorElement | null =>
  event.target instanceof Element
    ? event.target.closest<HTMLAnchorElement>("a[href]")
    : null;

/**
 * Where a click in a drawn block belongs in its source: the cell of a table,
 * else the block's first line.
 */
const blockPosition = (view: EditorView, target: Element): number | null => {
  const block = target.closest(".alepha-live-block");
  if (!block) return null;
  const from = view.posAtDOM(block);
  const row = target.closest("tr");
  const table = block.querySelector("table");
  if (!row || !table) return from;
  const { doc } = view.state;
  const rowIndex = Array.from(table.querySelectorAll("tr")).indexOf(row);
  const cell = target.closest("th, td");
  // The second line of the source is the delimiter row, which is not drawn.
  const number = doc.lineAt(from).number + rowIndex + (rowIndex > 0 ? 1 : 0);
  if (number > doc.lines) return from;
  const line = doc.line(number);
  const cellIndex = cell ? Array.from(row.children).indexOf(cell) : 0;
  return line.from + tableCellOffset(line.text, cellIndex);
};

/**
 * The mouse over a live preview: a click on a link opens it, a click in a
 * drawn block goes to its source, and the source of a line shows only once
 * the button is released.
 */
export const liveMouse: Extension = EditorView.domEventHandlers({
  mousedown: (event, view) => {
    if (event.button !== 0) return false;
    if (anchorAt(event)) {
      // No caret: the line's markdown would replace the link under the
      // pointer before the click lands.
      event.preventDefault();
      return true;
    }
    if (event.target instanceof Element) {
      const position = blockPosition(view, event.target);
      if (position !== null) {
        event.preventDefault();
        view.focus();
        view.dispatch({ selection: { anchor: position } });
        return true;
      }
    }
    const { defaultView } = view.dom.ownerDocument;
    if (!defaultView) return false;
    view.dispatch({ effects: setPointerDown.of(true) });
    const release = () => {
      defaultView.removeEventListener("mouseup", release);
      defaultView.removeEventListener("dragend", release);
      // After CodeMirror's own handler, which sets the final selection.
      queueMicrotask(() => {
        if (view.dom.isConnected) {
          view.dispatch({ effects: setPointerDown.of(false) });
        }
      });
    };
    defaultView.addEventListener("mouseup", release);
    defaultView.addEventListener("dragend", release);
    return false;
  },
  click: (event) => {
    const anchor = anchorAt(event);
    if (!anchor) return false;
    const href = anchor.getAttribute("href") ?? "";
    if (!href || href.startsWith("#")) return false;
    // A browser follows no link inside an editable text. One of this site is
    // left to the page's router, which listens above.
    const external = anchor.origin !== anchor.ownerDocument.location.origin;
    if (external || event.metaKey || event.ctrlKey) {
      event.preventDefault();
      anchor.ownerDocument.defaultView?.open(
        anchor.href,
        "_blank",
        "noopener,noreferrer",
      );
      return true;
    }
    return false;
  },
});
