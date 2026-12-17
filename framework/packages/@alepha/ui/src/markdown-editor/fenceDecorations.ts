import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

/**
 * Line decorations that style a fenced code block as a continuous block,
 * including leading indentation and blank lines inside the fence.
 */
const CODE_LINE = Decoration.line({ class: "alepha-cm-code-line" });
const CODE_FIRST = Decoration.line({
  class: "alepha-cm-code-line alepha-cm-code-first",
});
const CODE_LAST = Decoration.line({
  class: "alepha-cm-code-line alepha-cm-code-last",
});

const fencedLines = (
  view: EditorView,
): { first: Set<number>; last: Set<number>; all: Set<number> } => {
  const all = new Set<number>();
  const first = new Set<number>();
  const last = new Set<number>();
  const doc = view.state.doc;

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== "FencedCode") return;
        const start = doc.lineAt(Math.min(node.from, doc.length)).number;
        const end = doc.lineAt(Math.min(node.to, doc.length)).number;
        first.add(start);
        last.add(end);
        for (let n = start; n <= end; n++) all.add(n);
      },
    });
  }

  return { first, last, all };
};

const build = (view: EditorView): DecorationSet => {
  const builder = new RangeSetBuilder<Decoration>();
  const { first, last, all } = fencedLines(view);
  const doc = view.state.doc;

  for (const n of [...all].sort((a, b) => a - b)) {
    const deco = first.has(n)
      ? CODE_FIRST
      : last.has(n)
        ? CODE_LAST
        : CODE_LINE;
    builder.add(doc.line(n).from, doc.line(n).from, deco);
  }

  return builder.finish();
};

/**
 * CodeMirror view plugin that applies fenced code block line decorations on
 * document and viewport updates.
 */
export const fenceBlockHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = build(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);
