import { describe, expect, it } from "bun:test";

import { RE2JS } from "re2js";

import { LogPattern } from "../src/apps/LogPattern.ts";

/** A generator of its own: a failure names a seed that finds it again. */
const randomOf = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(items: readonly T[]): T =>
      items[Math.floor(next() * items.length)]!,
  };
};

const compiled = <T>(compile: () => T): T | undefined => {
  try {
    return compile();
  } catch {
    return undefined;
  }
};

const refusal = (pattern: string): string => {
  try {
    LogPattern.compile(pattern);
  } catch (error) {
    return (error as Error).message;
  }
  return "accepted";
};

describe("LogPattern", () => {
  it("answers as re2js on the patterns people write (#Q6385)", () => {
    const lines = [
      "",
      'level=error msg="connect ECONNREFUSED 10.0.0.12:5432"',
      '{"level":"WARN","status":503,"path":"/api/users/42","ms":1200}',
      "2026-12-27T00:41:01Z GET /health 200 3ms",
      "Error: café déjà vu 😀",
      "  at Object.<anonymous> (/app/index.js:12:5)",
      "two\nlines",
      "tab\tseparated",
      "ΣΊΣΥΦΟΣ",
    ];
    const patterns = [
      "",
      "ECONN(REFUSED|RESET)",
      "(?i)error|warn",
      "(?i:WARN)|ECONN",
      '"status":5\\d\\d',
      '{"level"',
      "status.{2}[45][0-9]{2}\\b",
      "^\\d{4}-\\d{2}",
      "ms$",
      "^$",
      "\\bGET\\b.*\\b(200|304)\\b",
      "\\B/",
      "[^[:ascii:]]",
      "\\p{Greek}+",
      "\\P{L}\\pL",
      "(?i)σίσυφος",
      "\\x{1F600}",
      "\\(.*:\\d+:\\d+\\)",
      "o.l",
      "o[^x]l",
      "\\t",
      "(a|b)*?z??",
      "[]x]",
      "[a-]",
      "users/{2}",
      "users/{,2}",
    ];
    for (const pattern of patterns) {
      const mine = LogPattern.compile(pattern);
      const reference = RE2JS.compile(pattern);
      for (const line of lines) {
        expect({ pattern, line, match: mine.test(line) }).toEqual({
          pattern,
          line,
          match: reference.test(line),
        });
      }
    }
  });

  it("answers as re2js on generated patterns and lines, and accepts none it refuses", () => {
    const tokens = [
      ...Array.from("abkKsé1_ -.^$||(())*+?{}[]:σ😀\n"),
      ..."(?:|(?i)|(?i:|(?-i:|*?|+?|{2}|{0,2}|{1,}|{,2}|{0}|{01}".split("|"),
      ..."[a-c] [^a-k] [^ []a] [[:alpha:] [[:^digit:]] [[:upper:]]".split(" "),
      ..."\\d \\D \\w \\W \\s \\S \\b \\B \\. \\\\ \\- \\] \\n".split(" "),
      ..."\\p{L} \\P{Lu} \\p{Greek} \\pN \\p{^L} \\x41 \\x{1F600}".split(" "),
    ];
    const characters = [
      ...Array.from("abckKKsSſéÉ19_ -.\n\t\v😀σςΣAz[]{}:\\ıİ,"),
      "\ud800",
    ];
    const random = randomOf(6385);
    let compared = 0;
    for (let round = 0; round < 30_000; round++) {
      const pattern = Array.from({ length: 1 + random.int(7) }, () =>
        random.pick(tokens),
      ).join("");
      const mine = compiled(() => LogPattern.compile(pattern));
      const reference = compiled(() => RE2JS.compile(pattern));
      if (!mine || !reference) {
        // Stricter in one place: `a(?i)*` repeats the `a` in RE2.
        if (mine || (reference && !/\(\?-?i\)[*+?{]/.test(pattern))) {
          throw new Error(
            `${JSON.stringify(pattern)}: ${mine ? "accepted" : refusal(pattern)}, re2js ${reference ? "accepts" : "refuses"} it`,
          );
        }
        continue;
      }
      compared++;
      for (let i = 0; i < 5; i++) {
        const line = Array.from({ length: random.int(8) }, () =>
          random.pick(characters),
        ).join("");
        if (mine.test(line) !== reference.test(line)) {
          throw new Error(
            `${JSON.stringify(pattern)} on ${JSON.stringify(line)}: ${mine.test(line)}, re2js says ${reference.test(line)}`,
          );
        }
      }
    }
    expect(compared).toBeGreaterThan(5000);
  });

  it("answers the same once its cache of states is full", () => {
    const random = randomOf(1);
    // Each character opens a state of its own: 2^14 of them.
    const pattern = "(a|b)*a(a|b){14}c";
    const mine = LogPattern.compile(pattern);
    const reference = RE2JS.compile(pattern);
    for (let i = 0; i < 40; i++) {
      const line = `${Array.from({ length: 500 }, () => random.pick(["a", "b"])).join("")}c`;
      expect(mine.test(line)).toBe(reference.test(line));
    }
  });

  it("answers at once the patterns that hang a RegExp", () => {
    const random = randomOf(2);
    const letters = Array.from({ length: 10_000 }, () =>
      random.pick(["a", "b"]),
    ).join("");
    const cases: Array<[string, string]> = [
      ["^(a+)+$", `${"a".repeat(10_000)}!`],
      ["(a*)*b", "a".repeat(10_000)],
      ["(a|aa)+$", `${"a".repeat(10_000)}!`],
      ["(.*)(.*)(.*)(.*)(.*)x", letters],
      ["((a?){40}){12}c", "a".repeat(10_000)],
      // The worst it can be asked: a new state at each character.
      ["(a|b)*a(a|b){600}$", `${letters}!`],
    ];
    for (const [pattern, line] of cases) {
      const started = performance.now();
      expect(LogPattern.compile(pattern).test(line)).toBe(false);
      // Milliseconds on an idle machine: the room is for a loaded one, and a
      // backtracking engine would need longer than the universe has.
      expect(performance.now() - started).toBeLessThan(5000);
    }
  });

  it("refuses a repetition too large to write out, without writing it out", () => {
    for (const pattern of [
      "((a{1000}){1000}){1000}",
      "((((){1000}){1000}){1000}){1000}",
      "(a{1000}){3}",
      "(\\b{1000}){1000}",
      // Nothing to write, a million million times.
      "((((a{0}){1000}){1000}){1000}){1000}",
      "((((a{0}){0,1000}){0,1000}){0,1000}){0,1000}",
      "(((a{0}b{0}|c{0}){1000}){1000}){1000}",
    ]) {
      expect(refusal(pattern)).toContain("too large");
    }
    expect(refusal("a{1001}")).toContain("{1001} is too large");
    expect(refusal("a{99999999999999999999}")).toContain("is too large");
    expect(LogPattern.compile("^a{1000}$").test("a".repeat(1000))).toBe(true);
    expect(LogPattern.compile("^a{1000}$").test("a".repeat(999))).toBe(false);
    expect(refusal("(".repeat(100_000))).toContain("nest too deep");
  });

  it("refuses what it does not support by name", () => {
    const refusals: Record<string, string> = {
      "(a)\\1": "backreference \\1",
      "a(?=b)": "lookahead (?=",
      "a(?!b)": "lookahead (?!",
      "(?<=a)b": "lookbehind (?<=",
      "(?<!a)b": "lookbehind (?<!",
      "(?P<name>a)": "named group",
      "(?<name>a)": "named group",
      "(?m)^a": "the flag m",
      "(?is)a": "the flag s",
      "(?>a)": "(?>",
      "a**": "**",
      "a{2}{3}": "{2}{3}",
      "*a": "nothing to repeat before *",
      "a|+": "nothing to repeat before +",
      "\\z": "\\z",
      "\\Qa.b\\E": "\\Q",
      "\\0": "\\0",
      "[\\b]": "\\b",
      "\\p{Nope}": "\\p{Nope}",
      "\\p{L": "missing }",
      "[[:nope:]]": "[:nope:]",
      "[z-a]": "z-a is reversed",
      "a{2,1}": "{2,1} is reversed",
      "\\x{110000}": "\\x",
      "(a": "missing )",
      "a)": "unexpected )",
      "[a": "missing ]",
      "a\\": "ends the pattern",
    };
    for (const [pattern, message] of Object.entries(refusals)) {
      expect({ pattern, message: refusal(pattern) }).toEqual({
        pattern,
        message: expect.stringContaining(message),
      });
    }
  });
});
