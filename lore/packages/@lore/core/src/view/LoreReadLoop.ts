import { viewNow } from "./viewNow.ts";

/**
 * Keeps what a view shows fresh, one read at a time.
 *
 * A read happens when it starts, then at the pace its data gives, only while
 * the document is visible. A document that becomes visible again reads at
 * once, unless the data is over. A failed refresh keeps the data it had and
 * goes on at the same pace; a failed first read waits for a person, or for
 * the document to become visible again.
 */
export class LoreReadLoop<Data> {
  protected state: LoreReadState<Data> = {};
  protected timer?: ReturnType<typeof setTimeout>;
  protected reading?: Promise<void>;
  protected stopped = false;

  protected readonly options: LoreReadLoopOptions<Data>;

  constructor(options: LoreReadLoopOptions<Data>) {
    this.options = options;
  }

  public start(): void {
    document.addEventListener("visibilitychange", this.onVisibility);
    void this.refresh();
  }

  public stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  /**
   * Read now. While a read is going, its answer may be older than what was
   * just done, so this one comes after it.
   */
  public async refresh(): Promise<void> {
    while (this.reading) {
      await this.reading;
    }
    if (this.stopped) {
      return;
    }
    clearTimeout(this.timer);
    this.reading = this.read();
    await this.reading;
  }

  protected async read(): Promise<void> {
    let next: LoreReadState<Data>;
    try {
      next = { data: await this.options.read(), readAt: viewNow() };
    } catch (error) {
      next = {
        ...this.state,
        failure: error instanceof Error ? error.message : String(error),
      };
    }
    this.reading = undefined;
    if (this.stopped) {
      return;
    }
    this.state = next;
    this.options.onChange(next);
    this.schedule();
  }

  protected schedule(): void {
    clearTimeout(this.timer);
    const pace = this.pace();
    if (typeof pace === "number" && !this.hidden()) {
      this.timer = setTimeout(() => void this.refresh(), pace);
    }
  }

  protected readonly onVisibility = (): void => {
    if (this.hidden()) {
      clearTimeout(this.timer);
    } else if (!this.reading && this.pace() !== "over") {
      void this.refresh();
    }
  };

  /**
   * With nothing read yet, only a person or the document read again.
   */
  protected pace(): LoreReadPace {
    return this.state.data === undefined
      ? "rests"
      : this.options.pace(this.state.data);
  }

  protected hidden(): boolean {
    return document.visibilityState === "hidden";
  }
}

/**
 * When to read again: after so many milliseconds, `rests` for only when the
 * document becomes visible again, `over` for never.
 */
export type LoreReadPace = number | "rests" | "over";

export interface LoreReadLoopOptions<Data> {
  read: () => Promise<Data>;
  pace: (data: Data) => LoreReadPace;
  onChange: (state: LoreReadState<Data>) => void;
}

export interface LoreReadState<Data> {
  /**
   * What was last read.
   */
  data?: Data;
  /**
   * When `data` was read, in milliseconds.
   */
  readAt?: number;
  /**
   * Why the last read failed, when it did.
   */
  failure?: string;
}
