import { $inject } from "alepha";

import type { HostJob } from "../entities/hostJobs.ts";
import { AgentJobSteps, type AgentJobStepsJob } from "./AgentJobSteps.ts";

/**
 * Whether a write job that exited 0 left its own work unfinished (#Q5150):
 * an agent can end its turn mid-run, waiting on CI, with a quest still in
 * progress. Such a job is not reported succeeded: `HostJobService.end`
 * records it failed, its reason starting with {@link PREFIX}, and
 * `@lore/prompts` continues it.
 *
 * The signal is a quest the job still holds in progress (Plan's reader on
 * the `AgentJobSteps` port). A draft pull request was one too, before Quest
 * Flow left jobs without pull requests (#E246).
 *
 * `steps.done < steps.total` alone is not one: a run that hands a quest back
 * with a question for its owner ends with fewer steps done, and finished.
 */
export class UnfinishedJobCheck {
  /**
   * How the reason of a job ended unfinished starts.
   */
  public static readonly PREFIX = "unfinished:";

  protected readonly steps = $inject(AgentJobSteps);

  /**
   * Whether a job's reason says it ended unfinished.
   */
  public static isUnfinishedReason(reason: string | undefined | null): boolean {
    return !!reason?.startsWith(UnfinishedJobCheck.PREFIX);
  }

  /**
   * The reason a write agent job that exited 0 is unfinished, or undefined
   * when it finished (or is not a write agent job).
   */
  async reasonOf(
    job: HostJob,
    stepsJob: AgentJobStepsJob,
  ): Promise<string | undefined> {
    if (job.kind !== "agent") return undefined;
    const source = job.input.source;
    if (source?.mode !== "write" || !source.branch) return undefined;
    const why: string[] = [];
    const held = await this.steps.held(stepsJob);
    if (held.length > 0) {
      why.push(
        `${held.length === 1 ? "quest" : "quests"} ${held.map((it) => `#Q${it}`).join(", ")} still in progress`,
      );
    }
    if (why.length === 0) return undefined;
    return `${UnfinishedJobCheck.PREFIX} the agent exited 0 with ${why.join(" and ")}`;
  }
}
