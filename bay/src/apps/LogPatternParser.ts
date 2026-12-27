import { AlephaError } from "alepha";

/**
 * One part of a character test, always written as a positive set and negated
 * apart: under `(?i)` a negated set is the complement of the folded set, not
 * the fold of the complement.
 */
export interface LogPatternSet {
  /** The inside of a `[...]` for a `u` RegExp that reads ONE character. */
  source: string;
  negate: boolean;
}

/** What one character must be: in any of `sets`, or in none when negated. */
export interface LogPatternTest {
  sets: LogPatternSet[];
  negate: boolean;
  fold: boolean;
}

export type LogPatternAssertion = "start" | "end" | "word" | "notWord";

export type LogPatternNode =
  | { type: "empty" }
  | { type: "char"; test: LogPatternTest }
  | { type: "assert"; assertion: LogPatternAssertion }
  | { type: "sequence"; items: LogPatternNode[] }
  | { type: "choice"; items: LogPatternNode[] }
  | { type: "repeat"; item: LogPatternNode; min: number; max?: number };

/**
 * Reads the pattern of a `logs` command into a tree, for `LogPattern` to
 * compile. The syntax is a subset of RE2's, read the way RE2 reads it: what
 * is outside of it is refused with a message naming it, never taken for
 * something else.
 *
 * Lazy and greedy quantifiers read the same here, and so do capturing and
 * plain groups: the only question asked is whether a line matches.
 */
export class LogPatternParser {
  /** The largest number a `{n,m}` may carry, RE2's own limit. */
  public static readonly MAX_REPEAT = 1000;
  /** How deep groups may nest: the parser and the compiler recurse. */
  public static readonly MAX_DEPTH = 200;

  /** `\d`, `\w` and `\s` are ASCII, as in RE2. */
  protected static readonly PERL_SETS: Record<string, string> = {
    d: "0-9",
    w: "0-9A-Za-z_",
    s: "\\t\\n\\f\\r ",
  };

  protected static readonly POSIX_SETS: Record<string, string> = {
    alnum: "0-9A-Za-z",
    alpha: "A-Za-z",
    ascii: "\\x00-\\x7f",
    blank: "\\t ",
    cntrl: "\\x00-\\x1f\\x7f",
    digit: "0-9",
    graph: "!-~",
    lower: "a-z",
    print: " -~",
    punct: "!-\\/:-@\\[-`\\{-~",
    space: "\\t\\n\\v\\f\\r ",
    upper: "A-Z",
    word: "0-9A-Za-z_",
    xdigit: "0-9A-Fa-f",
  };

  protected static readonly ESCAPES: Record<string, number> = {
    a: 0x07,
    f: 0x0c,
    n: 0x0a,
    r: 0x0d,
    t: 0x09,
    v: 0x0b,
  };

  protected at = 0;
  protected depth = 0;
  protected fold = false;
  /** The pattern by code point: a character outside the BMP is one item. */
  protected readonly chars: string[];

  public constructor(pattern: string) {
    this.chars = Array.from(pattern);
  }

  public parse(): LogPatternNode {
    const node = this.parseChoice();
    // Only a `)` stops the outermost choice before the end.
    if (this.at < this.chars.length) throw new AlephaError("unexpected )");
    return node;
  }

  protected parseChoice(): LogPatternNode {
    const items = [this.parseSequence()];
    while (this.chars[this.at] === "|") {
      this.at++;
      items.push(this.parseSequence());
    }
    return items.length === 1 ? items[0]! : { type: "choice", items };
  }

  protected parseSequence(): LogPatternNode {
    const items: LogPatternNode[] = [];
    while (this.at < this.chars.length) {
      const char = this.chars[this.at]!;
      if (char === "|" || char === ")") break;
      const atom = this.parseAtom();
      if (atom) items.push(this.parseRepeat(atom));
    }
    if (items.length === 0) return { type: "empty" };
    return items.length === 1 ? items[0]! : { type: "sequence", items };
  }

  /** One atom, or nothing for a `(?i)`, which only sets the flag. */
  protected parseAtom(): LogPatternNode | undefined {
    const char = this.chars[this.at]!;
    const quantifier = this.readQuantifier();
    if (quantifier) {
      throw new AlephaError(`nothing to repeat before ${quantifier.text}`);
    }
    switch (char) {
      case "(":
        return this.parseGroup();
      case "[":
        return this.parseClass();
      case "\\":
        return this.parseEscape();
      case ".":
        this.at++;
        return this.charNode([{ source: "\\n", negate: true }]);
      case "^":
        this.at++;
        return { type: "assert", assertion: "start" };
      case "$":
        this.at++;
        return { type: "assert", assertion: "end" };
      default:
        this.at++;
        return this.literal(char.codePointAt(0)!);
    }
  }

  protected parseRepeat(item: LogPatternNode): LogPatternNode {
    const quantifier = this.readQuantifier();
    if (!quantifier) return item;
    const { min, max } = quantifier;
    if (Math.max(min, max ?? 0) > LogPatternParser.MAX_REPEAT) {
      throw new AlephaError(
        `the repetition ${quantifier.text} is too large (${LogPatternParser.MAX_REPEAT} at most)`,
      );
    }
    if (max !== undefined && max < min) {
      throw new AlephaError(`the repetition ${quantifier.text} is reversed`);
    }
    if (this.chars[this.at] === "?") this.at++;
    const second = this.readQuantifier();
    if (second) {
      throw new AlephaError(
        `a repetition of a repetition is not supported: ${quantifier.text}${second.text}`,
      );
    }
    return { type: "repeat", item, min, max };
  }

  /**
   * The quantifier at the cursor, consumed. A `{` that opens no `{n}`,
   * `{n,}` or `{n,m}` is a plain character, as in RE2: logs are full of JSON.
   */
  protected readQuantifier():
    | { text: string; min: number; max?: number }
    | undefined {
    const char = this.chars[this.at];
    if (char === "*" || char === "+" || char === "?") {
      this.at++;
      return {
        text: char,
        min: char === "+" ? 1 : 0,
        max: char === "?" ? 1 : undefined,
      };
    }
    if (char !== "{") return undefined;
    let end = this.at + 1;
    while (/^[0-9,]$/.test(this.chars[end] ?? "")) end++;
    if (this.chars[end] !== "}") return undefined;
    const text = this.chars.slice(this.at, end + 1).join("");
    const parts = /^\{(0|[1-9]\d*)(,(0|[1-9]\d*)?)?\}$/.exec(text);
    if (!parts) return undefined;
    this.at = end + 1;
    const min = Number(parts[1]);
    return {
      text,
      min,
      max: !parts[2] ? min : parts[3] ? Number(parts[3]) : undefined,
    };
  }

  protected parseGroup(): LogPatternNode | undefined {
    this.at++;
    const outer = this.fold;
    if (this.chars[this.at] === "?") {
      const head = this.chars.slice(this.at + 1, this.at + 5).join("");
      const flags = /^(-?)(i?)([:)])/.exec(head);
      if (!flags || (flags[1] && !flags[2])) {
        throw new AlephaError(this.refusedGroup(head));
      }
      this.at += 1 + flags[0].length;
      if (flags[2]) this.fold = !flags[1];
      if (flags[3] === ")") {
        if (!flags[2]) throw new AlephaError("(?) is not supported");
        // Holds to the end of the group it is written in.
        return undefined;
      }
    }
    if (++this.depth > LogPatternParser.MAX_DEPTH) {
      throw new AlephaError(
        `groups nest too deep (${LogPatternParser.MAX_DEPTH} at most)`,
      );
    }
    const node = this.parseChoice();
    if (this.chars[this.at] !== ")") throw new AlephaError("missing )");
    this.at++;
    this.depth--;
    this.fold = outer;
    return node;
  }

  /** Why a `(?` group is refused, by what follows the `(?`. */
  protected refusedGroup(head: string): string {
    if (/^<?[=!]/.test(head)) {
      const lookaround = /^<?[=!]/.exec(head)![0];
      return `${lookaround.startsWith("<") ? "lookbehind" : "lookahead"} (?${lookaround} is not supported`;
    }
    if (/^P?</.test(head)) {
      return "a named group is not supported: write (...)";
    }
    const flag = /^-?i*-?([a-zA-Z])/.exec(head)?.[1];
    if (flag && flag !== "i") {
      return `the flag ${flag} is not supported: only (?i) is`;
    }
    return `(?${head.slice(0, 1)} is not supported`;
  }

  /** An escape outside a class. */
  protected parseEscape(): LogPatternNode {
    const set = this.readSetEscape();
    if (set) return this.charNode([set]);
    const next = this.chars[this.at + 1];
    if (next === "b" || next === "B") {
      this.at += 2;
      return { type: "assert", assertion: next === "b" ? "word" : "notWord" };
    }
    return this.literal(this.readCharEscape());
  }

  protected parseClass(): LogPatternNode {
    this.at++;
    const negate = this.chars[this.at] === "^";
    if (negate) this.at++;
    const sets: LogPatternSet[] = [];
    let ranges = "";
    let first = true;
    while (first || this.chars[this.at] !== "]") {
      if (this.at >= this.chars.length) throw new AlephaError("missing ]");
      first = false;
      const set = this.readPosixSet() ?? this.readSetEscape();
      if (set) {
        sets.push(set);
        continue;
      }
      const start = this.at;
      const low = this.readClassChar();
      let high = low;
      if (
        this.chars[this.at] === "-" &&
        this.at + 1 < this.chars.length &&
        this.chars[this.at + 1] !== "]"
      ) {
        this.at++;
        high = this.readClassChar();
      }
      if (high < low) {
        throw new AlephaError(
          `the range ${this.chars.slice(start, this.at).join("")} is reversed`,
        );
      }
      ranges += `${this.codeSource(low)}-${this.codeSource(high)}`;
    }
    this.at++;
    if (ranges) sets.push({ source: ranges, negate: false });
    return this.charNode(sets, negate);
  }

  protected readClassChar(): number {
    const char = this.chars[this.at];
    if (char === undefined) throw new AlephaError("missing ]");
    if (char === "\\") return this.readCharEscape();
    this.at++;
    return char.codePointAt(0)!;
  }

  /** `[:alpha:]` or `[:^alpha:]`, inside a class. */
  protected readPosixSet(): LogPatternSet | undefined {
    if (this.chars[this.at] !== "[" || this.chars[this.at + 1] !== ":") {
      return undefined;
    }
    let end = this.at + 2;
    while (end < this.chars.length) {
      if (this.chars[end] === ":" && this.chars[end + 1] === "]") break;
      end++;
    }
    // No `:]`: these are the characters `[` and `:`, as in RE2.
    if (end >= this.chars.length) return undefined;
    const text = this.chars.slice(this.at + 2, end).join("");
    const negate = text.startsWith("^");
    const name = negate ? text.slice(1) : text;
    const source = Object.hasOwn(LogPatternParser.POSIX_SETS, name)
      ? LogPatternParser.POSIX_SETS[name]
      : undefined;
    if (source === undefined) {
      throw new AlephaError(`the class [:${text}:] is not supported`);
    }
    this.at = end + 2;
    return { source, negate };
  }

  /** `\d`, `\w`, `\s`, `\p{...}` and their opposites. */
  protected readSetEscape(): LogPatternSet | undefined {
    if (this.chars[this.at] !== "\\") return undefined;
    const letter = this.chars[this.at + 1];
    if (letter === undefined || !/^[dwspDWSP]$/.test(letter)) return undefined;
    const lower = letter.toLowerCase();
    const negate = letter !== lower;
    this.at += 2;
    if (lower !== "p") {
      return { source: LogPatternParser.PERL_SETS[lower]!, negate };
    }
    return this.readProperty(letter, negate);
  }

  /** The name after `\p`: a general category (`L`, `Lu`) or a script. */
  protected readProperty(letter: string, negate: boolean): LogPatternSet {
    let name = this.chars[this.at++] ?? "";
    if (name === "{") {
      const end = this.chars.indexOf("}", this.at);
      if (end < 0) throw new AlephaError(`missing } after \\${letter}{`);
      name = this.chars.slice(this.at, end).join("");
      this.at = end + 1;
    }
    const bare = name.startsWith("^") ? name.slice(1) : name;
    const source = /^[A-Z][a-z]?$/.test(bare)
      ? `\\p{General_Category=${bare}}`
      : /^[A-Z][A-Za-z_]+$/.test(bare)
        ? `\\p{Script=${bare}}`
        : undefined;
    if (!source || !this.isKnown(source)) {
      throw new AlephaError(`\\${letter}{${name}} is not supported`);
    }
    return { source, negate: negate !== (bare !== name) };
  }

  protected isKnown(source: string): boolean {
    try {
      return Boolean(new RegExp(`[${source}]`, "u"));
    } catch {
      return false;
    }
  }

  /** An escape that stands for one character, as its code point. */
  protected readCharEscape(): number {
    const char = this.chars[this.at + 1];
    if (char === undefined) throw new AlephaError("a \\ ends the pattern");
    if (char === "x") return this.readHexEscape();
    if (/^[1-9]$/.test(char)) {
      throw new AlephaError(`the backreference \\${char} is not supported`);
    }
    this.at += 2;
    if (Object.hasOwn(LogPatternParser.ESCAPES, char)) {
      return LogPatternParser.ESCAPES[char]!;
    }
    // Punctuation stands for itself. A letter, or anything outside ASCII,
    // may mean something in another engine.
    if (/^[\0-\x7f]$/.test(char) && !/^[0-9A-Za-z]$/.test(char)) {
      return char.codePointAt(0)!;
    }
    throw new AlephaError(`the escape \\${char} is not supported`);
  }

  /** `\x7F` or `\x{1F600}`. */
  protected readHexEscape(): number {
    const rest = this.chars.slice(this.at + 2, this.at + 12).join("");
    const match = /^(?:([0-9A-Fa-f]{2})|\{([0-9A-Fa-f]{1,8})\})/.exec(rest);
    const code = match ? Number.parseInt(match[1] ?? match[2]!, 16) : -1;
    if (!match || code > 0x10ffff) {
      throw new AlephaError("\\x takes two hexadecimal digits, or {...}");
    }
    this.at += 2 + match[0].length;
    return code;
  }

  protected literal(code: number): LogPatternNode {
    return this.charNode([{ source: this.codeSource(code), negate: false }]);
  }

  protected codeSource(code: number): string {
    return `\\u{${code.toString(16)}}`;
  }

  protected charNode(sets: LogPatternSet[], negate = false): LogPatternNode {
    return { type: "char", test: { sets, negate, fold: this.fold } };
  }
}
