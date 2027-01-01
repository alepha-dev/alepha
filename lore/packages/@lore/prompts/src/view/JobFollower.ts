import type { HostJobResource } from "@lore/core/schemas";
import { type LoreCall, type LoreReadPace, viewNow } from "@lore/core/view";

import { jobInFlight } from "../web/app/components/host-jobs/jobStatusIcon.ts";

/**
 * Follows a job from the one that was started to the one its work is in now.
 *
 * Lore continues some jobs in a new one, in the same session: the first
 * keeps its own end, and its read names the latest (`latestJobId`). From
 * then on that one is read, so a job continued twice is two hops.
 */
export class JobFollower {
  /**
   * Between two reads of a job that may still change.
   */
  public static readonly PACE_MS = 10_000;

  /**
   * How long after a failure a continuation is waited for: Lore starts it a
   * moment after the job's end.
   */
  public static readonly CONTINUATION_MS = 60_000;

  protected started?: string;
  protected current?: string;

  public async read(
    call: LoreCall,
    started: string | undefined,
  ): Promise<FollowedJob> {
    if (started !== this.started) {
      this.started = started;
      this.current = started;
    }
    let job = await call<HostJobResource>("job_get", { id: this.current });
    if (job.latestJobId) {
      job = await call<HostJobResource>("job_get", { id: job.latestJobId });
    }
    this.current = job.id;
    return { job, continued: job.id !== started };
  }

  /**
   * Every 10 seconds while the job may change, or may be continued any
   * moment. A job waiting on a person, and a failed one Lore may resume
   * days later, are looked at again when the card is. The rest is over.
   */
  public pace({ job }: FollowedJob): LoreReadPace {
    if (jobInFlight(job.status)) {
      return JobFollower.PACE_MS;
    }
    if (job.status === "failed") {
      const since = viewNow() - Date.parse(job.endedAt ?? job.queuedAt);
      return since < JobFollower.CONTINUATION_MS
        ? JobFollower.PACE_MS
        : "rests";
    }
    return job.waiting ? "rests" : "over";
  }
}

export interface FollowedJob {
  job: HostJobResource;
  /**
   * The work went on in another job than the one that was started.
   */
  continued: boolean;
}
