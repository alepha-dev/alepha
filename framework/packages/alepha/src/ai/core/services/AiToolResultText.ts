/**
 * A tool result as the text a model reads, held under a length.
 *
 * Cutting the serialized text at the length leaves JSON broken mid-string,
 * and a model then reads half a record as if it were whole. A result that is
 * JSON is shrunk instead: the longest list loses its last items and the
 * longest text is shortened, until the whole fits, and it comes back wrapped
 * as `{ "truncated": "<what was cut, and what to do>", "result": ... }`,
 * still valid JSON. JSON that cannot be shrunk that way (an object of
 * thousands of keys) comes back in the same wrapper, its text cut and held
 * as a string. Text that is not JSON is cut, with the same kind of note
 * after it.
 */
export class AiToolResultText {
  /**
   * Characters kept for the wrapper and its note.
   */
  protected readonly reserve = 400;

  /**
   * Rounds of shrinking before the plain cut takes over: a guard, never
   * reached by a result made of lists and strings.
   */
  protected readonly maxRounds = 500;

  /**
   * `result` as text, at most `cap` characters.
   */
  public fit(result: unknown, cap: number): string {
    const text =
      typeof result === "string" ? result : JSON.stringify(result ?? null);
    if (text.length <= cap) {
      return text;
    }
    const value = typeof result === "string" ? this.parse(result) : result;
    if (value !== undefined && typeof value === "object" && value !== null) {
      const fitted = this.shrink(value, text.length, cap);
      if (fitted !== undefined) {
        return fitted;
      }
    }
    return this.cut(text, cap, value !== undefined);
  }

  /**
   * The JSON a text result holds, or `undefined` when it holds none.
   */
  protected parse(text: string): unknown {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
      return undefined;
    }
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }

  /**
   * Text cut at `cap`, with a note the model can act on. JSON that could not
   * be shrunk (an object of thousands of keys) is still answered as JSON:
   * its text, cut, is a string inside the wrapper, never broken JSON.
   */
  protected cut(text: string, cap: number, json = false): string {
    if (json) {
      const note = `Cut to ${cap} of ${text.length} characters: \`result\` is the start of the JSON, as text. Ask for less, with a filter, a limit or an offset, to read the rest.`;
      // The cut string's escapes grow it: shorten until the whole fits.
      let keep = Math.max(0, cap - note.length - 40);
      for (let round = 0; round < 20 && keep > 0; round++) {
        const wrapped = JSON.stringify({
          truncated: note,
          result: text.slice(0, keep),
        });
        if (wrapped.length <= cap) {
          return wrapped;
        }
        keep = Math.floor(keep * (cap / wrapped.length)) - 1;
      }
      if (note.length + 40 <= cap) {
        return JSON.stringify({ truncated: note, result: "" });
      }
    }
    const note = `\n...[truncated: ${cap} of ${text.length} characters shown. Ask for less, with a filter, a limit or an offset, to read the rest.]`;
    // A cap too small for the note keeps the text alone.
    if (note.length * 2 > cap) {
      return text.slice(0, cap);
    }
    return `${text.slice(0, cap - note.length)}${note}`;
  }

  /**
   * The value shrunk until it fits, wrapped with what was cut, or
   * `undefined` when it cannot be made to fit.
   */
  protected shrink(
    value: object,
    length: number,
    cap: number,
  ): string | undefined {
    const copy = structuredClone(value) as object;
    const budget = cap - this.reserve;
    if (budget <= 0) {
      return undefined;
    }
    const cuts = new Map<string, string>();
    let size = JSON.stringify(copy).length;
    for (let round = 0; size > budget && round < this.maxRounds; round++) {
      const largest = this.largest(copy);
      if (!largest) {
        break;
      }
      const excess = size - budget;
      if (Array.isArray(largest.value)) {
        const list = largest.value as unknown[];
        const total = largest.total ?? list.length;
        let removed = 0;
        while (list.length > 1 && removed < excess) {
          removed += JSON.stringify(list.pop()).length + 1;
        }
        if (removed === 0) {
          break;
        }
        cuts.set(
          largest.path,
          `${largest.path || "the result"}: the first ${list.length} of ${total} items kept`,
        );
        this.remember(copy, largest.path, total);
      } else {
        const text = largest.value as string;
        // `excess` counts serialized characters: a quote or a newline is
        // two. Convert it to characters of the string before cutting.
        const ratio = JSON.stringify(text).length / Math.max(1, text.length);
        const keep = Math.max(0, text.length - Math.ceil(excess / ratio) - 16);
        largest.set(`${text.slice(0, keep)}…[cut]`);
        cuts.set(
          largest.path,
          `${largest.path || "the result"}: cut to ${keep} of ${text.length} characters`,
        );
      }
      size = JSON.stringify(copy).length;
    }
    if (size > budget) {
      return undefined;
    }
    // The first cuts by name, the others counted: a note naming every cut
    // of a wide result would outgrow the room kept for it.
    const named = [...cuts.values()];
    const listed =
      named.length > 3
        ? `${named.slice(0, 3).join("; ")}; and ${named.length - 3} more cuts`
        : named.join("; ");
    const note = `Cut to fit ${cap} of ${length} characters: ${listed}. Ask for less, with a filter, a limit or an offset, to read the rest.`;
    const wrapped = JSON.stringify({ truncated: note, result: copy });
    return wrapped.length <= cap ? wrapped : undefined;
  }

  /**
   * Each list's length before its first cut, so a note keeps saying "of
   * 118" after the list was halved twice.
   */
  protected readonly totals = new WeakMap<object, Map<string, number>>();

  protected remember(root: object, path: string, total: number): void {
    const known = this.totals.get(root) ?? new Map<string, number>();
    if (!known.has(path)) {
      known.set(path, total);
    }
    this.totals.set(root, known);
  }

  /**
   * The largest list of more than one item, or the largest string, in the
   * value, by serialized length, with a way to replace a string in place.
   */
  protected largest(root: object):
    | {
        path: string;
        value: unknown[] | string;
        total?: number;
        set: (next: string) => void;
      }
    | undefined {
    let best:
      | {
          path: string;
          value: unknown[] | string;
          size: number;
          set: (next: string) => void;
        }
      | undefined;
    const known = this.totals.get(root);
    const visit = (
      node: unknown,
      path: string,
      set: (next: string) => void,
    ): void => {
      if (typeof node === "string") {
        // A short string is never worth cutting: it is an id, a name, a date.
        if (node.length > 200 && (!best || node.length > best.size)) {
          best = { path, value: node, size: node.length, set };
        }
        return;
      }
      if (Array.isArray(node)) {
        if (node.length > 1) {
          const size = JSON.stringify(node).length;
          if (!best || size > best.size) {
            best = { path, value: node, size, set };
          }
        }
        node.forEach((item, index) =>
          visit(item, `${path}[${index}]`, (next) => {
            node[index] = next;
          }),
        );
        return;
      }
      if (node && typeof node === "object") {
        const record = node as Record<string, unknown>;
        for (const key of Object.keys(record)) {
          visit(record[key], path ? `${path}.${key}` : key, (next) => {
            record[key] = next;
          });
        }
      }
    };
    visit(root, "", () => {});
    if (!best) {
      return undefined;
    }
    return {
      path: best.path,
      value: best.value,
      total: known?.get(best.path),
      set: best.set,
    };
  }
}
