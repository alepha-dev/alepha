/**
 * What a JSON object still being written says so far.
 */
export interface LiveJsonRead {
  value: Record<string, unknown>;
  /**
   * The top-level key being written, absent between two keys and once the
   * object is closed.
   */
  key?: string;
}

/**
 * Reads the start of a JSON object, as a tool call's input arrives while the
 * agent writes it (#Q6590): a string cut before its end is kept as far as it
 * goes, a number, a literal or a key cut before its end is left out. Text
 * that is not the start of a JSON object reads as an empty one.
 */
export class LiveJson {
  protected static readonly SPACE = /\s/;
  /**
   * What ends a number or a literal.
   */
  protected static readonly BARE_END = /[\s,\]}]/;

  protected at = 0;
  /**
   * The text ended before the value being read did.
   */
  protected cut = false;
  protected readonly text: string;

  protected constructor(text: string) {
    this.text = text;
  }

  public static read(text: string): LiveJsonRead {
    const reader = new LiveJson(text);
    if (reader.next() !== "{") return { value: {} };
    let key: string | undefined;
    const value = reader.object((it) => {
      key = it;
    });
    return { value, ...(key !== undefined ? { key } : {}) };
  }

  /**
   * The next character that is not a space, not taken.
   */
  protected next(): string | undefined {
    while (LiveJson.SPACE.test(this.text[this.at] ?? "")) this.at += 1;
    const char = this.text[this.at];
    if (char === undefined) this.cut = true;
    return char;
  }

  protected object(
    writing?: (key: string | undefined) => void,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    this.at += 1;
    while (!this.cut) {
      const char = this.next();
      if (char === ",") {
        this.at += 1;
        continue;
      }
      if (char !== '"') {
        this.end();
        break;
      }
      const key = this.string();
      if (this.cut) break;
      writing?.(key);
      if (this.next() !== ":") {
        this.cut = true;
        break;
      }
      this.at += 1;
      const value = this.value();
      if (value !== undefined) out[key] = value;
      if (!this.cut) writing?.(undefined);
    }
    return out;
  }

  protected array(): unknown[] {
    const out: unknown[] = [];
    this.at += 1;
    while (!this.cut) {
      const char = this.next();
      if (char === ",") {
        this.at += 1;
        continue;
      }
      if (char === undefined || char === "]") {
        this.end();
        break;
      }
      const value = this.value();
      if (value !== undefined) out.push(value);
    }
    return out;
  }

  protected value(): unknown {
    const char = this.next();
    if (char === undefined) return undefined;
    if (char === '"') return this.string();
    if (char === "{") return this.object();
    if (char === "[") return this.array();
    const from = this.at;
    while (
      this.at < this.text.length &&
      !LiveJson.BARE_END.test(this.text[this.at]!)
    ) {
      this.at += 1;
    }
    // `1` may be the start of `12`: only what follows it says it is whole.
    if (this.at >= this.text.length || this.at === from) {
      this.cut = true;
      return undefined;
    }
    return LiveJson.parse(this.text.slice(from, this.at));
  }

  protected string(): string {
    const from = this.at + 1;
    // Where the last whole character of the string ends.
    let whole = from;
    this.at = from;
    while (this.at < this.text.length) {
      const char = this.text[this.at];
      if (char === '"') {
        const read = LiveJson.parse(this.text.slice(from - 1, this.at + 1));
        this.at += 1;
        return typeof read === "string" ? read : "";
      }
      this.at += char !== "\\" ? 1 : this.text[this.at + 1] === "u" ? 6 : 2;
      if (this.at <= this.text.length) whole = this.at;
    }
    this.at = this.text.length;
    this.cut = true;
    const read = LiveJson.parse(`"${this.text.slice(from, whole)}"`);
    // Half of a character written as two.
    return typeof read === "string" ? read.replace(/[\uD800-\uDBFF]$/, "") : "";
  }

  /**
   * Takes what closes an object or an array, and stops on anything else.
   */
  protected end(): void {
    const char = this.text[this.at];
    if (char === "}" || char === "]") this.at += 1;
    else this.cut = true;
  }

  protected static parse(text: string): unknown {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }
}
