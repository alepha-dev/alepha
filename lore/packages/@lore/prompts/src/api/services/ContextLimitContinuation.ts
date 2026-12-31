import {
  AccountCreditService,
  AgentJobs,
  HostJobService,
  type HostJobSummary,
  PromptRegistry,
  UnfinishedJobCheck,
} from "@lore/core/api";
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
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";

import { prompts } from "../entities/prompts.ts";
import { AgentJobProjectEvents } from "./AgentJobProjectEvents.ts";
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
 *
 * It continues the same way a job that exited 0 with its own work unfinished
 * (#Q5150), any prompt's run and not only quest or epic work (#Q6054):
 * `HostJobService.end` records it failed with an `unfinished:` reason (a quest
 * still in progress). That one resumes its agent session, since its context is not
 * the problem, at most {@link MAX_UNFINISHED_ATTEMPTS} times, and needs no
 * further unfinished-work check: the reason is the check. Past the cap the
 * chain ends, and the quests the job held are back in To do with a comment
 * (`UnfinishedJobQuests`), for the next run.
 *
 * A run its machine lost (#Q5216), its reason `lost:` (a Bay restart killed
 * it, or Lore found its machine no longer ran it), is continued once, any
 * prompt's run and not only quest or epic work: in its workspace and on its
 * branch, its agent session resumed when the agent got as far as starting
 * one.
 */
export class ContextLimitContinuation {
  /**
   * The skip of a continuation pushed twice for one job.
   */
  protected static readonly ALREADY_STARTED = "Continuation already started";

  /**
   * Hard cap on automatic context-limit restarts per continuation chain.
   */
  public static readonly MAX_ATTEMPTS = 3;

  /**
   * Hard cap on automatic continuations of a job that exited 0 unfinished
   * (#Q5150): once or twice, then its quests wait for the next run.
   */
  public static readonly MAX_UNFINISHED_ATTEMPTS =
    UnfinishedJobCheck.MAX_CONTINUATIONS;

  /**
   * Hard cap on continuations of a run its machine lost (#Q5216): once,
   * never a loop on a machine that keeps restarting.
   */
  public static readonly MAX_LOST_ATTEMPTS = 1;

  /**
   * Hard cap on resumes of a job stopped out of credit (#Q5161): one per
   * credit event, the chain at most this long. A resume stopped again
   * waits for the account's next recovery, never loops.
   */
  public static readonly MAX_CREDIT_ATTEMPTS = 3;

  /**
   * How far back a job stopped out of credit is still resumed (#Q5161).
   */
  public static readonly CREDIT_RESUME_DAYS = 7;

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
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Queued from `PromptTriggers.onJobEnded` so continuation runs asynchronously
   * after `UnfinishedJobQuests` has finished handing quests back to `todo`.
   */
  public readonly continueRun = $job({
    name: "prompts.context-continue",
    description:
      "Automatically continues, in its own workspace, an agent job that hit its context limit, ended unfinished or was lost by its machine.",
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
   * Whether a finished job exited 0 with its own work unfinished (#Q5150).
   */
  public static isUnfinishedFailure(
    job: Pick<HostJobSummary, "kind" | "status" | "reason">,
  ): boolean {
    return (
      job.kind === "agent" &&
      job.status === "failed" &&
      UnfinishedJobCheck.isUnfinishedReason(job.reason)
    );
  }

  /**
   * Whether a finished job failed because its machine lost it (#Q5216).
   */
  public static isLostFailure(
    job: Pick<HostJobSummary, "kind" | "status" | "reason">,
  ): boolean {
    return (
      job.kind === "agent" &&
      job.status === "failed" &&
      (job.reason ?? "").startsWith(HostJobService.LOST_PREFIX)
    );
  }

  /**
   * Why a finished job would be continued, or undefined when it would not.
   */
  public static continuableOf(
    job: Pick<HostJobSummary, "kind" | "status" | "reason">,
  ): "context_limit" | "unfinished" | "lost" | undefined {
    if (ContextLimitContinuation.isLostFailure(job)) return "lost";
    if (ContextLimitContinuation.isUnfinishedFailure(job)) return "unfinished";
    if (ContextLimitContinuation.isContextLimitFailure(job)) {
      return "context_limit";
    }
    return undefined;
  }

  /**
   * The cap on a chain continued for this reason.
   */
  public static capOf(
    reason: "context_limit" | "unfinished" | "out_of_credit" | "lost",
  ): number {
    if (reason === "out_of_credit") {
      return ContextLimitContinuation.MAX_CREDIT_ATTEMPTS;
    }
    if (reason === "lost") return ContextLimitContinuation.MAX_LOST_ATTEMPTS;
    return reason === "unfinished"
      ? ContextLimitContinuation.MAX_UNFINISHED_ATTEMPTS
      : ContextLimitContinuation.MAX_ATTEMPTS;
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
   * Whether a job is continued for `reason`: a lost run whatever its prompt
   * (#Q5216), and one ended unfinished too (#Q6054), since the quest it left
   * in progress is its work. Any other only for quest or epic work.
   */
  public static isInScopeFor(
    job: Pick<HostJobSummary, "prompt" | "args">,
    reason: string,
  ): boolean {
    if (reason === "lost" || reason === "unfinished") return !!job.prompt;
    return ContextLimitContinuation.isInScope(job);
  }

  /**
   * Whether a run ended for `reason` may be continued once more, given what
   * started it. A lost run is continued unless it was itself a lost run's
   * continuation (#Q5216): once in a row, whatever the chain's count, which
   * it takes a slot of, so a chain alternating lost and unfinished still
   * meets the unfinished cap. Every other reason counts against its cap.
   */
  public static withinCap(
    reason: "context_limit" | "unfinished" | "out_of_credit" | "lost",
    cause: PromptJobCause | undefined,
  ): boolean {
    if (reason === "lost") return cause?.reason !== "lost";
    return (
      ContextLimitContinuation.nextAttempt(cause) <=
      ContextLimitContinuation.capOf(reason)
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
    // A continuation and a chained run (#Q5818) carry their root's origin.
    if (cause.kind === "continuation" || cause.kind === "chain") {
      return cause.origin ?? "hand";
    }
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
   * The note a run continuing a job that exited 0 unfinished starts with
   * (#Q5150): its session is resumed, so it knows the work; what changed
   * is that Lore handed its quests back.
   */
  public static unfinishedNote(
    previous: Pick<HostJob, "id" | "reason">,
    attempt: number,
    maxAttempts: number,
  ): string {
    const why = (previous.reason ?? "")
      .slice(UnfinishedJobCheck.PREFIX.length)
      .trim();
    return [
      "## Automatic continuation (the previous run ended before its work was done)",
      "",
      `This run continues job \`${previous.id.slice(0, 8)}\` (auto-continuation ${attempt} of ${maxAttempts}), which ended its turn before finishing: ${why || "its work was left unfinished"}. You are in the **same workspace, git branch and conversation**:`,
      "- Lore handed any quest it left in progress back to To do: accept each one again (`quest_accept`) before you go on with it.",
      "- Finish the list your instructions gave you: the quests left, the review, and the push of your branch. Never end your turn while waiting on a check: wait on it with a bounded watch instead.",
    ].join("\n");
  }

  /**
   * The note a run resuming a job stopped out of credit starts with
   * (#Q5161): its session is resumed, so it knows the work; what changed
   * is that its account works again and Lore handed its quests back.
   */
  public static outOfCreditNote(
    previous: Pick<HostJob, "id" | "reason">,
    attempt: number,
    maxAttempts: number,
  ): string {
    return [
      "## Automatic continuation (the previous run's account ran out of credit)",
      "",
      `This run resumes job \`${previous.id.slice(0, 8)}\` (resume ${attempt} of ${maxAttempts}), which stopped because its agent account ran out of credit; the account works again. You are in the **same workspace, git branch and conversation**:`,
      "- Lore handed any quest it left in progress back to To do: accept each one again (`quest_accept`) before you go on with it.",
      "- Inspect `git status`, `git log` and the open pull request first, then finish the list your instructions gave you: the quests left, the review, and marking the pull request ready for review.",
    ].join("\n");
  }

  /**
   * The note a run continuing one its machine lost starts with (#Q5216):
   * its session is resumed when it had one, so it may know the work; its
   * quests were handed back, and the machine may have killed it mid-step.
   */
  public static lostNote(previous: Pick<HostJob, "id" | "reason">): string {
    return [
      "## Automatic continuation (the previous run was lost when its machine restarted)",
      "",
      `This run continues job \`${previous.id.slice(0, 8)}\`, which its machine lost (${previous.reason ?? "lost"}). It is continued once, in the **same workspace and git branch**, its conversation resumed when it had started one:`,
      "- Lore handed any quest it left in progress back to To do: accept each one again (`quest_accept`) before you go on with it.",
      "- The previous run may have stopped mid-step: inspect `git status`, `git log`, any open pull request and the Lore state first, so you neither redo nor lose its work, then finish what your instructions ask.",
    ].join("\n");
  }

  /**
   * Resumes the jobs an account's lack of credit stranded (#Q5161): agent
   * jobs of it stopped out of credit in the last
   * {@link CREDIT_RESUME_DAYS} days, with work left (a quest in progress,
   * a draft pull request), in scope and not resumed yet, the oldest first,
   * `limit` of them at most. Each on its own branch, workspace and
   * session. Answers how many started.
   */
  public async resumeStranded(
    accountId: string,
    limit?: number,
  ): Promise<number> {
    const since = this.dateTime
      .now()
      .subtract(ContextLimitContinuation.CREDIT_RESUME_DAYS, "day")
      .toISOString();
    const stopped = await this.jobs.findMany({
      where: {
        kind: { eq: "agent" },
        status: { eq: "failed" },
        reason: { startsWith: AccountCreditService.PREFIX },
        queuedAt: { gte: since },
      },
      orderBy: [{ column: "queuedAt", direction: "asc" }],
      limit: 1000,
    });
    const mine = stopped.filter(
      (job) =>
        job.prompt &&
        job.input.agentAccount?.id === accountId &&
        AccountCreditService.isStranded(job.reason),
    );
    if (mine.length === 0) return 0;
    // The jobs resumed already, read over the whole window: the guard in
    // `attemptContinue` reads only a prompt's last 50 runs, which an hourly
    // prompt passes in two days.
    const resumed = new Set(
      (
        await this.jobs.findMany({
          where: {
            kind: { eq: "agent" },
            queuedAt: { gte: mine[0]!.queuedAt },
          },
          limit: 5000,
        })
      )
        .map((it) =>
          it.cause?.kind === "continuation" ? it.cause.parentJobId : undefined,
        )
        .filter((it): it is string => !!it),
    );
    let started = 0;
    for (const job of mine) {
      if (limit !== undefined && started >= limit) break;
      if (resumed.has(job.id)) continue;
      const outcome = await this.attemptContinue(
        job,
        PromptRunService.keyOf(job.args),
        "out_of_credit",
      );
      if (outcome.jobId) {
        started++;
      } else {
        this.log.info("A job stopped out of credit was not resumed", {
          jobId: job.id,
          reason: outcome.skipped,
        });
      }
    }
    return started;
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
    const reason = ContextLimitContinuation.continuableOf(job);
    return (
      reason !== undefined &&
      ContextLimitContinuation.isInScopeFor(job, reason) &&
      ContextLimitContinuation.withinCap(reason, job.cause)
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
    // Queued and not started: the job is its chain's last attempt, and
    // tells of its end now, as `AgentJobProjectEvents` held it (#Q5866).
    // A duplicate push, its continuation already started, tells nothing.
    if (
      !outcome.jobId &&
      outcome.skipped !== ContextLimitContinuation.ALREADY_STARTED
    ) {
      await this.alepha
        .inject(AgentJobProjectEvents)
        .chainEnded(this.alepha.inject(HostJobService).summary(previous))
        .catch((error) =>
          this.log.warn("A job's end could not be told", {
            jobId: previous.id,
            error,
          }),
        );
    }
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
    resume?: "out_of_credit",
  ): Promise<{ jobId?: string; skipped?: string; releaseQueue?: boolean }> {
    const name = previous.prompt;
    if (!name) return { skipped: "Job has no prompt" };
    const reason = resume ?? ContextLimitContinuation.continuableOf(previous);
    if (!reason) {
      return {
        skipped: "Job did not fail from context limit",
        releaseQueue: true,
      };
    }
    if (!ContextLimitContinuation.isInScopeFor(previous, reason)) {
      return {
        skipped: "Prompt is not a quest or epic job",
        releaseQueue: true,
      };
    }
    // A resume for credit counts its own chain: a context-limit chain that
    // then ran out of credit starts at 1, not past its cap. A lost run's
    // continuation takes the chain's next slot (#Q5216), and is allowed
    // once in a row ({@link withinCap}).
    const attempt =
      reason === "out_of_credit" && previous.cause?.reason !== reason
        ? 1
        : ContextLimitContinuation.nextAttempt(previous.cause);
    const cap = ContextLimitContinuation.capOf(reason);
    if (
      reason === "lost"
        ? !ContextLimitContinuation.withinCap(reason, previous.cause)
        : attempt > cap
    ) {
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
      return { skipped: ContextLimitContinuation.ALREADY_STARTED };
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
      if (host?.offline) {
        return {
          skipped: `Host "${host.slug}" is offline`,
          releaseQueue: true,
        };
      }
      if (host?.status && host.status !== "available") {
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

    // A job ended unfinished says what it left: its reason is the check.
    if (
      reason === "context_limit" &&
      !(await this.hasUnfinishedWork(project, prompt, previous, user.id))
    ) {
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
      reason,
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
          // A context cutoff starts a fresh session, which would overflow
          // again; a run that stopped early resumes its own.
          ...(reason === "context_limit" ? { freshSession: true } : {}),
          continuationNote:
            reason === "context_limit"
              ? ContextLimitContinuation.continuationNote(
                  previous,
                  attempt,
                  cap,
                )
              : reason === "out_of_credit"
                ? ContextLimitContinuation.outOfCreditNote(
                    previous,
                    attempt,
                    cap,
                  )
                : reason === "lost"
                  ? ContextLimitContinuation.lostNote(previous)
                  : ContextLimitContinuation.unfinishedNote(
                      previous,
                      attempt,
                      cap,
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
