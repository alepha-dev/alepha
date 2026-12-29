import type { TraceRunCheck } from "@lore/core/schemas";
import { $repository } from "alepha/orm";

import { jobCheckTimes } from "../entities/jobCheckTimes.ts";
import type { UsualCheck } from "./JobRunReader.ts";

/**
 * Keeps how long a project's checks usually take (#Q6543).
 */
export class JobCheckTimesService {
  /**
   * A run weighs at least this much in the average, so a check that got
   * slower is told right after a few runs.
   */
  public static readonly MIN_WEIGHT = 1 / 5;

  protected readonly times = $repository(jobCheckTimes);

  public async usual(
    projectId: number,
    check: Pick<TraceRunCheck, "folder" | "command">,
  ): Promise<UsualCheck | undefined> {
    const row = await this.find(projectId, check);
    return row ? { ms: row.ms, steps: row.steps } : undefined;
  }

  /**
   * Adds a check that passed to its project's times. One that failed stopped
   * early, and says nothing of the usual time.
   */
  public async record(projectId: number, check: TraceRunCheck): Promise<void> {
    if (check.state !== "passed" || check.ms === undefined) return;
    const row = await this.find(projectId, check);
    const runs = (row?.runs ?? 0) + 1;
    const weight = Math.max(1 / runs, JobCheckTimesService.MIN_WEIGHT);
    const before = new Map(row?.steps.map((it) => [it.name, it.ms]));
    const mix = (old: number | undefined, ms: number) =>
      Math.round(old === undefined ? ms : old + (ms - old) * weight);
    const values = {
      runs,
      ms: mix(row?.ms, check.ms),
      steps: check.steps
        .filter((it) => it.state === "passed" && it.ms !== undefined)
        .slice(0, 60)
        .map((it) => ({
          name: it.name,
          ms: mix(before.get(it.name), it.ms!),
        })),
    };
    await this.times.upsert(
      {
        projectId,
        folder: check.folder ?? "",
        command: check.command,
        ...values,
      },
      { target: ["projectId", "folder", "command"], set: values },
    );
  }

  protected find(
    projectId: number,
    check: Pick<TraceRunCheck, "folder" | "command">,
  ) {
    return this.times.findOne({
      where: {
        projectId: { eq: projectId },
        folder: { eq: check.folder ?? "" },
        command: { eq: check.command },
      },
    });
  }
}
