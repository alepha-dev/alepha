import { syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  type Range,
  StateField,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

import { BlockWidget } from "./BlockWidget.ts";
import type { LiveBlockStore } from "./LiveBlockStore.ts";
import { refreshLivePreview } from "./liveInline.ts";
import type { LivePreviewOptions } from "./LivePreviewOptions.ts";
import { isSourceShown, liveSourceField } from "./liveSource.ts";

/**
 * The blocks that read nothing like their source, each as the lines it
 * takes: tables, mermaid diagrams, and the lines the app draws itself.
 */
export const liveBlockRanges = (
  state: EditorState,
  options: LivePreviewOptions,
): { from: number; to: number; source: string }[] => {
  const blocks: { from: number; to: number; source: string }[] = [];
  const { doc } = state;

  const add = (from: number, to: number) => {
    const first = doc.lineAt(from);
    const last = doc.lineAt(Math.min(to, doc.length));
    const indent = first.text.length - first.text.trimStart().length;
    const lines = doc
      .sliceString(first.from, last.to)
      .split("\n")
      .map((line) =>
        line.slice(0, indent).trim() ? line : line.slice(indent),
      );
    blocks.push({ from: first.from, to: last.to, source: lines.join("\n") });
  };

  const covered: { from: number; to: number }[] = [];
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name === "Blockquote") return false;
      if (node.name === "Table") {
        add(node.from, node.to);
        return false;
      }
      if (node.name === "FencedCode") {
        covered.push({ from: node.from, to: node.to });
        const info = node.node.getChild("CodeInfo");
        const closed = node.node.getChildren("CodeMark").length > 1;
        if (
          info &&
          closed &&
          doc.sliceString(info.from, info.to).trim() === "mermaid"
        ) {
          add(node.from, node.to);
        }
        return false;
      }
      return undefined;
    },
  });

  if (options.renderBlock) {
    let position = 0;
    for (const text of doc.iterLines()) {
      const line = text.trim();
      const from = position;
      position += text.length + 1;
      if (!line.startsWith("!")) continue;
      if (covered.some((code) => code.from <= from && code.to >= from)) {
        continue;
      }
      if (options.renderBlock(line) === undefined) continue;
      blocks.push({ from, to: from + text.length, source: line });
    }
  }

  return blocks.sort((a, b) => a.from - b.from);
};

/**
 * Replaces each block with its rendering, unless the selection is in it.
 *
 * A state field and not a view plugin: CodeMirror only takes a decoration
 * that replaces whole lines from the state.
 */
export const liveBlocks = (
  store: LiveBlockStore,
  options: () => LivePreviewOptions,
): Extension => {
  const build = (state: EditorState): DecorationSet => {
    const ranges: Range<Decoration>[] = [];
    for (const block of liveBlockRanges(state, options())) {
      if (isSourceShown(state, block.from, block.to)) continue;
      ranges.push(
        Decoration.replace({
          widget: new BlockWidget(block.source, store),
          block: true,
        }).range(block.from, block.to),
      );
    }
    return Decoration.set(ranges, true);
  };

  return StateField.define<DecorationSet>({
    create: build,
    update: (value, transaction) =>
      transaction.docChanged ||
      transaction.startState.field(liveSourceField, false) !==
        transaction.state.field(liveSourceField) ||
      syntaxTree(transaction.startState) !== syntaxTree(transaction.state) ||
      transaction.effects.some((effect) => effect.is(refreshLivePreview))
        ? build(transaction.state)
        : value,
    provide: (field) => EditorView.decorations.from(field),
  });
};
