import { syntaxTree } from "@codemirror/language";
import { type Extension, type Range, StateEffect } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { defaultUrlTransform } from "react-markdown";

import { markdownLinkClassName } from "../../markdown/markdownLinkClassName.ts";
import { CheckboxWidget } from "./CheckboxWidget.ts";
import { LinkWidget } from "./LinkWidget.ts";
import type { LivePreviewOptions } from "./LivePreviewOptions.ts";
import { isSourceShown, liveSourceField } from "./liveSource.ts";
import { MarkWidget } from "./MarkWidget.ts";
import { parseResolvedLink } from "./resolvedLink.ts";

/**
 * Redraws the preview over an unchanged text: the app's references resolved
 * to something new.
 */
export const refreshLivePreview = StateEffect.define<null>();

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

const HIDDEN = Decoration.replace({});
const BULLET = Decoration.replace({ widget: new MarkWidget("bullet") });
const DIVIDER = Decoration.replace({ widget: new MarkWidget("divider") });
const LIST_MARK = Decoration.mark({ class: "alepha-live-list-mark" });
const INLINE_CODE = Decoration.mark({ class: "alepha-live-code" });
const SPOILER = Decoration.mark({ class: "alepha-live-spoiler" });
const BLANK = Decoration.line({ class: "alepha-live-blank" });
const QUOTE = Decoration.line({ class: "alepha-live-quote" });
const FENCE = Decoration.line({ class: "alepha-live-fence" });
const CODE_LINE = Decoration.line({ class: "alepha-cm-code-line" });
const HEADINGS = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `alepha-live-heading alepha-live-h${level}` }),
);

/**
 * `||text||`, as `remarkSpoiler` reads it on one line.
 */
const SPOILER_SOURCE = /\|\|(?=\S)([^|\n]+?)\|\|/g;

const anchorMark = (href: string): Decoration =>
  Decoration.mark({
    tagName: "a",
    class: markdownLinkClassName,
    attributes: { href },
  });

const isCode = (name: string): boolean =>
  name === "InlineCode" ||
  name === "FencedCode" ||
  name === "CodeBlock" ||
  name === "Table";

const build = (
  view: EditorView,
  options: LivePreviewOptions,
): { decorations: DecorationSet; atoms: DecorationSet } => {
  const { state } = view;
  const { doc } = state;
  const ranges: Range<Decoration>[] = [];
  const atoms: Range<Decoration>[] = [];
  const lineClasses = new Set<string>();

  const shown = (from: number, to: number) => isSourceShown(state, from, to);
  const lineShown = (at: number) => {
    const line = doc.lineAt(at);
    return shown(line.from, line.to);
  };
  const hide = (from: number, to: number) => {
    if (to > from) ranges.push(HIDDEN.range(from, to));
  };
  /**
   * The end of a mark and of the space that belongs to it.
   */
  const pastSpace = (to: number) =>
    doc.sliceString(to, to + 1) === " " ? to + 1 : to;
  // A node can span two visible ranges: its line classes are added once.
  const styleLine = (at: number, key: string, decoration: Decoration) => {
    const { from } = doc.lineAt(at);
    if (lineClasses.has(`${key}:${from}`)) return;
    lineClasses.add(`${key}:${from}`);
    ranges.push(decoration.range(from));
  };
  const eachLine = (from: number, to: number, visit: (at: number) => void) => {
    const last = doc.lineAt(Math.min(to, doc.length)).number;
    for (let n = doc.lineAt(from).number; n <= last; n++)
      visit(doc.line(n).from);
  };

  const link = (node: SyntaxNode) => {
    // `[text]` alone, and the halves of an app's `[[token]]`, name no URL.
    if (!node.getChild("URL")) return;
    const source = doc.sliceString(node.from, node.to);
    const parsed = parseResolvedLink(options.resolve?.(source) ?? source);
    if (!parsed) return;
    if (node.name === "Image" || parsed.link.image) {
      ranges.push(
        Decoration.replace({ widget: new LinkWidget(parsed.link) }).range(
          node.from,
          node.to,
        ),
      );
      return;
    }
    const marks = node.getChildren("LinkMark");
    if (marks.length < 2 || marks[1].from <= marks[0].to) return;
    hide(node.from, marks[0].to);
    ranges.push(anchorMark(parsed.link.href).range(marks[0].to, marks[1].from));
    hide(marks[1].from, node.to);
  };

  const listDepth = new Map<number, { depth: number; first: boolean }>();
  const listItem = (node: SyntaxNode) => {
    let depth = 0;
    for (let up: SyntaxNode | null = node; up; up = up.parent) {
      if (up.name === "ListItem") depth += 1;
    }
    const first = doc.lineAt(node.from).from;
    eachLine(node.from, node.to, (at) => {
      if (listDepth.get(at)?.first) return;
      listDepth.set(at, { depth, first: at === first });
    });
    const mark = node.getChild("ListMark");
    if (!mark) return;
    const end = pastSpace(mark.to);
    const task = node.getChild("Task")?.getChild("TaskMarker");
    if (!lineShown(node.from)) {
      if (task) {
        hide(mark.from, end);
        const label = doc.sliceString(task.to, doc.lineAt(task.to).to).trim();
        const checked = /x/i.test(doc.sliceString(task.from, task.to));
        ranges.push(
          Decoration.replace({
            widget: new CheckboxWidget(checked, label),
          }).range(task.from, task.to),
        );
        return;
      }
      if (node.parent?.name === "BulletList") {
        ranges.push(BULLET.range(mark.from, end));
        return;
      }
    }
    ranges.push(LIST_MARK.range(mark.from, end));
  };

  const enter = (node: SyntaxNode): boolean | undefined => {
    const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
    if (heading) {
      eachLine(node.from, node.to, (at) =>
        styleLine(at, "heading", HEADINGS[Number(heading[1]) - 1]),
      );
      return undefined;
    }
    switch (node.name) {
      case "HeaderMark": {
        if (lineShown(node.from)) return undefined;
        const line = doc.lineAt(node.from);
        const opening = !doc.sliceString(line.from, node.from).trim();
        if (opening) hide(node.from, pastSpace(node.to));
        else
          hide(
            line.from +
              line.text.slice(0, node.from - line.from).trimEnd().length,
            node.to,
          );
        return undefined;
      }
      case "EmphasisMark":
      case "StrikethroughMark":
        if (!lineShown(node.from)) hide(node.from, node.to);
        return undefined;
      case "InlineCode": {
        ranges.push(INLINE_CODE.range(node.from, node.to));
        if (lineShown(node.from)) return false;
        for (const mark of node.getChildren("CodeMark")) {
          hide(mark.from, mark.to);
        }
        return false;
      }
      case "Escape":
        if (!lineShown(node.from)) hide(node.from, node.from + 1);
        return undefined;
      case "Image":
      case "Link":
        if (lineShown(node.from)) return undefined;
        link(node);
        return node.name === "Image" ? false : undefined;
      case "Autolink":
      case "URL": {
        const parent = node.parent?.name;
        if (parent === "Link" || parent === "Image" || parent === "Autolink") {
          return undefined;
        }
        if (parent === "LinkReference" || lineShown(node.from)) return false;
        const url = node.name === "Autolink" ? node.getChild("URL") : node;
        if (!url) return false;
        hide(node.from, url.from);
        ranges.push(
          anchorMark(autolinkHref(doc.sliceString(url.from, url.to))).range(
            url.from,
            url.to,
          ),
        );
        hide(url.to, node.to);
        return false;
      }
      case "Blockquote":
        eachLine(node.from, node.to, (at) => styleLine(at, "quote", QUOTE));
        return undefined;
      case "QuoteMark":
        if (!lineShown(node.from)) hide(node.from, pastSpace(node.to));
        return undefined;
      case "ListItem":
        listItem(node);
        return undefined;
      case "HorizontalRule":
        if (!lineShown(node.from)) {
          ranges.push(DIVIDER.range(node.from, node.to));
        }
        return false;
      case "CodeBlock":
        eachLine(node.from, node.to, (at) => styleLine(at, "code", CODE_LINE));
        return false;
      case "FencedCode": {
        if (shown(doc.lineAt(node.from).from, node.to)) return false;
        const marks = node.getChildren("CodeMark");
        for (const mark of marks) {
          const line = doc.lineAt(mark.from);
          styleLine(line.from, "fence", FENCE);
          hide(mark.from, line.to);
        }
        return false;
      }
      case "Table":
        return false;
      default:
        return undefined;
    }
  };

  for (const visible of view.visibleRanges) {
    const tree = syntaxTree(state);
    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter: (node) => enter(node.node),
    });

    eachLine(visible.from, visible.to, (at) => {
      const line = doc.lineAt(at);
      if (shown(line.from, line.to)) return;
      const inCode = (from: number): boolean => {
        for (
          let node: SyntaxNode | null = tree.resolveInner(from, 1);
          node;
          node = node.parent
        ) {
          if (isCode(node.name)) return true;
        }
        return false;
      };
      if (!line.text.trim()) {
        if (!inCode(line.from)) styleLine(line.from, "blank", BLANK);
        return;
      }
      for (const match of line.text.matchAll(SPOILER_SOURCE)) {
        const from = line.from + match.index;
        const to = from + match[0].length;
        if (inCode(from)) continue;
        hide(from, from + 2);
        ranges.push(SPOILER.range(from + 2, to - 2));
        hide(to - 2, to);
      }
      if (!options.references || !options.resolve) return;
      for (const match of line.text.matchAll(options.references)) {
        const from = line.from + match.index;
        if (inCode(from)) continue;
        // What follows goes along, up to the next bracket: the app may read
        // it as part of the reference, as a title written again after it.
        const tail = /^[^[\]]*/.exec(
          line.text.slice(match.index + match[0].length),
        )![0];
        const parsed = parseResolvedLink(options.resolve(match[0] + tail));
        if (!parsed) continue;
        const to =
          from +
          match[0].length +
          Math.max(0, tail.length - parsed.rest.length);
        ranges.push(
          Decoration.replace({ widget: new LinkWidget(parsed.link) }).range(
            from,
            to,
          ),
        );
      }
    });
  }

  for (const [at, item] of listDepth) {
    const line = doc.lineAt(at);
    ranges.push(
      Decoration.line({
        class: item.first
          ? "alepha-live-item alepha-live-item-first"
          : "alepha-live-item",
        attributes: { style: `--alepha-live-depth: ${item.depth}` },
      }).range(at),
    );
    // The indentation is drawn by the depth, on the cursor's line too, so a
    // nested item does not move sideways when it is entered.
    const indent = line.text.length - line.text.trimStart().length;
    if (indent > 0 && indent < line.text.length) {
      const range = HIDDEN.range(line.from, line.from + indent);
      ranges.push(range);
      atoms.push(range);
    }
  }

  return {
    decorations: Decoration.set(ranges, true),
    atoms: Decoration.set(atoms, true),
  };
};

const autolinkHref = (url: string): string => {
  if (/^www\./i.test(url)) return `http://${url}`;
  if (/^[^\s:/]+@[^\s:/]+$/.test(url)) return `mailto:${url}`;
  return defaultUrlTransform(url);
};

/**
 * Hides the markdown of every line but the shown ones, and draws what it
 * means. Only the visible lines are looked at.
 */
export const liveInline = (options: () => LivePreviewOptions): Extension => {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      atoms: DecorationSet;

      constructor(view: EditorView) {
        ({ decorations: this.decorations, atoms: this.atoms } = build(
          view,
          options(),
        ));
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.startState.field(liveSourceField, false) !==
            update.state.field(liveSourceField) ||
          syntaxTree(update.startState) !== syntaxTree(update.state) ||
          update.transactions.some((transaction) =>
            transaction.effects.some((effect) => effect.is(refreshLivePreview)),
          )
        ) {
          ({ decorations: this.decorations, atoms: this.atoms } = build(
            update.view,
            options(),
          ));
        }
      }
    },
    { decorations: (value) => value.decorations },
  );
  return [
    plugin,
    EditorView.atomicRanges.of(
      (view) => view.plugin(plugin)?.atoms ?? Decoration.none,
    ),
  ];
};
