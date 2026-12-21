import { diffLines } from "@alepha/ui/admin";
import type { TraceCardHunk, TraceEditCard } from "@lore/core/schemas";

/**
 * One row of a Diff card's unified diff.
 */
export interface JobDiffRow {
  type: "add" | "remove" | "same" | "gap";
  text: string;
  oldLine?: number;
  newLine?: number;
}

/**
 * One file's card: consecutive edits to it within one run of tools folded
 * together (#Q5766).
 */
export interface JobDiffFile {
  path: string;
  created: boolean;
  rewritten: boolean;
  edits: number;
  added: number;
  removed: number;
  truncated: boolean;
  rows: JobDiffRow[];
}

/**
 * Builds the Diff card's unified diff from `edit` card payloads (#E245,
 * #Q5766) with the line differ `@alepha/ui/admin` already has.
 *
 * Edit's input has no line offsets, so an edit's hunk is numbered from 1;
 * a Write is the whole file, numbered from its real first line. A Write
 * over a file that existed shows its new content as added: its old content
 * is not in the call.
 */
export class JobDiff {
  /**
   * How many diff lines a card shows before "N more lines".
   */
  public static readonly LINES = 12;

  /**
   * The rows of one hunk: the lines both sides share at its edges kept as
   * context, the middle diffed.
   */
  public static hunkRows(hunk: TraceCardHunk): JobDiffRow[] {
    const rows: JobDiffRow[] = [];
    const before = JobDiff.lines(hunk.old);
    const after = JobDiff.lines(hunk.new);
    let oldLine = 1;
    let newLine = 1;
    const diff =
      before.length === 0
        ? after.map((text) => ({ type: "add" as const, text }))
        : after.length === 0
          ? before.map((text) => ({ type: "remove" as const, text }))
          : diffLines(before.join("\n"), after.join("\n"));
    for (const line of diff) {
      if (line.type === "add") {
        rows.push({ type: "add", text: line.text, newLine: newLine++ });
      } else if (line.type === "remove") {
        rows.push({ type: "remove", text: line.text, oldLine: oldLine++ });
      } else {
        rows.push({
          type: "same",
          text: line.text,
          oldLine: oldLine++,
          newLine: newLine++,
        });
      }
    }
    return rows;
  }

  /**
   * One file's card from the edit cards of the steps folded into it, in
   * order.
   */
  public static file(cards: TraceEditCard[]): JobDiffFile {
    const rows: JobDiffRow[] = [];
    let hunks = 0;
    for (const card of cards) {
      for (const hunk of card.hunks) {
        if (hunks > 0) rows.push({ type: "gap", text: "" });
        rows.push(...JobDiff.hunkRows(hunk));
        hunks += 1;
      }
    }
    const first = cards[0];
    const truncated = cards.some((card) => card.truncated === true);
    return {
      path: first?.path ?? "",
      created: cards.some((card) => card.created === true),
      rewritten:
        !cards.some((card) => card.created === true) &&
        cards.some((card) => card.rewritten === true),
      edits: cards.reduce((sum, card) => sum + card.edits, 0),
      // The diff's own counts, unless the text was cut: then the server's,
      // taken over the whole text.
      added: truncated
        ? cards.reduce((sum, card) => sum + card.added, 0)
        : rows.filter((row) => row.type === "add").length,
      removed: truncated
        ? cards.reduce((sum, card) => sum + card.removed, 0)
        : rows.filter((row) => row.type === "remove").length,
      truncated,
      rows,
    };
  }

  /**
   * One file's card from a unified diff a bot showed on a card (#E249):
   * `@@ -a,b +c,d @@` headers number the rows, the `---` / `+++` /
   * `diff` lines before the first hunk are skipped, and a patch with no header is numbered from 1.
   */
  public static fromPatch(path: string, patch: string): JobDiffFile {
    const rows: JobDiffRow[] = [];
    let oldLine = 1;
    let newLine = 1;
    let hunks = 0;
    for (const line of JobDiff.lines(patch)) {
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (header) {
        if (hunks > 0) rows.push({ type: "gap", text: "" });
        hunks += 1;
        oldLine = Number(header[1]);
        newLine = Number(header[2]);
        continue;
      }
      // File headers come before the first hunk; inside one, `---` is a
      // removed line starting with `--`.
      if (hunks === 0 && /^(---|\+\+\+|diff |index )/.test(line)) continue;
      if (line.startsWith("\\")) continue;
      if (line.startsWith("+")) {
        rows.push({ type: "add", text: line.slice(1), newLine: newLine++ });
      } else if (line.startsWith("-")) {
        rows.push({ type: "remove", text: line.slice(1), oldLine: oldLine++ });
      } else {
        rows.push({
          type: "same",
          text: line.startsWith(" ") ? line.slice(1) : line,
          oldLine: oldLine++,
          newLine: newLine++,
        });
      }
    }
    return {
      path,
      created: false,
      rewritten: false,
      edits: 1,
      added: rows.filter((row) => row.type === "add").length,
      removed: rows.filter((row) => row.type === "remove").length,
      truncated: false,
      rows,
    };
  }

  /**
   * A text's lines, its final newline not counted as an empty last line.
   */
  public static lines(text: string): string[] {
    if (!text) return [];
    return text.replace(/\n$/, "").split("\n");
  }
}
