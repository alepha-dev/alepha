import { $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import type { HostJob } from "../entities/hostJobs.ts";
import { pullRequests } from "../entities/pullRequests.ts";
import { AgentJobSteps, type AgentJobStepsJob } from "./AgentJobSteps.ts";
import { CodeForgeRegistry } from "./CodeForgeRegistry.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * Whether a write job that exited 0 left its own work unfinished (#Q5150):
 * an agent can end its turn mid-run, waiting on CI, with its pull request
 * still a draft and a quest still in progress. Such a job is not reported
 * succeeded: `HostJobService.end` records it failed, its reason starting
 * with {@link PREFIX}, and `@lore/prompts` continues it.
 *
 * Two signals, both read from what Lore holds:
 *
 * - a quest the job still holds in progress (Plan's reader on the
 *   `AgentJobSteps` port);
 * - for a built-in work prompt ({@link READY_PROMPTS}), whose instructions
 *   end with the pull request ready, a pull request of the job's branch
 *   still a draft, as the forge says now: the row may lag a
 *   `ready_for_review` the agent sent just before it exited. When the forge
 *   cannot be read, the row decides.
 *
 * `steps.done < steps.total` alone is not one: a run that hands a quest back
 * with a question for its owner ends with fewer steps done, and finished.
 */
export class UnfinishedJobCheck {
  /**
   * How the reason of a job ended unfinished starts.
   */
  public static readonly PREFIX = "unfinished:";

  /**
   * The built-in prompts whose instructions end with their pull request
   * ready for review: only theirs is unfinished as a draft. A custom write
   * prompt may mean to leave a draft.
   */
  public static readonly READY_PROMPTS = new Set([
    "work-quest",
    "work-epic",
    "work-loose-quests",
  ]);

  protected readonly log = $logger();
  protected readonly rows = $repository(pullRequests);
  protected readonly steps = $inject(AgentJobSteps);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly forges = $inject(CodeForgeRegistry);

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
    if (job.prompt && UnfinishedJobCheck.READY_PROMPTS.has(job.prompt)) {
      for (const number of await this.drafts(job.projectId, source.branch)) {
        why.push(`pull request #${number} still a draft`);
      }
    }
    if (why.length === 0) return undefined;
    return `${UnfinishedJobCheck.PREFIX} the agent exited 0 with ${why.join(" and ")}`;
  }

  /**
   * The numbers of the branch's pull requests still drafts.
   */
  protected async drafts(projectId: number, branch: string): Promise<number[]> {
    const rows = await this.rows.findMany({
      where: {
        projectId: { eq: projectId },
        headRef: { eq: branch },
        state: { eq: "draft" },
      },
      columns: ["number", "repositoryId"],
      limit: 5,
    });
    if (rows.length === 0) return [];
    const connection = await this.repositories
      .connectionOf(projectId)
      .catch(() => undefined);
    const out: number[] = [];
    for (const row of rows) {
      if (!connection || connection.repositoryId !== row.repositoryId) {
        out.push(row.number);
        continue;
      }
      const forge = this.forges.get(connection.codeProvider);
      if (!forge) {
        out.push(row.number);
        continue;
      }
      try {
        const fresh = await forge.getPullRequest(connection, row.number);
        if (fresh?.state === "draft") {
          out.push(row.number);
        }
      } catch (error) {
        this.log.info("A job pull request's draft state not read", {
          projectId,
          number: row.number,
          error,
        });
        out.push(row.number);
      }
    }
    return out;
  }
}
