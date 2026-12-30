import { describe, it } from "vitest";

import { StreamReveal } from "../StreamReveal.ts";

const SENTENCE = "The release is blocked by two quests that are still open. ";
const FRAME_MS = 16;

/**
 * A reveal whose clock and frames the test moves.
 */
class SteppedReveal extends StreamReveal {
  protected time = 0;
  protected due?: () => void;

  protected override now(): number {
    return this.time;
  }

  protected override nextFrame(callback: () => void): number {
    this.due = callback;
    return 1;
  }

  protected override cancelFrame(): void {
    this.due = undefined;
  }

  public advance(ms: number): void {
    for (let at = 0; at < ms; at += FRAME_MS) {
      this.time += FRAME_MS;
      const due = this.due;
      this.due = undefined;
      due?.();
    }
  }
}

/**
 * The pace of a streamed text (#Q6132), on a clock the test moves.
 */
describe("StreamReveal", () => {
  /**
   * Feeds one block every `everyMs` and returns the length shown on each
   * frame.
   */
  const play = (reveal: SteppedReveal, blocks: string[], everyMs: number) => {
    const lengths: number[] = [];
    let text = "";
    for (const block of blocks) {
      text += block;
      reveal.update(text, true);
      for (let at = 0; at < everyMs; at += FRAME_MS) {
        reveal.advance(FRAME_MS);
        lengths.push(reveal.shown().length);
      }
    }
    return { lengths, text };
  };

  it("keeps moving between blocks that land twice a second", ({ expect }) => {
    const reveal = new SteppedReveal();
    const { lengths } = play(
      reveal,
      Array.from({ length: 12 }, () => SENTENCE.repeat(2)),
      500,
    );

    // Past the first block: no jump, and never still for as long as a
    // reader would see it.
    const steady = lengths.slice(32);
    let still = 0;
    let longest = 0;
    let jump = 0;
    for (let i = 1; i < steady.length; i += 1) {
      const step = steady[i] - steady[i - 1];
      expect(step).toBeGreaterThanOrEqual(0);
      jump = Math.max(jump, step);
      still = step === 0 ? still + FRAME_MS : 0;
      longest = Math.max(longest, still);
    }
    expect(longest).toBeLessThan(120);
    expect(jump).toBeLessThan(20);
  });

  it("stays within about a block of the stream", ({ expect }) => {
    const reveal = new SteppedReveal();
    const { lengths, text } = play(
      reveal,
      Array.from({ length: 20 }, () => SENTENCE.repeat(2)),
      500,
    );

    expect(text.length - lengths.at(-1)!).toBeLessThan(SENTENCE.length * 2);
  });

  it("follows tokens closely when they arrive one by one", ({ expect }) => {
    const reveal = new SteppedReveal();
    const { lengths, text } = play(
      reveal,
      SENTENCE.repeat(6).match(/\S+\s/g)!,
      32,
    );

    expect(text.length - lengths.at(-1)!).toBeLessThan(40);
  });

  it("ends a finished text in a time that follows what is left, up to a limit", ({
    expect,
  }) => {
    const finish = (text: string) => {
      const reveal = new SteppedReveal();
      reveal.update(text, false);
      let ms = 0;
      while (reveal.shown() !== text && ms < 10_000) {
        reveal.advance(FRAME_MS);
        ms += FRAME_MS;
      }
      return ms;
    };

    const one = finish(SENTENCE);
    expect(one).toBeGreaterThan(150);
    expect(one).toBeLessThan(400);
    expect(finish(SENTENCE.repeat(3))).toBeGreaterThan(one * 2);
    expect(finish(SENTENCE.repeat(100))).toBeLessThanOrEqual(
      StreamReveal.FINISH_MAX_MS + FRAME_MS * 2,
    );
  });

  it("shows a code block and a table in one piece", ({ expect }) => {
    const code = "```ts\nconst first = 1;\nconst second = 2;\n```";
    const table = "| Step | Time |\n| --- | --- |\n| build | 10 s |";
    const text = `Before it.\n\n${code}\n\nBetween them.\n\n${table}\n\nAfter it.`;
    const reveal = new SteppedReveal();
    reveal.update(text, true);
    const seen = new Set<string>();
    while (reveal.shown() !== text) {
      reveal.advance(FRAME_MS);
      seen.add(reveal.shown());
    }

    for (const shown of seen) {
      if (shown.includes("```")) expect(shown).toContain(code);
      if (shown.includes("|")) expect(shown).toContain(table);
    }
    expect(seen.size).toBeGreaterThan(5);
  });

  it("draws a table still being written row by row, never its raw header", ({
    expect,
  }) => {
    const reveal = new SteppedReveal();
    const text = `Here:\n\n| Step | Time |\n| --- | --- |\n| build | 10 s |\n| deploy | ${"slow ".repeat(20)}`;
    reveal.update(text, true);
    const tables = new Set<string>();
    for (let i = 0; i < 30; i += 1) {
      reveal.advance(FRAME_MS);
      const shown = reveal.shown();
      if (shown !== text && shown.includes("|")) tables.add(shown);
    }

    expect(tables.size).toBeGreaterThan(0);
    for (const shown of tables) {
      expect(shown).toContain("| --- | --- |\n");
      expect(shown.endsWith("\n")).toBe(true);
    }
  });

  it("starts another piece of text from its first word", ({ expect }) => {
    const reveal = new SteppedReveal("Let me look.");
    reveal.update("Now the second piece of the answer.", true);

    expect(reveal.shown()).toBe("");
    reveal.advance(2000);
    expect(reveal.shown()).toBe("Now the second piece of the answer.");
  });

  it("goes on from where it is when only the end of the text changed", ({
    expect,
  }) => {
    const reveal = new SteppedReveal(`${SENTENCE}***`);
    reveal.update(`${SENTENCE}and then some more`, true);

    expect(reveal.shown().length).toBeGreaterThanOrEqual(SENTENCE.length - 1);
  });

  it("goes on after it was stopped and started again", ({ expect }) => {
    const reveal = new SteppedReveal();
    reveal.update(SENTENCE, true);
    reveal.stop();
    reveal.advance(2000);
    expect(reveal.shown()).toBe("");

    reveal.resume();
    reveal.advance(2000);
    expect(reveal.shown()).toBe(SENTENCE);
  });
});
