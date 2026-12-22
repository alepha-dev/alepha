import { diffLines } from "@alepha/ui/admin";
import type { CodePatchFile } from "@lore/build/web";

type Hunk = NonNullable<CodePatchFile["hunks"]>[number];

/**
 * One change a bot made to a file: the text it replaced and its replacement.
 */
export interface SessionFileEdit {
  old: string;
  new: string;
  /**
   * The whole file was written: `created` when there was none before.
   */
  write?: "created" | "rewritten";
}

/**
 * Unchanged lines shown around a change.
 */
const CONTEXT = 3;

/**
 * The most pairs of lines compared one by one; past it, the changed stretch
 * reads as removed then added.
 */
const MAX_COMPARED = 2_000_000;

/**
 * The file as the bot left it: what the repository has, with each edit made
 * again unless it is there already (its branch was pushed), and how many had
 * to be. `undefined` when one no longer finds its place, so what the
 * repository has is the best answer.
 */
export const applyEdits = (
  text: string | undefined,
  edits: ReadonlyArray<SessionFileEdit>,
): { text: string; made: number } | undefined => {
  let current = text;
  let made = 0;
  for (const edit of edits) {
    if (edit.write) {
      if (current !== edit.new) made += 1;
      current = edit.new;
      continue;
    }
    if (current === undefined) return undefined;
    // An edit that only takes text away leaves its new text there before it
    // too: the old one tells.
    const there =
      current.includes(edit.new) &&
      !(edit.old.includes(edit.new) && current.includes(edit.old));
    if (there) continue;
    if (edit.old === "" || !current.includes(edit.old)) return undefined;
    current = replaceOnce(current, edit.old, edit.new);
    made += 1;
  }
  return current === undefined ? undefined : { text: current, made };
};

/**
 * The file as the bot found it, each edit undone from the last. `undefined`
 * when one cannot be: a file written over kept nothing of what it was.
 */
export const revertEdits = (
  text: string,
  edits: ReadonlyArray<SessionFileEdit>,
): string | undefined => {
  let current = text;
  for (const edit of edits.toReversed()) {
    if (edit.write === "created") return "";
    if (edit.write || edit.new === "" || !current.includes(edit.new)) {
      return undefined;
    }
    current = replaceOnce(current, edit.new, edit.old);
  }
  return current;
};

/**
 * What changed between two versions of a file, as a diff's hunks.
 */
export const textHunks = (
  path: string,
  before: string,
  after: string,
): Hunk[] => {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const lines: Hunk["lines"] = [];
  const push = (kind: Hunk["lines"][number]["kind"], text: string) => {
    const oldLine = kind === "add" ? undefined : ++at.old;
    const newLine = kind === "del" ? undefined : ++at.new;
    lines.push({
      kind,
      text,
      ...(oldLine ? { oldLine } : {}),
      ...(newLine ? { newLine } : {}),
      anchor:
        kind === "del" ? `${path}:old:${oldLine}` : `${path}:new:${newLine}`,
    });
  };
  const at = { old: 0, new: 0 };
  for (const text of a.slice(0, head)) push("context", text);
  for (const line of compare(
    a.slice(head, a.length - tail),
    b.slice(head, b.length - tail),
  )) {
    push(line.kind, line.text);
  }
  for (const text of a.slice(a.length - tail)) push("context", text);
  return cut(lines);
};

/**
 * The same, from the edits alone when the file they changed is not known:
 * each is a hunk with no line numbers.
 */
export const editHunks = (
  path: string,
  edits: ReadonlyArray<SessionFileEdit>,
): Hunk[] => {
  let start = 1;
  return edits.map((edit, index) => {
    const lines = compare(linesOf(edit.old), linesOf(edit.new)).map(
      (line, at) => ({ ...line, anchor: `${path}:edit:${index}.${at}` }),
    );
    const hunk = {
      oldStart: start,
      oldLines: lines.length,
      newStart: start,
      newLines: lines.length,
      lines,
    };
    // Apart from the one before, so a rule is drawn between them.
    start += lines.length + 1;
    return hunk;
  });
};

const replaceOnce = (text: string, from: string, to: string): string => {
  const at = text.indexOf(from);
  return `${text.slice(0, at)}${to}${text.slice(at + from.length)}`;
};

/**
 * A text's lines, its final newline not counted as an empty last line.
 */
const linesOf = (text: string): string[] =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n");

const compare = (
  a: string[],
  b: string[],
): Array<{ kind: "context" | "add" | "del"; text: string }> => {
  if (!a.length || !b.length || a.length * b.length > MAX_COMPARED) {
    return [
      ...a.map((text) => ({ kind: "del" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }
  return diffLines(a.join("\n"), b.join("\n")).map(({ type, text }) => ({
    kind: type === "same" ? "context" : type === "add" ? "add" : "del",
    text,
  }));
};

/**
 * Hunks around the changed lines, two of them joined when their context
 * would touch.
 */
const cut = (lines: Hunk["lines"]): Hunk[] => {
  const hunks: Hunk[] = [];
  let from = -1;
  let to = -1;
  const close = () => {
    if (from < 0) return;
    const part = lines.slice(from, to);
    const count = (side: "oldLine" | "newLine") =>
      part.filter((it) => it[side] !== undefined).length;
    hunks.push({
      oldStart: part.find((it) => it.oldLine)?.oldLine ?? 0,
      oldLines: count("oldLine"),
      newStart: part.find((it) => it.newLine)?.newLine ?? 0,
      newLines: count("newLine"),
      lines: part,
    });
  };
  lines.forEach((line, index) => {
    if (line.kind === "context") return;
    if (from < 0 || index - CONTEXT > to) {
      close();
      from = Math.max(0, index - CONTEXT);
    }
    to = Math.min(lines.length, index + CONTEXT + 1);
  });
  close();
  return hunks;
};
