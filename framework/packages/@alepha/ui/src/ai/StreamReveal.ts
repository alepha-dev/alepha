import { closeStreamedMarkdown } from "./closeStreamedMarkdown.ts";

/**
 * Turns text that arrives in blocks into text that flows: what is hidden is
 * shown word by word, at the pace that has it last until the next block.
 *
 * The pace comes from the stream itself. A block is spread over a little
 * more than the gap measured between the last ones, so the next one lands
 * before the text runs out and the reader never sees a burst, a stop, a
 * burst. It holds for tokens arriving every 30 ms as for blocks arriving
 * twice a second.
 *
 * It keeps its own clock and tells its listeners, so only what draws the
 * text renders on each step, not the thread around it.
 */
export class StreamReveal {
  /**
   * How much longer than the gap between two blocks a block takes to show.
   */
  public static readonly SPREAD = 1.3;
  /**
   * The gap assumed before two blocks were seen, in milliseconds.
   */
  public static readonly FIRST_GAP_MS = 500;
  public static readonly MIN_GAP_MS = 50;
  public static readonly MAX_GAP_MS = 1000;
  /**
   * A longer silence is the writer pausing (a tool runs), not its pace.
   */
  public static readonly PAUSE_MS = 2000;
  /**
   * The longest the end of a finished text takes to show.
   */
  public static readonly FINISH_MS = 350;
  /**
   * How far back a cut looks for the start of its word: a longer one (a URL)
   * is cut where it is.
   */
  public static readonly WORD_MAX = 24;

  protected readonly listeners = new Set<() => void>();
  protected text: string;
  protected drawn: string;
  protected position: number;
  protected streaming = false;
  protected gap = StreamReveal.FIRST_GAP_MS;
  protected speed = 0;
  protected arrivedAt?: number;
  protected steppedAt = 0;
  protected frame?: number;

  /**
   * The text it starts with was there before the reader looked: shown whole.
   */
  constructor(text = "") {
    this.text = text;
    this.drawn = text;
    this.position = text.length;
  }

  /**
   * The text to draw now.
   */
  public readonly shown = (): string => this.drawn;

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /**
   * Show a text whole, with no animation: another conversation's, say.
   */
  public show(text: string): void {
    this.stop();
    this.text = text;
    this.position = text.length;
    this.streaming = false;
    this.arrivedAt = undefined;
    this.gap = StreamReveal.FIRST_GAP_MS;
    this.draw();
  }

  /**
   * The text as it is now, and whether more is expected. A streaming text
   * keeps what it shares with the one before it, so another piece of text
   * starts from its first word. A finished text goes on only when it
   * continues what was streaming: an edit shows at once.
   */
  public update(text: string, streaming: boolean): void {
    if (text === this.text && streaming === this.streaming) return;
    if (!StreamReveal.animates()) {
      this.show(text);
      return;
    }
    if (!text.startsWith(this.text)) {
      if (!streaming) {
        this.show(text);
        return;
      }
      this.position = Math.min(
        this.position,
        StreamReveal.sharedLength(this.text, text),
      );
    } else if (!streaming && !this.streaming && this.frame === undefined) {
      // Nothing was streaming: a finished text that grew is an edit too.
      this.show(text);
      return;
    }

    const now = this.now();
    if (text !== this.text) {
      const gap = this.arrivedAt === undefined ? 0 : now - this.arrivedAt;
      if (gap > 0 && gap < StreamReveal.PAUSE_MS) {
        const measured = Math.min(
          StreamReveal.MAX_GAP_MS,
          Math.max(StreamReveal.MIN_GAP_MS, gap),
        );
        this.gap = (this.gap + measured) / 2;
      }
      this.arrivedAt = now;
    }
    this.text = text;
    this.streaming = streaming;

    const spread = this.gap * StreamReveal.SPREAD;
    this.speed =
      (text.length - this.position) /
      (streaming ? spread : Math.min(spread, StreamReveal.FINISH_MS));
    this.draw();
    if (this.frame === undefined && this.position < text.length) {
      this.steppedAt = now;
      this.frame = this.nextFrame(this.step);
    }
  }

  /**
   * Stop the clock, where it stands.
   */
  public stop(): void {
    if (this.frame !== undefined) this.cancelFrame(this.frame);
    this.frame = undefined;
  }

  /**
   * Start the clock again after a {@link stop}, if text is still hidden.
   */
  public resume(): void {
    if (this.frame !== undefined || this.position >= this.text.length) return;
    this.steppedAt = this.now();
    this.frame = this.nextFrame(this.step);
  }

  protected readonly step = (): void => {
    // Real time, not a count of frames: a slow frame, or a tab that was
    // hidden, catches up on the next one.
    const now = this.now();
    this.position = Math.min(
      this.text.length,
      this.position + this.speed * (now - this.steppedAt),
    );
    this.steppedAt = now;
    this.frame =
      this.position < this.text.length ? this.nextFrame(this.step) : undefined;
    this.draw();
  };

  protected draw(): void {
    const next = this.cut();
    if (next === this.drawn) return;
    this.drawn = next;
    for (const listener of this.listeners) listener();
  }

  protected cut(): string {
    const { text } = this;
    if (this.position >= text.length) return text;
    let end = Math.floor(this.position);
    // The last whole word before the position.
    const from = Math.max(0, end - StreamReveal.WORD_MAX);
    const space = /\s\S*$/.exec(text.slice(from, end + 1));
    if (space) {
      end = from + space.index;
    } else if (from === 0) {
      end = 0;
    } else if (/[\uDC00-\uDFFF]/.test(text[end] ?? "")) {
      // Never between the two halves of an emoji.
      end -= 1;
    }
    return closeStreamedMarkdown(text.slice(0, end));
  }

  /**
   * The clock and the frames, in one place: a spec moves them by hand.
   */
  protected now(): number {
    return performance.now();
  }

  protected nextFrame(callback: () => void): number {
    return requestAnimationFrame(callback);
  }

  protected cancelFrame(frame: number): void {
    cancelAnimationFrame(frame);
  }

  protected static animates(): boolean {
    return (
      typeof requestAnimationFrame === "function" &&
      !(
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      )
    );
  }

  protected static sharedLength(a: string, b: string): number {
    const max = Math.min(a.length, b.length);
    let at = 0;
    while (at < max && a[at] === b[at]) at += 1;
    return at;
  }
}
