import type { EditorState, TransactionSpec } from "@codemirror/state";

/**
 * Wrap or unwrap the selection with an inline markdown marker (`**`, `*`, `` ` ``, `||`).
 *
 * Looks outside the selection as well as inside it so double-clicking a word
 * inside `**word**` toggles the surrounding markers cleanly.
 */
export const toggleInlineMarker = (
  state: EditorState,
  marker: string,
): TransactionSpec => {
  const range = state.selection.main;
  const doc = state.doc;
  const selected = doc.sliceString(range.from, range.to);
  const len = marker.length;
  const char = marker[0];

  const isExactRun = (start: number, end: number): boolean =>
    doc.sliceString(Math.max(0, start - 1), start) !== char &&
    doc.sliceString(end, Math.min(doc.length, end + 1)) !== char;

  if (
    selected.length >= len * 2 &&
    selected.startsWith(marker) &&
    selected.endsWith(marker) &&
    selected[len] !== char &&
    selected[selected.length - len - 1] !== char
  ) {
    const inner = selected.slice(len, -len);
    return {
      changes: { from: range.from, to: range.to, insert: inner },
      selection: { anchor: range.from, head: range.from + inner.length },
    };
  }

  const before = doc.sliceString(Math.max(0, range.from - len), range.from);
  const after = doc.sliceString(range.to, Math.min(doc.length, range.to + len));
  if (
    before === marker &&
    after === marker &&
    isExactRun(range.from - len, range.to + len)
  ) {
    return {
      changes: {
        from: range.from - len,
        to: range.to + len,
        insert: selected,
      },
      selection: {
        anchor: range.from - len,
        head: range.from - len + selected.length,
      },
    };
  }

  const insert = `${marker}${selected}${marker}`;
  return {
    changes: { from: range.from, to: range.to, insert },
    selection: selected
      ? { anchor: range.from + len, head: range.from + len + selected.length }
      : { anchor: range.from + len },
  };
};

/**
 * Toggle a line prefix (`# `, `> `, `- `) across every line the selection
 * touches. Heading levels replace each other rather than stacking.
 */
export const toggleLinePrefix = (
  state: EditorState,
  prefix: string,
): TransactionSpec => {
  const range = state.selection.main;
  const doc = state.doc;
  const firstLine = doc.lineAt(range.from);
  const lastLine = doc.lineAt(range.to);

  const family = /^#+ /.test(prefix)
    ? /^#+ /
    : new RegExp(`^${escapeRegExp(prefix)}`);
  const lines: string[] = [];
  for (let n = firstLine.number; n <= lastLine.number; n++) {
    lines.push(doc.line(n).text);
  }

  const allHave = lines.every((text) => text.startsWith(prefix));
  const next = lines
    .map((text) =>
      allHave
        ? text.slice(prefix.length)
        : `${prefix}${text.replace(family, "")}`,
    )
    .join("\n");

  return {
    changes: { from: firstLine.from, to: lastLine.to, insert: next },
    selection: { anchor: firstLine.from, head: firstLine.from + next.length },
  };
};

/**
 * Insert a block on lines of its own, adding separating blank lines only where
 * surrounding text needs them, and leave the caret after it.
 */
export const insertBlock = (
  state: EditorState,
  block: string,
): TransactionSpec => {
  const range = state.selection.main;
  const doc = state.doc;
  const line = doc.lineAt(range.from);
  const at = line.text.trim() ? line.to : line.from;
  const needsLeading = at > 0;
  const needsTrailing = at < doc.length;
  const insert = `${needsLeading ? "\n\n" : ""}${block}${needsTrailing ? "\n\n" : "\n"}`;

  return {
    changes: { from: at, to: at, insert },
    selection: { anchor: at + insert.length },
  };
};

/**
 * Wrap the selected lines in a fenced code block, or unwrap them if they are
 * already fenced.
 */
export const toggleFencedCode = (state: EditorState): TransactionSpec => {
  const range = state.selection.main;
  const doc = state.doc;

  if (range.empty) {
    const line = doc.lineAt(range.from);
    const at = line.text.trim() ? line.to : line.from;
    const lead = at > 0 ? "\n\n" : "";
    const insert = `${lead}\`\`\`\n\n\`\`\``;
    return {
      changes: { from: at, to: at, insert },
      selection: { anchor: at + lead.length + 4 },
    };
  }

  const firstLine = doc.lineAt(range.from);
  const lastLine = doc.lineAt(range.to);
  const from = firstLine.from;
  const to = lastLine.to;

  const lines: string[] = [];
  for (let n = firstLine.number; n <= lastLine.number; n++) {
    lines.push(doc.line(n).text);
  }

  if (
    lines.length >= 2 &&
    /^\s*```/.test(lines[0]) &&
    /^\s*```\s*$/.test(lines[lines.length - 1])
  ) {
    const inner = lines.slice(1, -1).join("\n");
    return {
      changes: { from, to, insert: inner },
      selection: { anchor: from, head: from + inner.length },
    };
  }

  const above = firstLine.number > 1 ? doc.line(firstLine.number - 1) : null;
  const below =
    lastLine.number < doc.lines ? doc.line(lastLine.number + 1) : null;
  if (
    above &&
    below &&
    /^\s*```/.test(above.text) &&
    /^\s*```\s*$/.test(below.text)
  ) {
    const inner = lines.join("\n");
    return {
      changes: { from: above.from, to: below.to, insert: inner },
      selection: { anchor: above.from, head: above.from + inner.length },
    };
  }

  const body = lines.join("\n");
  const insert = `\`\`\`\n${body}\n\`\`\``;
  return {
    changes: { from, to, insert },
    selection: { anchor: from + 4, head: from + 4 + body.length },
  };
};

/**
 * A GitHub-flavoured markdown table skeleton.
 */
export const TABLE_BLOCK = [
  "| Column | Column |",
  "| --- | --- |",
  "|  |  |",
].join("\n");

/**
 * A minimal renderable mermaid flowchart starter.
 */
export const DIAGRAM_BLOCK = [
  "```mermaid",
  "flowchart TD",
  "  A[Start] --> B{Decision}",
  "  B -->|yes| C[Done]",
  "  B -->|no| A",
  "```",
].join("\n");

const escapeRegExp = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Wrap the selection as a markdown link and select the URL placeholder (or the
 * link text placeholder when nothing is selected).
 */
export const wrapAsLink = (state: EditorState): TransactionSpec => {
  const range = state.selection.main;
  const selected = state.doc.sliceString(range.from, range.to);
  const text = selected || "text";
  const url = "https://";
  const insert = `[${text}](${url})`;
  const urlFrom = range.from + 1 + text.length + 2;
  return {
    changes: { from: range.from, to: range.to, insert },
    selection: selected
      ? { anchor: urlFrom, head: urlFrom + url.length }
      : { anchor: range.from + 1, head: range.from + 1 + text.length },
  };
};
