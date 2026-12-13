import { AgentJobs, type HostJobSummary, PromptRegistry } from "@lore/core/api";
import {
  agentSpecOf,
  type HostJob,
  hostJobs,
  type Project,
  type PromptJobCause,
  type PromptResource,
  projects,
} from "@lore/core/schemas";
import { $inject, Alepha, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { users } from "alepha/api/users";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";

import { prompts } from "../entities/prompts.ts";
import { PromptRunService } from "./PromptRunService.ts";
import { PromptService } from "./PromptService.ts";
import { PromptTriggers } from "./PromptTriggers.ts";

/**
 * Automatic continuation for quest and epic agent jobs cut off by the model's
 * context-window limit (#Q4982).
 *
 * When a qualifying job fails with a context-size error (`context_limit: `
 * from Bay, or a matching raw context-length message from an older Bay), this
 * service queues an async `$job` (`prompts.context-continue`) that runs after
 * `host:job:ended` (and therefore after `UnfinishedJobQuests` hands back any
 * in-progress quests to `todo`).
 *
 * The continuation run reuses the predecessor's host, agent/account, model,
 * workspace and git write branch (`source.resume = true`), starts a **fresh**
 * agent session (no `session.resume`, which would immediately overflow again),
 * prepends a brief continuation note, and enforces a hard retry cap
 * (`MAX_ATTEMPTS`), project/host gates, unfinished-work checks, and duplicate
 * guards.
 */
export class ContextLimitContinuation {
  /**
   * Hard cap on automatic context-limit restarts per continuation chain.
   */
  public static readonly MAX_ATTEMPTS = 3;

  /**
   * Built-in work prompts that are always in scope even without explicit
   * `quest` / `epic` args (e.g. `work-loose-quests`).
   */
  public static readonly SCOPE_PROMPTS = new Set([
    "work-quest",
    "work-epic",
    "work-loose-quests",
  ]);

  /**
   * Quota, billing, and rate-limit errors must never be classified as
   * context-size cutoffs.
   */
  public static readonly QUOTA_PATTERN =
    /quota_exceeded:|quota|\b402\b|resource_exhausted|rate[_ ]limit|\b429\b|too many requests/i;

  /**
   * Error messages indicating the model hit its context-window / prompt length
   * limit, matching both Bay's normalized `context_limit: ` prefix and raw
   * provider messages.
   */
  public static readonly CONTEXT_LIMIT_PATTERN =
    /context_limit:|prompt is too long|context[_ ]length[_ ]exceeded|maximum context length|context window|exceeds? (?:the )?(?:maximum |model(?:'s)? )?(?:context|token)|too many tokens|token limit|max_prompt_tokens|input length and max_tokens exceed/i;

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly jobs = $repository(hostJobs);
  protected readonly projects = $repository(projects);
  protected readonly rows = $repository(prompts);
  protected readonly users = $repository(users);
  protected readonly agents = $inject(AgentJobs);
  protected readonly registry = $inject(PromptRegistry);
  protected readonly prompts = $inject(PromptService);
  protected readonly runs = $inject(PromptRunService);
  protected readonly security = $inject(SecurityProvider);

  /**
   * Queued from `PromptTriggers.onJobEnded` so continuation runs asynchronously
   * after `UnfinishedJobQuests` has finished handing quests back to `todo`.
   */
  public readonly continueRun = $job({
    name: "prompts.context-continue",
    description:
      "Automatically restarts a quest or epic agent job in its existing workspace with a fresh session after a context-size cutoff.",
    schema: z.object({ jobId: z.uuid() }),
    retention: { ok: { days: 2 }, error: { days: 14 } },
    handler: async ({ payload }) => {
      await this.continueJob(payload.jobId);
    },
  });

  /**
   * Whether a failure reason indicates a context-size cutoff rather than a
   * quota/billing error or other failure.
   */
  public static isContextLimitReason(
    reason: string | undefined | null,
  ): boolean {
    if (!reason) return false;
    if (ContextLimitContinuation.QUOTA_PATTERN.test(reason)) return false;
    return ContextLimitContinuation.CONTEXT_LIMIT_PATTERN.test(reason);
  }

  /**
   * Whether a finished job failed because it hit the context-window limit.
   */
  public static isContextLimitFailure(
    job: Pick<HostJobSummary, "kind" | "status" | "reason">,
  ): boolean {
    return (
      job.kind === "agent" &&
      job.status === "failed" &&
      ContextLimitContinuation.isContextLimitReason(job.reason)
    );
  }

  /**
   * Whether a job targets quest or epic work eligible for auto-continuation.
   */
  public static isInScope(
    job: Pick<HostJobSummary, "prompt" | "args">,
  ): boolean {
    if (!job.prompt) return false;
    if (ContextLimitContinuation.SCOPE_PROMPTS.has(job.prompt)) return true;
    return (job.args ?? []).some(
      (arg) => arg.type === "quest" || arg.type === "epic",
    );
  }

  /**
   * The 1-based attempt number the next continuation of `cause` would take.
   */
  public static nextAttempt(cause: PromptJobCause | undefined): number {
    return cause?.kind === "continuation" ? (cause.attempt ?? 1) + 1 : 1;
  }

  /**
   * The root cause kind of a run (walking through `continuation` to its
   * `origin`), so trigger failure accounting respects whether the chain began
   * by hand or by a trigger.
   */
  public static originOf(
    cause: PromptJobCause | undefined,
  ): "hand" | "event" | "schedule" | "landing" {
    if (!cause) return "hand";
    if (cause.kind === "continuation") return cause.origin ?? "hand";
    return cause.kind;
  }

  /**
   * Brief continuation instructions prepended to the fresh session's prompt so
   * it inspects the existing worktree/branch and Lore state before resuming.
   */
  public static continuationNote(
    previous: Pick<HostJob, "id" | "reason">,
    attempt: number,
    maxAttempts: number,
  ): string {
    return [
      "## Automatic continuation (previous run hit the context limit)",
      "",
      `This run automatically continues job \`${previous.id.slice(0, 8)}\` (auto-continuation ${attempt} of ${maxAttempts}), which stopped because it hit the model's context-window limit. You are in the **same workspace and git branch** with a **fresh conversation**:`,
      "- Inspect `git status`, `git log`, any open pull request, and the Lore quest/epic state first so you do not redo completed work.",
      "- Pick up from where the previous run left off and finish the remaining work cleanly.",
    ].join("\n");
  }

  /**
   * Fast synchronous check called from `PromptTriggers.onJobEnded` to decide
   * whether to schedule an async continuation job instead of counting a
   * trigger failure or immediately dequeuing a fresh run.
   */
  public shouldSchedule(
    job: Pick<
      HostJobSummary,
      "kind" | "status" | "reason" | "prompt" | "args" | "cause"
    >,
  ): boolean {
    return (
      ContextLimitContinuation.isContextLimitFailure(job) &&
      ContextLimitContinuation.isInScope(job) &&
      ContextLimitContinuation.nextAttempt(job.cause) <=
        ContextLimitContinuation.MAX_ATTEMPTS
    );
  }

  /**
   * Queues the async continuation job for a failed run, deduped by job id.
   */
  public async schedule(job: Pick<HostJobSummary, "id">): Promise<void> {
    await this.continueRun.push(
      { jobId: job.id },
      { key: `context-continue:${job.id}` },
    );
  }

  /**
   * Evaluates all gates for `jobId` and, when every guard passes and the
   * target still has unfinished work, launches a fresh-session continuation in
   * the predecessor's workspace and branch.
   */
  public async continueJob(
    jobId: string,
  ): Promise<{ jobId?: string; skipped?: string }> {
    const previous = await this.jobs.findOne({ where: { id: { eq: jobId } } });
    if (!previous || !previous.prompt) {
      return { skipped: "Job not found" };
    }
    const key = PromptRunService.keyOf(previous.args);
    const outcome = await this.attemptContinue(previous, key);
    if (!outcome.jobId && outcome.releaseQueue) {
      const triggers = this.alepha.inject(PromptTriggers);
      await triggers.dequeue.push(
        { projectId: previous.projectId, prompt: previous.prompt, key },
        { key: `dequeue:${previous.id}` },
      );
      await triggers.releasePending(
        previous.projectId,
        previous.prompt,
        previous.id,
      );
    }
    return outcome.jobId
      ? { jobId: outcome.jobId }
      : { skipped: outcome.skipped };
  }

  protected async attemptContinue(
    previous: HostJob,
    key: string,
  ): Promise<{ jobId?: string; skipped?: string; releaseQueue?: boolean }> {
    const name = previous.prompt;
    if (!name) return { skipped: "Job has no prompt" };
    if (!ContextLimitContinuation.isContextLimitFailure(previous)) {
      return {
        skipped: "Job did not fail from context limit",
        releaseQueue: true,
      };
    }
    if (!ContextLimitContinuation.isInScope(previous)) {
      return {
        skipped: "Prompt is not a quest or epic job",
        releaseQueue: true,
      };
    }
    const attempt = ContextLimitContinuation.nextAttempt(previous.cause);
    if (attempt > ContextLimitContinuation.MAX_ATTEMPTS) {
      return { skipped: "Continuation retry cap reached", releaseQueue: true };
    }
    if (!(await this.agents.isOn(previous.projectId))) {
      return { skipped: "Prompts is off in this project", releaseQueue: true };
    }
    const project = await this.projects.findOne({
      where: { id: { eq: previous.projectId } },
    });
    if (!project) {
      return { skipped: "Project not found" };
    }
    if (project.jobsFrozenAt) {
      return { skipped: "Jobs are frozen in this project", releaseQueue: true };
    }

    // Idempotency: never spawn a second continuation for the same failed job.
    const siblings = await this.jobs.findMany({
      where: {
        projectId: { eq: previous.projectId },
        prompt: { eq: name },
      },
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit: 50,
    });
    if (
      siblings.some(
        (it) =>
          it.cause?.kind === "continuation" &&
          it.cause.parentJobId === previous.id,
      )
    ) {
      return { skipped: "Continuation already started" };
    }
    if (await this.runs.activeJob(previous.projectId, name, key)) {
      return {
        skipped: "Another run for the same prompt and args is already active",
      };
    }

    // Host must still be online and available for the previous job's agent/host.
    const previousHostAgent =
      !previous.input.agentAccount &&
      (previous.input.hostLogin || agentSpecOf(previous.input.agent)?.hostOnly)
        ? previous.input.agent
        : undefined;
    try {
      const { host } = await this.agents.resolve(previous.projectId, {
        ...(previous.machineId ? { host: previous.machineId } : {}),
        ...(previous.input.agentAccount?.name
          ? { agentAccount: previous.input.agentAccount.name }
          : {}),
        ...(previousHostAgent ? { agent: previousHostAgent } : {}),
      });
      if (host.offline) {
        return {
          skipped: `Host "${host.slug}" is offline`,
          releaseQueue: true,
        };
      }
      if (host.status && host.status !== "available") {
        return {
          skipped: `Host "${host.slug}" is ${host.status}`,
          releaseQueue: true,
        };
      }
    } catch (error) {
      return {
        skipped: error instanceof Error ? error.message : "No Agent host",
        releaseQueue: true,
      };
    }

    const row = await this.rows.findOne({
      where: { projectId: { eq: previous.projectId }, name: { eq: name } },
    });
    const starterId = previous.startedBy ?? row?.createdBy;
    if (!starterId) {
      return {
        skipped: "No starter user for continuation",
        releaseQueue: true,
      };
    }
    const user = await this.ownerToken(starterId);

    let prompt: PromptResource;
    try {
      prompt = await this.prompts.get(previous.projectId, name);
    } catch (error) {
      return {
        skipped: error instanceof Error ? error.message : "Prompt unavailable",
        releaseQueue: true,
      };
    }

    if (!(await this.hasUnfinishedWork(project, prompt, previous, user.id))) {
      return {
        skipped: "Target has no unfinished work remaining",
        releaseQueue: true,
      };
    }

    const args = Object.fromEntries(
      (previous.args ?? []).map((arg) => [arg.name, arg.value]),
    );
    const cause: PromptJobCause = {
      kind: "continuation",
      parentJobId: previous.id,
      attempt,
      reason: "context_limit",
      origin: ContextLimitContinuation.originOf(previous.cause),
    };
    try {
      const out = await this.runs.run(
        previous.projectId,
        user,
        name,
        {
          args,
          continue: previous.id,
          freshSession: true,
          continuationNote: ContextLimitContinuation.continuationNote(
            previous,
            attempt,
            ContextLimitContinuation.MAX_ATTEMPTS,
          ),
        },
        cause,
        previous.startedByJobId ?? undefined,
      );
      return out.jobId
        ? { jobId: out.jobId }
        : { skipped: "Continuation did not start a job", releaseQueue: true };
    } catch (error) {
      this.log.warn("context-limit auto-continuation failed to start", {
        jobId: previous.id,
        prompt: name,
        attempt,
        error,
      });
      return {
        skipped:
          error instanceof Error
            ? error.message
            : "Continuation failed to start",
        releaseQueue: true,
      };
    }
  }

  /**
   * Whether the target of a quest/epic job still has unfinished work.
   */
  protected async hasUnfinishedWork(
    project: Project,
    prompt: PromptResource,
    previous: HostJob,
    userId: string,
  ): Promise<boolean> {
    const targets = (previous.args ?? []).filter(
      (arg) => arg.type === "quest" || arg.type === "epic",
    );
    if (targets.length > 0) {
      const projectUrl = this.prompts.projectUrlOf(project);
      for (const arg of targets) {
        const resolver = this.registry.arg(arg.type);
        if (!resolver) return false;
        const item = await resolver.resolve({
          project,
          projectUrl,
          value: arg.value,
          userId,
        });
        if (!item || item.gone) return false;
        if (
          item.status === "completed" ||
          item.status === "landing" ||
          item.status === "shelved"
        ) {
          return false;
        }
        const spec = prompt.args.find((it) => it.name === arg.name);
        if (
          spec?.accepts?.length &&
          item.status &&
          !spec.accepts.includes(item.status)
        ) {
          return false;
        }
      }
      return true;
    }
    const check = this.registry.check("quests");
    return check ? await check(project.id) : false;
  }

  protected async ownerToken(userId: string): Promise<UserAccountToken> {
    const account = await this.users.findOne({ where: { id: { eq: userId } } });
    const realm = account?.realm;
    const declared = new Set(
      this.security.getRoles(realm).map((role) => role.name),
    );
    const roles = (account?.roles ?? []).filter((role) => declared.has(role));
    return this.security.createUser({ id: userId, roles }, { realm });
  }
}
