import { ControlRefusal } from "../control/ControlServer.ts";

/**
 * A refusal to start work, or to upgrade, that says to try again. A
 * {@link ControlRefusal} (503), so a control route answers it as such, and a
 * scheduled backup it refuses waits for its next turn rather than counting a
 * failure.
 */
export class LedgerBusy extends ControlRefusal {
  public readonly retryable = true;

  constructor(message: string) {
    super(message, 503);
  }
}

/**
 * Work in flight that a handoff to a new Bay must not cut, and the freeze
 * itself (#Q5301): an app deploy (`Apps.deploy`, `Apps.deployImage`), a
 * stack deploy (`Stacks.deploy`), a backup or a restore (`Backups`,
 * `StackBackups`), and a write-lane runner job (`Runners`). A read-lane or a
 * chat job is not work of this kind: an upgrade stops it, and it is reported
 * lost on the next start.
 *
 * Whatever such work starts registers here with {@link begin} for as long as
 * it runs. One check answers both questions at once: nothing is running, and
 * nothing more may start. While frozen, `begin` refuses with a
 * {@link LedgerBusy} that says to try again.
 */
export class Ledger {
  protected frozen = false;
  protected frozenReason?: string;
  protected next = 0;
  protected readonly work = new Map<number, string>();

  /** Run `work` registered as `what`, ending it however it settles. */
  public async run<T>(what: string, work: () => Promise<T>): Promise<T> {
    const end = this.begin(what);
    try {
      return await work();
    } finally {
      end();
    }
  }

  /**
   * Register work; the returned function ends it (safe to call twice).
   */
  public begin(what: string): () => void {
    if (this.frozen) {
      throw new LedgerBusy(
        this.frozenReason === "upgrade"
          ? "Bay is handing over to a new version, try again in a minute"
          : `Bay is busy (${this.frozenReason ?? "frozen"}), try again in a minute`,
      );
    }
    const id = ++this.next;
    this.work.set(id, what);
    return () => {
      this.work.delete(id);
    };
  }

  /** What is running now, sorted, deduplicated. */
  public running(): string[] {
    return [...new Set(this.work.values())].sort();
  }

  public get isFrozen(): boolean {
    return this.frozen;
  }

  /**
   * Refuse new work, or throw a {@link LedgerBusy} naming what runs.
   */
  public freeze(reason = "upgrade"): void {
    if (this.frozen) {
      throw new LedgerBusy(
        this.frozenReason === "upgrade"
          ? "an upgrade is already running"
          : `${this.frozenReason ?? "another operation"} is already running`,
      );
    }
    const running = this.running();
    if (running.length > 0) {
      throw new LedgerBusy(
        `Bay cannot ${reason} while this is running: ${running.join(", ")}. Try again once it is done`,
      );
    }
    this.frozen = true;
    this.frozenReason = reason;
  }

  public unfreeze(): void {
    this.frozen = false;
    this.frozenReason = undefined;
  }
}
