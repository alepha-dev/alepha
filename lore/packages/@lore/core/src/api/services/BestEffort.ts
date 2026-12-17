import { $inject, AlephaError } from "alepha";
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
  protected readonly database = $inject(DatabaseProvider);
  protected readonly log = $logger();

  /**
   * Run `step` and answer its value; on a throw, log it at error level
   * under `label` and answer `undefined`. Throws immediately if a database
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
      this.log.error(
        label,
        error instanceof Error
          ? error
          : new AlephaError(String(error), { cause: error }),
      );
      return undefined;
    }
  }
}
