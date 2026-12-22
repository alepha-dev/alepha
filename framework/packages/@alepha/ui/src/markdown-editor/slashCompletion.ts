import {
  type CompletionContext,
  type CompletionResult,
  startCompletion,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";

/**
 * One entry of the `/` menu.
 */
export interface SlashMenuItem {
  label: string;
  /**
   * The markdown it stands for, shown beside the label: `##`, `[[`.
   */
  hint?: string;
  /**
   * What replaces the `/`.
   */
  insert: string;
  /**
   * Where the cursor lands in {@link insert}. Its end by default.
   */
  cursor?: number;
  /**
   * Opens the completions on what was inserted, for an item that starts a
   * reference the author has yet to pick.
   */
  complete?: boolean;
}

/**
 * The `/` menu as a CodeMirror completion source: it opens on a line that
 * holds a `/` and nothing else, and narrows as the label is typed after it.
 */
export const createSlashCompletion =
  (getItems: () => SlashMenuItem[]) =>
  (context: CompletionContext): CompletionResult | null => {
    const { state, pos } = context;
    const line = state.doc.lineAt(pos);
    const match = /^\s*\/([\p{L}\p{N} ]*)$/u.exec(line.text);
    if (!match || pos !== line.to) return null;
    for (
      let node = syntaxTree(state).resolveInner(pos, -1);
      node.parent;
      node = node.parent
    ) {
      if (node.name === "FencedCode") return null;
    }

    const query = match[1].trim().toLowerCase();
    const options = getItems()
      .filter((item) => item.label.toLowerCase().includes(query))
      .map((item) => ({
        label: item.label,
        detail: item.hint,
        type: "slash",
        apply: (
          view: Parameters<typeof startCompletion>[0],
          _completion: unknown,
          from: number,
          to: number,
        ) => {
          view.dispatch({
            changes: { from, to, insert: item.insert },
            selection: { anchor: from + (item.cursor ?? item.insert.length) },
            userEvent: "input.complete",
          });
          if (item.complete) startCompletion(view);
        },
      }));
    if (!options.length) return null;
    return { from: line.from + line.text.indexOf("/"), options, filter: false };
  };
