import { EditorView } from "@codemirror/view";

/**
 * How long a scrolled-to line is held while what is above it takes its size.
 */
const SETTLE_MS = 1500;

/**
 * Scrolls a line of the source, counted from 1, to the top.
 *
 * The editor only guesses the height of what it has not drawn yet: an image
 * or an embed on the way there takes its real one once it loads, and moves
 * the line. The scroll is done again on each such change, until the layout
 * settles or the reader scrolls.
 */
export const scrollToLine = (view: EditorView, line: number): void => {
  const scroll = () => {
    const { doc } = view.state;
    view.dispatch({
      effects: EditorView.scrollIntoView(
        doc.line(Math.max(1, Math.min(line, doc.lines))).from,
        { y: "start", yMargin: 24 },
      ),
    });
  };
  scroll();
  if (typeof ResizeObserver === "undefined") return;

  const window = view.dom.ownerDocument.defaultView;
  if (!window) return;
  const observer = new ResizeObserver(() => {
    // Not from within the observer's own turn: the scroll measures again.
    window.requestAnimationFrame(() => {
      if (view.dom.isConnected && !done) scroll();
    });
  });
  let done = false;
  const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
  const stop = () => {
    done = true;
    observer.disconnect();
    window.clearTimeout(timer);
    for (const name of events) window.removeEventListener(name, stop, true);
  };
  const timer = window.setTimeout(stop, SETTLE_MS);
  for (const name of events) window.addEventListener(name, stop, true);
  observer.observe(view.contentDOM);
};
