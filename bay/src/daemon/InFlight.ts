import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

/**
 * The operations a daemon part has in flight, so its stop can wait for them
 * (#Q5258): the state store closes after every module, and a write a module
 * makes once it has stopped stays in memory. A part whose work outlives its
 * stop (a deploy, a stack operation, an ingress pass) tracks it here and
 * drains it, bounded, when it stops.
 */
export class InFlight {
  /**
   * How long a part's stop waits for its work, at most: the service unit
   * gives the whole stop 60 s (`TimeoutStopSec`), and apps, stacks and
   * ingress drain one after the other before the runners' 10 s.
   */
  public static readonly DRAIN_MILLIS = 10_000;

  /** What a part answers to work that arrives once its stop has begun. */
  public static readonly STOPPING =
    "Bay is stopping: try again once it is back";

  protected readonly work = new Set<Promise<unknown>>();
  protected readonly dateTime: DateTimeProvider;
  protected closed = false;

  constructor(dateTime?: DateTimeProvider) {
    this.dateTime = dateTime ?? Alepha.create().inject(DateTimeProvider);
  }

  /**
   * Its part is stopping: work that arrives from now on is refused
   * ({@link refuseIfClosed}), since nothing drains it any more. The work
   * already in flight goes on, and may start more of its own.
   */
  public close(): void {
    this.closed = true;
  }

  /** Its part started again. */
  public open(): void {
    this.closed = false;
  }

  public get isClosed(): boolean {
    return this.closed;
  }

  /** Throws {@link STOPPING} once closed: a new command or call checks it first. */
  public refuseIfClosed(): void {
    if (this.closed) throw new Error(InFlight.STOPPING);
  }

  /** Keep `work` until it settles; answers it unchanged. */
  public track<T>(work: Promise<T>): Promise<T> {
    this.work.add(work);
    void work
      .catch(() => {})
      .finally(() => {
        this.work.delete(work);
      });
    return work;
  }

  /** Run `run` as tracked work. */
  public run<T>(run: () => Promise<T>): Promise<T> {
    return this.track(run());
  }

  public get size(): number {
    return this.work.size;
  }

  /**
   * Wait until nothing is in flight, work started meanwhile included, or
   * until `millis` pass. Answers whether everything settled.
   */
  public async drain(millis = InFlight.DRAIN_MILLIS): Promise<boolean> {
    const deadline = this.dateTime.nowMillis() + millis;
    while (this.work.size > 0) {
      const left = deadline - this.dateTime.nowMillis();
      if (left <= 0) return false;
      const controller = new AbortController();
      await Promise.race([
        Promise.allSettled(this.work),
        this.dateTime.wait(left, { signal: controller.signal }),
      ]);
      controller.abort();
    }
    return true;
  }
}
