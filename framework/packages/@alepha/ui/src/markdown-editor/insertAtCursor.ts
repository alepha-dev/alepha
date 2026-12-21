import type { EditorState, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/**
 * Build a transaction that inserts `text` at the current caret position,
 * replacing any active selection.
 */
export const buildInsertion = (
  state: EditorState,
  text: string,
): TransactionSpec & {
  changes: { from: number; to: number; insert: string };
  selection: { anchor: number };
} => {
  const range = state.selection.main;
  return {
    changes: { from: range.from, to: range.to, insert: text },
    selection: { anchor: range.from + text.length },
  };
};

/**
 * Insert markdown text at the caret and keep focus in the editor.
 */
export const insertAtCursor = (view: EditorView, text: string): void => {
  view.dispatch(buildInsertion(view.state, text));
  view.focus();
};

/**
 * Format an uploaded image reference as markdown, stripping brackets and
 * parentheses from the alt text so it cannot terminate the markdown image
 * syntax early.
 */
export const imageMarkdown = (name: string, reference: string): string =>
  `![${name.replace(/[[\]()]/g, "")}](${reference})`;

/**
 * What an upload answers: a reference, inserted as `![name](reference)`, or
 * the whole markdown to insert when the text names a file another way.
 */
export type ImageUploadResult = string | { markdown: string };

/**
 * The markdown an upload's answer is inserted as.
 */
export const uploadMarkdown = (
  name: string,
  result: ImageUploadResult,
): string =>
  typeof result === "string" ? imageMarkdown(name, result) : result.markdown;
