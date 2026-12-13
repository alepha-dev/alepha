/**
 * Work in flight that a handoff to a new Bay must not cut (a deploy, a
 * backup, a restore, a write-lane runner job), and the freeze itself.
 *
 * Whatever such work starts registers here with {@link begin} for as long as
 * it runs. One check answers both questions at once: nothing is running, and
 * nothing more may start. While frozen, `begin` refuses with a
 * {@link LedgerBusy} that says to try again.
 */
export class LedgerBusy extends Error {
  public readonly retryable = true;
}

export class Ledger {
  protected frozen = false;
  protected next = 0;
  protected readonly work = new Map<number, string>();

  /**
   * Register work; the returned function ends it (safe to call twice).
   */
  public begin(what: string): () => void {
    if (this.frozen) {
      throw new LedgerBusy(
        "Bay is handing over to a new version, try again in a minute",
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
  public freeze(): void {
    if (this.frozen) {
      throw new LedgerBusy("an upgrade is already running");
    }
    const running = this.running();
    if (running.length > 0) {
      throw new LedgerBusy(
        `Bay cannot upgrade while this is running: ${running.join(", ")}. Try again once it is done`,
      );
    }
    this.frozen = true;
  }

  public unfreeze(): void {
    this.frozen = false;
  }
}
