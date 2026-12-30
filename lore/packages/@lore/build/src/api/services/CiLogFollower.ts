import { HostJobs } from "@lore/core/api";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { CiLogFold, type CiLogStep } from "./CiLogFold.ts";

interface FollowedLog {
  fold: CiLogFold;
  stdout: number;
  stderr: number;
  readAt: number;
  ended: boolean;
  reading?: Promise<void>;
}

/**
 * The steps of CI jobs, read from their logs (#E266). A running job's log is
 * read from where the last read stopped, whoever asks, and an ended one once:
 * a card asks every few seconds, and a log runs to megabytes.
 */
export class CiLogFollower {
  /**
   * How many jobs are remembered, the last ones read.
   */
  public static readonly KEEP_JOBS = 64;

  /**
   * How long a read of a running job is shared.
   */
  public static readonly FRESH_MS = 1_500;

  protected readonly hostJobs = $inject(HostJobs);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly logs = new Map<string, FollowedLog>();

  public async steps(hostJobId: string, ended: boolean): Promise<CiLogStep[]> {
    const log = this.logs.get(hostJobId) ?? {
      fold: new CiLogFold(),
      stdout: 0,
      stderr: 0,
      readAt: Number.NEGATIVE_INFINITY,
      ended: false,
    };
    // Last in the map is last read.
    this.logs.delete(hostJobId);
    this.logs.set(hostJobId, log);
    this.forget();

    const fresh =
      !ended && this.dateTime.nowMillis() - log.readAt < CiLogFollower.FRESH_MS;
    if (!log.ended && !fresh) {
      log.reading ??= this.read(hostJobId, log, ended).finally(() => {
        log.reading = undefined;
      });
      await log.reading;
    }
    return log.fold.steps;
  }

  protected async read(
    hostJobId: string,
    log: FollowedLog,
    ended: boolean,
  ): Promise<void> {
    const part = await this.hostJobs.readLog(hostJobId, {
      stdout: log.stdout,
      stderr: log.stderr,
    });
    log.fold.push(part.stdout);
    log.stdout = part.next.stdout;
    log.stderr = part.next.stderr;
    log.readAt = this.dateTime.nowMillis();
    log.ended = ended;
  }

  protected forget(): void {
    for (const id of this.logs.keys()) {
      if (this.logs.size <= CiLogFollower.KEEP_JOBS) return;
      this.logs.delete(id);
    }
  }
}
