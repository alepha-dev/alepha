import { AlephaError } from "alepha";

import {
  type LogPatternAssertion,
  type LogPatternNode,
  LogPatternParser,
  type LogPatternTest,
} from "./LogPatternParser.ts";

/** One instruction of a compiled pattern, by index in the program. */
type LogPatternStep =
  | { op: "char"; test: number; next: number }
  | { op: "split"; next: number; other: number }
  | { op: "assert"; assertion: LogPatternAssertion; next: number }
  | { op: "match" };

/** What the pattern can tell of a character: its answer to every test. */
interface LogPatternSymbol {
  id: number;
  passes: boolean[];
  word: boolean;
}

/**
 * Where the automaton stands between two characters: the steps to resume
 * from, and what came before.
 */
interface LogPatternState {
  steps: number[];
  start: boolean;
  word: boolean;
  /** The states already worked out, by symbol. Absent once the cache is full. */
  next?: Map<number, LogPatternState | true>;
}

/**
 * Answers "does this log line match?" for a pattern any project member may
 * send, inside the process that also proxies the apps (#Q6385).
 *
 * An automaton, not a backtracking `RegExp`: it reads the line once and
 * follows every way the pattern can match at the same time, so a character
 * costs at most one pass over the program, whose size is bounded. The states
 * it goes through are kept, up to a limit, so an ordinary pattern costs one
 * lookup per character.
 *
 * The native `RegExp` only ever reads ONE character here (is it in this set,
 * whatever its case?), from a source `LogPatternParser` wrote.
 */
export class LogPattern {
  /** The largest program: `((a{1000}){1000}){1000}` is refused, not built. */
  public static readonly MAX_STEPS = 2000;
  /**
   * The nodes written while compiling, every copy of a repetition counted. A
   * node can write no step (`a{0}`), so {@link MAX_STEPS} alone would let
   * `(((a{0}){1000}){1000}){1000}` run through a billion copies.
   */
  protected static readonly MAX_EMITS = 10 * LogPattern.MAX_STEPS;
  /**
   * The steps kept over every cached state, then no state is added. Enough
   * for a repetition of the largest count, `.{0,900}x`: a state per
   * character, each a step longer than the last.
   */
  protected static readonly MAX_CACHED_STEPS = 1_000_000;
  protected static readonly MAX_CACHED_STATES = 2000;
  /** The characters outside ASCII whose symbol is remembered. */
  protected static readonly MAX_CACHED_CHARS = 4096;

  protected readonly program: LogPatternStep[] = [];
  protected readonly tests: Array<(char: string) => boolean> = [];
  protected readonly testIds = new Map<string, number>();
  protected readonly entry: number;
  protected emits = 0;

  protected readonly symbols = new Map<string, LogPatternSymbol>();
  protected readonly symbolOfChar = new Map<number, LogPatternSymbol>();
  protected readonly end: LogPatternSymbol;

  protected readonly states = new Map<string, LogPatternState>();
  protected cachedSteps = 0;
  protected readonly initial: LogPatternState;

  /** The round a step was last reached in, to visit it once per character. */
  protected readonly seen: Uint32Array;
  protected round = 0;

  protected constructor(tree: LogPatternNode) {
    this.entry = this.emit(tree, this.push({ op: "match" }));
    this.seen = new Uint32Array(this.program.length);
    this.end = { id: -1, passes: this.tests.map(() => false), word: false };
    this.initial = this.stateOf([], true, false);
  }

  /** Throws, naming what it refuses, on a pattern outside the syntax. */
  public static compile(pattern: string): LogPattern {
    return new LogPattern(new LogPatternParser(pattern).parse());
  }

  /** Whether the pattern matches anywhere in the text. */
  public test(text: string): boolean {
    let state = this.initial;
    for (let i = 0; i < text.length; i++) {
      const code = text.codePointAt(i)!;
      if (code > 0xffff) i++;
      const next = this.advance(state, this.symbolFor(code));
      if (next === true) return true;
      state = next;
    }
    return this.advance(state, this.end) === true;
  }

  // -- Compile ---------------------------------------------------------------

  /** Writes `node` so that it continues at `next`, and returns its entry. */
  protected emit(node: LogPatternNode, next: number): number {
    if (++this.emits > LogPattern.MAX_EMITS) throw this.tooLarge();
    switch (node.type) {
      case "empty":
        // A step all the same: every copy a repetition makes is counted, so
        // `(((){1000}){1000}){1000}` is refused too.
        return this.push({ op: "split", next, other: next });
      case "char":
        return this.push({ op: "char", test: this.testId(node.test), next });
      case "assert":
        return this.push({ op: "assert", assertion: node.assertion, next });
      case "sequence":
        return node.items.reduceRight((to, item) => this.emit(item, to), next);
      case "choice":
        return node.items
          .map((item) => this.emit(item, next))
          .reduceRight((other, entry) =>
            this.push({ op: "split", next: entry, other }),
          );
      case "repeat":
        return this.emitRepeat(node, next);
    }
  }

  protected emitRepeat(
    node: Extract<LogPatternNode, { type: "repeat" }>,
    next: number,
  ): number {
    let entry = next;
    if (node.max === undefined) {
      const loop = { op: "split" as const, next, other: next };
      entry = this.push(loop);
      loop.other = this.emit(node.item, entry);
    } else {
      // `a{0,2}` is `(a(a)?)?`: leaving at any copy goes straight to `next`.
      for (let i = node.min; i < node.max; i++) {
        entry = this.push({
          op: "split",
          next,
          other: this.emit(node.item, entry),
        });
      }
    }
    for (let i = 0; i < node.min; i++) entry = this.emit(node.item, entry);
    return entry;
  }

  protected push(step: LogPatternStep): number {
    if (this.program.length >= LogPattern.MAX_STEPS) {
      throw this.tooLarge();
    }
    return this.program.push(step) - 1;
  }

  protected tooLarge(): AlephaError {
    return new AlephaError(
      `the pattern is too large once its repetitions are written out (${LogPattern.MAX_STEPS} steps at most)`,
    );
  }

  /** The id of a character test, one per distinct test of the pattern. */
  protected testId(test: LogPatternTest): number {
    const key = JSON.stringify(test);
    let id = this.testIds.get(key);
    if (id === undefined) {
      const sets = test.sets.map((set) => ({
        regexp: new RegExp(`^[${set.source}]$`, test.fold ? "iu" : "u"),
        negate: set.negate,
      }));
      id =
        this.tests.push(
          (char) =>
            sets.some((set) => set.regexp.test(char) !== set.negate) !==
            test.negate,
        ) - 1;
      this.testIds.set(key, id);
    }
    return id;
  }

  // -- Match -----------------------------------------------------------------

  protected symbolFor(code: number): LogPatternSymbol {
    const known = this.symbolOfChar.get(code);
    if (known) return known;
    const char = String.fromCodePoint(code);
    const passes = this.tests.map((test) => test(char));
    const word = /^[0-9A-Za-z_]$/.test(char);
    const key = `${word ? 1 : 0}${passes.map(Number).join("")}`;
    let symbol = this.symbols.get(key);
    if (!symbol) {
      symbol = { id: this.symbols.size, passes, word };
      this.symbols.set(key, symbol);
    }
    if (code < 0x80 || this.symbolOfChar.size < LogPattern.MAX_CACHED_CHARS) {
      this.symbolOfChar.set(code, symbol);
    }
    return symbol;
  }

  /** The state after `symbol`, or `true` once the pattern has matched. */
  protected advance(
    state: LogPatternState,
    symbol: LogPatternSymbol,
  ): LogPatternState | true {
    const known = state.next?.get(symbol.id);
    if (known) return known;
    const steps = this.step(state, symbol);
    const next = steps === true || this.stateOf(steps, false, symbol.word);
    state.next?.set(symbol.id, next);
    return next;
  }

  /**
   * Follows every step that reads nothing, then reads `symbol`: the steps to
   * resume from, or `true` when the pattern matched before it.
   */
  protected step(
    state: LogPatternState,
    symbol: LogPatternSymbol,
  ): number[] | true {
    // A match may start at any character.
    const pending = [...state.steps, this.entry];
    const reached: number[] = [];
    const inside = ++this.round;
    while (pending.length > 0) {
      const at = pending.pop()!;
      if (this.seen[at] === inside) continue;
      this.seen[at] = inside;
      const step = this.program[at]!;
      if (step.op === "match") return true;
      if (step.op === "split") pending.push(step.other, step.next);
      else if (step.op === "char") {
        if (symbol.passes[step.test]) reached.push(step.next);
      } else if (this.holds(step.assertion, state, symbol)) {
        pending.push(step.next);
      }
    }
    return reached;
  }

  protected holds(
    assertion: LogPatternAssertion,
    before: LogPatternState,
    after: LogPatternSymbol,
  ): boolean {
    if (assertion === "start") return before.start;
    if (assertion === "end") return after === this.end;
    return (before.word !== after.word) === (assertion === "word");
  }

  /** The state for these steps: the cached one, or a throwaway once full. */
  protected stateOf(
    steps: number[],
    start: boolean,
    word: boolean,
  ): LogPatternState {
    if (
      this.states.size >= LogPattern.MAX_CACHED_STATES ||
      this.cachedSteps + steps.length > LogPattern.MAX_CACHED_STEPS
    ) {
      return { steps, start, word };
    }
    const sorted = [...new Set(steps)].sort((a, b) => a - b);
    const key = `${start ? "^" : ""}${word ? "w" : ""}${sorted.join()}`;
    let state = this.states.get(key);
    if (!state) {
      state = { steps: sorted, start, word, next: new Map() };
      this.states.set(key, state);
      this.cachedSteps += sorted.length;
    }
    return state;
  }
}
