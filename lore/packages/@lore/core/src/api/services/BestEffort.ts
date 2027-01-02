import { $inject, Alepha, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { DatabaseProvider } from "alepha/orm";

/**
 * Runs a step that follows an action's main write, and never lets it fail
 * the action (#Q2555).
 *
 * A link sync or a mention that throws after the row it belongs to has been
 * committed must not answer 500 for a change that happened and invite a retry
 * that repeats it. Through here the failure is logged at error level, with
 * the `Error` itself as data, so the sigil reports it as an error with its
 * stack, and the action carries on.
 *
 * A step cut short with the work it ran in (the client left, the job was
 * cancelled) is logged as a warning instead (#Q6937): nothing is broken, so
 * the sigil is not told, and the line still says which step did not run.
 *
 * Audits do not come through here: `LoreAuditService.record` is best effort
 * on its own (and defers to `DatabaseProvider.afterCommit()` inside a
 * transaction).
 *
 * ⚠️ **Refused inside an open transaction (#Q5327).** On Postgres a failed
 * statement aborts the surrounding transaction (`25P02`), so "catch and
 * continue" inside one leaves every later statement failing. Run best-effort
 * steps outside `database.transactional(...)` or defer them through
 * `DatabaseProvider.afterCommit()`.
 */
export class BestEffort {
  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly log = $logger();

  /**
   * Run `step` and answer its value; on a throw, log it at error level
   * under `label` (see {@link report}) and answer
   * `undefined`. Throws immediately if a database
   * transaction is currently open.
   */
  public async run<T>(
    label: string,
    step: () => Promise<T>,
  ): Promise<T | undefined> {
    if (this.database.inTransaction) {
      throw new AlephaError(
        `BestEffort.run("${label}") cannot run inside an open transaction: on Postgres, catching a failed statement aborts the transaction (25P02). Move the step outside the transaction or defer it with database.afterCommit().`,
      );
    }
    try {
      return await step();
    } catch (error) {
      this.report(label, error);
      return undefined;
    }
  }

  /**
   * Log a step that failed and was swallowed, for a caller with a `catch` of
   * its own: at error level with the `Error`, or as a warning when the error
   * is the abort of the request or job the step ran in. `data` travels with
   * either.
   */
  public report(
    label: string,
    error: unknown,
    data?: Record<string, unknown>,
  ): void {
    const { signal } = this.alepha.context;
    if (signal.aborted && this.alepha.context.isAbortError(error, signal)) {
      this.log.warn(`${label}: cut short`, {
        ...data,
        reason: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const failure =
      error instanceof Error
        ? error
        : new AlephaError(String(error), { cause: error });
    this.log.error(label, data ? { ...data, error: failure } : failure);
  }
}
