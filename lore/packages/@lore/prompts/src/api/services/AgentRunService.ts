import { randomUUID } from "node:crypto";

import {
  AccountCreditService,
  AgentJobs,
  BuiltinBotRegistry,
  JobKeyService,
  JobSessions,
  ProjectSecurityService,
  PromptRegistry,
} from "@lore/core/api";
import {
  agentSpecOf,
  agentSupportsSessions,
  DEFAULT_AGENT,
  type HostJob,
  modelBelongsTo,
  hostJobs,
  projects,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import type { AgentRunBody } from "../schemas/agentRunBodySchema.ts";
import { AgentRunPreamble } from "./AgentRunPreamble.ts";
import { PromptRunService } from "./PromptRunService.ts";

/**
 * Free text run on the project's Agent host (#Q4674): what a local harness
 * hands a remote agent without saving a prompt first. The same agent job
 * `prompt_run` starts, so `job_get`, `lore job logs --follow`, `job_poke`,
 * `job_cancel` and `continue` work on it unchanged.
 *
 * - **Permissions**: a saved prompt was reviewed by whoever wrote it; free
 *   text was not. A run takes what writing a custom prompt and running it
 *   takes, no less: `prompt:manage` (the action's gate), `machine:update` (a
 *   custom prompt's own permission) and `machine:read`. No new permission, so
 *   no rank needs one granted.
 * - **Never under a job's key**: a job never drives a job. A chat bot's own
 *   call is its member's run (#Q5795).
 * - **Source**: read, at `ref` or the default branch, falling to none on a
 *   project with no repository. A free-text run never writes.
 * - **Recorded**: the job's prompt is the text as given, behind the
 *   preamble, which the job page and `job_get` show. It names no saved
 *   prompt, so its subject is {@link SUBJECT}.
 * - **The bot** (#E240) is `job` unless the caller names another job-mode
 *   bot, and a continued job's own: its project override fills what the
 *   body leaves out before the project default does.
 */
export class AgentRunService {
  /**
   * What a free-text job is about, in `subjectType`: what tells it from a
   * prompt's run, and what `continue` checks.
   */
  public static readonly SUBJECT = "agent-run";

  /**
   * What a run takes besides the action's `prompt:manage`.
   */
  public static readonly PERMISSIONS = ["machine:read", "machine:update"];

  protected readonly agents = $inject(AgentJobs);
  protected readonly credit = $inject(AccountCreditService);
  protected readonly runs = $inject(PromptRunService);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly keys = $inject(JobKeyService);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly jobs = $repository(hostJobs);
  protected readonly projects = $repository(projects);
  protected readonly registry = $inject(PromptRegistry);
  protected readonly builtinBots = $inject(BuiltinBotRegistry);

  public async run(
    projectId: number,
    user: UserAccountToken,
    body: AgentRunBody,
    options?: {
      allowSucceeded?: boolean;
      replyMessageId?: string;
      freshSession?: boolean;
      /**
       * The job-mode bot that runs it (#E240); absent, `job`.
       */
      bot?: string;
    },
  ): Promise<{ jobId: string; roomId?: string; url: string }> {
    const key = await this.keys.current();
    if (key && !this.keys.isChatCallTo(key, ["agent_run"])) {
      throw new ForbiddenError(
        "An agent job cannot run an agent: a job never starts a job",
      );
    }
    for (const permission of AgentRunService.PERMISSIONS) {
      if (!(await this.security.holds(projectId, user.id, permission))) {
        throw new ForbiddenError(
          `Running free text on an Agent host needs the ${permission} permission`,
        );
      }
    }
    if (body.agent && body.agentAccount) {
      throw new BadRequestError(
        "Choose either an agent account or a host agent, not both",
      );
    }
    const previous = body.continue
      ? await this.continuable(projectId, body.continue, {
          allowSucceeded: options?.allowSucceeded,
        })
      : undefined;
    const bot = this.builtinBots.jobBotOf(previous?.bot ?? options?.bot);
    const botSettings = await this.builtinBots.settingsOf(projectId, bot);
    const host = previous?.machineId ?? body.host ?? botSettings?.hostId;
    // Pair-level precedence (#Q4879): body > previous on --continue > bot
    // override (#E240) > project default.
    const previousHostAgent =
      previous &&
      !previous.input.agentAccount &&
      (previous.input.hostLogin || agentSpecOf(previous.input.agent)?.hostOnly)
        ? previous.input.agent
        : undefined;
    let agentAccount: string | undefined;
    let runAgent: string | undefined;
    if (body.agentAccount) {
      agentAccount = body.agentAccount;
    } else if (body.agent) {
      runAgent = body.agent;
    } else if (previous?.input.agentAccount?.name) {
      agentAccount = previous.input.agentAccount.name;
    } else if (previousHostAgent) {
      runAgent = previousHostAgent;
    } else if (botSettings?.agentAccountId) {
      agentAccount = botSettings.agentAccountId;
    } else if (botSettings?.agent) {
      runAgent = botSettings.agent;
    }
    const {
      agent,
      account,
      models: runModels,
    } = await this.agents.resolve(projectId, {
      ...(host ? { host } : {}),
      ...(agentAccount ? { agentAccount } : {}),
      ...(runAgent ? { agent: runAgent } : {}),
    });
    // A member's run on an account out of credit is refused up front
    // (#Q5162), rather than queued to fail at dispatch.
    const empty = account ? await this.credit.refusal(account) : undefined;
    if (empty) throw new BadRequestError(empty);
    const botModel =
      botSettings?.model && modelBelongsTo(agent, botSettings.model, runModels)
        ? botSettings.model
        : undefined;
    const model = PromptRunService.modelOf(
      agent,
      body.model ?? previous?.input.model ?? botModel,
      runModels,
    );
    // The code the job it continues read, unless the run names a ref.
    const kept = previous?.input.source;
    const source = body.ref
      ? { mode: "read" as const, ref: body.ref }
      : kept && kept.mode !== "write"
        ? { mode: kept.mode, ...(kept.ref ? { ref: kept.ref } : {}) }
        : undefined;
    const resumed = previous
      ? await this.runs.resumeOf(previous, source ?? { mode: "none" }, {
          freshSession: options?.freshSession,
        })
      : undefined;
    // A conversation is the agent's own (#Q4649): continued on the other
    // agent, the run starts afresh in the same workspace.
    if (
      resumed?.session &&
      (!agentSupportsSessions(agent) ||
        (previous?.input.agent ?? DEFAULT_AGENT) !== agent)
    ) {
      delete resumed.session;
    }
    const job = await this.agents.start({
      projectId,
      prompt: PromptRunService.withPlaybook(
        [AgentRunPreamble.MARKER, "", body.text].join("\n"),
        botSettings?.playbook,
      ),
      ...(host ? { host } : {}),
      ...(agentAccount ? { agentAccount } : {}),
      ...(runAgent ? { agent: runAgent } : {}),
      ...(model ? { model } : {}),
      ...(source ? { source } : { defaultSource: "read" as const }),
      lane: "read",
      ...(body.timeout ? { timeoutSeconds: body.timeout } : {}),
      ...((body.idle ?? previous?.input.idleSeconds)
        ? { idleSeconds: body.idle ?? previous?.input.idleSeconds }
        : {}),
      startedBy: user.id,
      // A member's own run (#Q4917); a job key's is a chain, never one.
      byHand: true,
      subjectType: AgentRunService.SUBJECT,
      subjectId: "text",
      bot,
      ...(botSettings?.tools?.length
        ? { allowedTools: botSettings.tools }
        : {}),
      // A session of its own, so the run can be continued (a prompt's run
      // gets one through its record, which free text has not).
      ...(agentSupportsSessions(agent)
        ? { session: { id: randomUUID() } }
        : {}),
      ...(resumed?.workspace ? { workspace: resumed.workspace } : {}),
      ...(resumed?.session ? { session: resumed.session } : {}),
    });
    const sessionRef = await this.jobSessions.ensureSession({
      projectId,
      job,
      openingPrompt: body.text,
      bot,
      ...(previous ? { continueJobId: previous.id } : {}),
      ...(options?.replyMessageId
        ? { replyMessageId: options.replyMessageId }
        : {}),
    });
    const project = await this.projects.getById(projectId);
    const projectUrl = this.registry.projectUrlOf(project);
    return {
      jobId: job.id,
      ...(sessionRef?.roomId ? { roomId: sessionRef.roomId } : {}),
      ...(job.machine ? { machine: job.machine } : {}),
      ...(job.waits ? { waits: job.waits } : {}),
      url: sessionRef?.roomId
        ? `${projectUrl}/sessions/${sessionRef.roomId}`
        : `${projectUrl}/jobs/${job.id}`,
    };
  }

  /**
   * The job a run continues: a free-text run of this project that ended
   * unfinished. Its host is the run's, since its workspace is there.
   */
  protected async continuable(
    projectId: number,
    jobId: string,
    options?: { allowSucceeded?: boolean },
  ): Promise<HostJob> {
    const previous = await this.jobs.findOne({
      where: { id: { eq: jobId } },
    });
    if (!previous || previous.projectId !== projectId) {
      throw new BadRequestError(`No job ${jobId} in this project`);
    }
    if (
      previous.kind !== "agent" ||
      previous.subjectType !== AgentRunService.SUBJECT
    ) {
      throw new BadRequestError(
        `Job ${previous.id} is not a free-text run: continue a prompt's run with lore prompt run --continue`,
      );
    }
    const canContinue =
      PromptRunService.CONTINUABLE.includes(previous.status) ||
      (options?.allowSucceeded === true && previous.status === "succeeded");
    if (!canContinue) {
      throw new BadRequestError(
        `Job ${previous.id} ${previous.status === "succeeded" ? "succeeded" : "has not ended"}: only a job that failed, timed out or was cancelled is continued`,
      );
    }
    return previous;
  }
}
