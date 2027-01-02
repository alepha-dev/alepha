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
 * **The step finishes even when the client left (#Q6942).** The write before
 * it stays whoever is listening, so it runs under {@link finish} rather than
 * under the signal of its request, which would refuse its first read.
 *
 * The exception is a step that IS the work of a job, as the host jobs' sweep
 * is: it passes `cancellable`, so cancelling the job stops it. Cut short, it
 * is logged as a warning instead (#Q6937): nothing is broken, so the sigil is
 * not told, and the line still says which step did not run.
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
   * under `label` (see {@link report}) and answer `undefined`. Throws
   * immediately if a database transaction is currently open.
   *
   * `cancellable` leaves the step under the signal of the request or job
   * around it: for work nothing depends on, which the next run does again.
   */
  public async run<T>(
    label: string,
    step: () => Promise<T>,
    options: { cancellable?: boolean } = {},
  ): Promise<T | undefined> {
    if (this.database.inTransaction) {
      throw new AlephaError(
        `BestEffort.run("${label}") cannot run inside an open transaction: on Postgres, catching a failed statement aborts the transaction (25P02). Move the step outside the transaction or defer it with database.afterCommit().`,
      );
    }
    // The `catch` runs under the step's own signal: a step nothing cuts short
    // that throws an abort has failed, and is reported as such.
    const attempt = async (): Promise<T | undefined> => {
      try {
        return await step();
      } catch (error) {
        this.report(label, error);
        return undefined;
      }
    };
    return options.cancellable ? attempt() : this.finish(attempt);
  }

  /**
   * Run what follows a saved write as though its client had stayed (#Q6942),
   * for a caller with a `catch` of its own, or with reads to do before its
   * best-effort step. Neither a client that left, a request's timeout nor a
   * cancelled job cuts it short.
   *
   * ⚠️ Not `context.detachSignal`: that is the app's signal, which aborts as
   * soon as a stop begins, so a deploy would cut the outbound calls of a step
   * it used to wait for. This signal never aborts: a stop waits for the step
   * as long as it waits for the request or the job that awaits it. Beside a
   * read that its client's leaving refuses (one `Promise.all`), the request
   * ends first, and the step goes on alone.
   */
  public finish<R>(step: () => R): R {
    return this.alepha.context.overlay(
      "signal",
      new AbortController().signal,
      step,
    );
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
