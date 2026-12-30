import { AlephaError } from "alepha";
import { CronExpression } from "alepha/scheduler";
import { BadRequestError } from "alepha/server";

/**
 * A cron expression read in UTC, whatever the process's own time zone: its
 * wall time is the instant itself.
 */
class UtcCronExpression extends CronExpression {
  protected override wallOf(instant: number): number {
    return instant;
  }
}

/**
 * When a pipeline's `schedule` trigger runs it (#Q6613).
 */
export class CiSchedule {
  /**
   * The first time the expression names after `now`, as an ISO date. Refuses
   * one that does not parse, and one that names no date, such as 31 February.
   */
  public nextRunAfter(cron: string, now: number): string {
    try {
      return new UtcCronExpression(cron)
        .getNextDate(new Date(now))
        .toISOString();
    } catch (error) {
      if (!(error instanceof AlephaError)) throw error;
      throw new BadRequestError(
        `Schedule "${cron}" is not a cron expression that ever runs: ${error.message}`,
      );
    }
  }
}
