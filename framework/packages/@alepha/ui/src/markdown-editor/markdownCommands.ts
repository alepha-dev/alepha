import type { EditorView } from "@codemirror/view";

import {
  DIAGRAM_BLOCK,
  insertBlock,
  TABLE_BLOCK,
  toggleFencedCode,
  toggleInlineMarker,
  toggleLinePrefix,
  wrapAsLink,
} from "./markdownTransforms.ts";

export type MarkdownCommandId =
  | "edit.bold"
  | "edit.italic"
  | "edit.code"
  | "edit.spoiler"
  | "insert.heading1"
  | "insert.heading2"
  | "insert.heading3"
  | "insert.bulletList"
  | "insert.numberedList"
  | "insert.quote"
  | "insert.table"
  | "insert.codeBlock"
  | "insert.diagram"
  | "insert.divider"
  | "insert.link";

/**
 * Formatting commands dispatched against a live CodeMirror `EditorView`,
 * returning focus to the editor after each edit.
 */
export const markdownCommands: Record<
  MarkdownCommandId,
  (view: EditorView) => void
> = {
  "edit.bold": (v) => apply(v, toggleInlineMarker(v.state, "**")),
  "edit.italic": (v) => apply(v, toggleInlineMarker(v.state, "*")),
  "edit.code": (v) => apply(v, toggleInlineMarker(v.state, "`")),
  "edit.spoiler": (v) => apply(v, toggleInlineMarker(v.state, "||")),
  "insert.heading1": (v) => apply(v, toggleLinePrefix(v.state, "# ")),
  "insert.heading2": (v) => apply(v, toggleLinePrefix(v.state, "## ")),
  "insert.heading3": (v) => apply(v, toggleLinePrefix(v.state, "### ")),
  "insert.bulletList": (v) => apply(v, toggleLinePrefix(v.state, "- ")),
  "insert.numberedList": (v) => apply(v, toggleLinePrefix(v.state, "1. ")),
  "insert.quote": (v) => apply(v, toggleLinePrefix(v.state, "> ")),
  "insert.table": (v) => apply(v, insertBlock(v.state, TABLE_BLOCK)),
  "insert.codeBlock": (v) => apply(v, toggleFencedCode(v.state)),
  "insert.diagram": (v) => apply(v, insertBlock(v.state, DIAGRAM_BLOCK)),
  "insert.divider": (v) => apply(v, insertBlock(v.state, "---")),
  "insert.link": (v) => apply(v, wrapAsLink(v.state)),
};

const apply = (
  view: EditorView,
  spec: Parameters<EditorView["dispatch"]>[0],
): void => {
  view.dispatch(spec);
  view.focus();
};
