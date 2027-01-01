import {
  AccountCreditService,
  AccountQuotaService,
  AgentAccountService,
  type AgentJobRequest,
  AgentJobs,
  BuiltinBotRegistry,
  HostJobService,
  JobSessions,
  ProjectSecurityService,
  PromptRegistry,
} from "@lore/core/api";
import {
  AGENT_MODELS,
  AgentTranscript,
  agentSpecOf,
  modelBelongsTo,
  agentSupportsSessions,
  DEFAULT_AGENT,
  type HostJob,
  type HostJobToolModel,
  type PromptJobArg,
  type PromptJobCause,
  type PromptResource,
  hostJobs,
  projects,
  renderPromptText,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, ForbiddenError } from "alepha/server";

import { type PromptQueueEntry, promptQueue } from "../entities/promptQueue.ts";
import { AgentJobService } from "./AgentJobService.ts";
import { AgentRunPreamble } from "./AgentRunPreamble.ts";
import { PromptService } from "./PromptService.ts";

/**
 * Run a prompt on an Agent host (#E174, #Q4275): one path for every prompt,
 * built-in or custom, by name, with a value per arg.
 *
 * - **The source is the prompt's**, never the run's: a run takes no source
 *   and no ref. On a project with no GitHub repository a prompt that reads
 *   or writes runs with none, working from Lore as runs always have.
 * - **Host, agent and model** fall back to the prompt's own, then to the
 *   project's override of the bot that runs it (#E240), then to the
 *   project's only Agent host, the first agent CLI the host reports and the
 *   CLI's default model.
 * - **The bot** is the prompt's (`BuiltinPrompt.bot`), `runner` when it names
 *   none, and a continued job's own: stamped on the job and its key, it owns
 *   the job's session room, and its playbook and tools apply.
 * - **Permissions**: `machine:read`, and the built-in's own (`quest:update` for
 *   a work prompt...), or `machine:update` for a custom prompt, held by the
 *   starter.
 * - **One-shot**: a session id is minted per job, never resumed, unless the
 *   run continues a job that ended unfinished (#Q4340): it then runs on that
 *   job's host, in its workspace and on its branch, Bay reusing the worktree
 *   the job kept, and resumes its agent session when the job's agent got as
 *   far as reporting one. Its item may have moved on since, a quest
 *   completed by the job itself: only a gone one refuses it (#Q4440).
 * - **One run at a time per prompt and per arg value** (#Q4354): a second
 *   waits as ONE queued run when the prompt's concurrency is `queue`
 *   (started by the running job's end), and is refused with the running
 *   job's id when it is `unique`. A continued run is always `unique`.
 * - **Confirmation** (#Q6102): an option its prompt marks (`confirm`) runs
 *   only with `confirm: true`, from a member, never from a trigger; with a
 *   release arg it needs `release:manage`. A prompt naming a `pipeline` needs
 *   `ci:run`. A run that took no such option is a rehearsal: its keys
 *   publish nothing.
 * - **The project's rules** (#Q6670): the folio the prompt links, read at
 *   each run and added after its words. One that cannot be read refuses the
 *   run before it is queued.
 * - What only the server knows is the built-in's `prepare`: its key's pin,
 *   its workspace, the items a triage is given.
 *
 * The job records the prompt's name, its args and its cause; the reply
 * comes with the job's end (#Q4288).
 */
export class PromptRunService {
  protected readonly prompts = $inject(PromptService);
  protected readonly registry = $inject(PromptRegistry);
  protected readonly builtinBots = $inject(BuiltinBotRegistry);
  protected readonly agents = $inject(AgentJobs);
  protected readonly jobService = $inject(AgentJobService);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly jobs = $repository(hostJobs);
  protected readonly queue = $repository(promptQueue);
  protected readonly projects = $repository(projects);
  protected readonly hostJobs = $inject(HostJobService);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly credit = $inject(AccountCreditService);
  protected readonly quota = $inject(AccountQuotaService);
  protected readonly agentAccounts = $inject(AgentAccountService);

  /**
   * The statuses a job can be continued from: it ended, and not done.
   */
  public static readonly CONTINUABLE = ["failed", "timed_out", "cancelled"];

  /**
   * The `host` a run sends for Auto: the first free machine that fits it,
   * over the prompt's or its bot's machine (#Q6755).
   */
  public static readonly AUTO_HOST = "*";

  public async run(
    projectId: number,
    user: UserAccountToken,
    name: string,
    body: PromptRunBody,
    cause: PromptJobCause = { kind: "hand" },
    startedByJobId?: string,
  ): Promise<PromptRunOutcome> {
    const { prompt, timeoutSet, rulesFolioId } = await this.prompts.getForRun(
      projectId,
      name,
    );
    const permissions = await this.security.permissionsIn(projectId, user.id);
    for (const permission of ["machine:read", prompt.permission]) {
      if (!this.security.grants(permissions, permission)) {
        throw new ForbiddenError(
          `A run of ${name} needs the ${permission} permission`,
        );
      }
    }
    if (body.agent && body.agentAccount) {
      throw new BadRequestError(
        "Choose either an agent account or a host agent, not both",
      );
    }
    const previous = body.continue
      ? await this.continuable(projectId, name, body)
      : undefined;
    // What the job a run continues was given: its args stand when the run
    // names none, and its items pass their status gate (#Q4440).
    const kept = Object.fromEntries(
      (previous?.args ?? []).map((arg) => [arg.name, arg.value]),
    );
    const { values, items } = await this.prompts.resolveArgs(
      projectId,
      user,
      prompt,
      body.args ?? kept,
      kept,
      permissions ?? null,
    );
    // The project's rules (#Q6670), read before anything is queued: a run
    // they refuse never waits, and a queued one reads them at its turn.
    const rules = await this.prompts.rulesSection(
      projectId,
      user,
      rulesFolioId,
      permissions ?? null,
    );
    const args: PromptJobArg[] = items.map(({ arg, value, item }) => ({
      name: arg.name,
      type: arg.type,
      value: PromptService.valueOf(item, value).slice(0, 120),
      ...(item.fields.reference
        ? { reference: String(item.fields.reference).slice(0, 120) }
        : {}),
      ...(item.fields.title || item.fields.name
        ? {
            title: String(item.fields.title ?? item.fields.name).slice(0, 300),
          }
        : {}),
    }));
    this.assertConfirmed(prompt, args, kept, body, cause, permissions);
    const key = PromptRunService.keyOf(args);
    const active = await this.activeJob(projectId, name, key);
    if (active) {
      if (prompt.concurrency === "unique" || previous) {
        throw new ConflictError(
          `A run of ${name}${args.length ? ` for ${args.map((it) => it.reference ?? it.value).join(", ")}` : ""} is already ${active.status}: job ${active.id}`,
        );
      }
      await this.enqueue(
        projectId,
        user,
        name,
        body,
        key,
        cause,
        startedByJobId,
      );
      // The job may have ended between the two reads, its end finding
      // nothing to start: then this run starts now, as the waiting one.
      if (await this.activeJob(projectId, name, key)) {
        return {
          queuedBehind: active.id,
          url: await this.pageOf(projectId, active.id),
          skipped: [],
        };
      }
    }
    // The job-mode bot that runs it (#E240): a continued job's own, else the
    // prompt's, else `job`; its project override sits between the prompt
    // and the project default.
    const bot = this.builtinBots.jobBotOf(previous?.bot ?? prompt.bot);
    const botSettings = await this.builtinBots.settingsOf(projectId, bot);
    // `*` is Auto picked in the Run dialog: no machine, whatever the
    // prompt or its bot names (#Q6755).
    const host =
      previous?.machineId ??
      (body.host === PromptRunService.AUTO_HOST
        ? undefined
        : (body.host ?? prompt.host ?? botSettings?.hostId));
    // `(agentAccount, agent)` resolves as one pair per precedence layer
    // (#Q4879): body > previous on --continue > saved prompt > bot override
    // > project default.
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
    } else if (prompt.agentAccount) {
      agentAccount = prompt.agentAccount;
    } else if (prompt.agent) {
      runAgent = prompt.agent;
    } else if (botSettings?.agentAccountId) {
      agentAccount = botSettings.agentAccountId;
    } else if (botSettings?.agent) {
      runAgent = botSettings.agent;
    }
    let resolved = await this.agents.resolve(projectId, {
      ...(host ? { host } : {}),
      ...(agentAccount ? { agentAccount } : {}),
      ...(runAgent ? { agent: runAgent } : {}),
    });
    // An account out of credit (#Q5162) starts nothing: a member's run is
    // refused with why, a triggered one moves to another account of the
    // same agent, or waits as the prompt's queued run until the account
    // works again (`PromptTriggers` releases it).
    const empty = resolved.account
      ? await this.credit.refusal(resolved.account)
      : undefined;
    if (empty && resolved.account) {
      const byHand = cause.kind === "hand" || cause.byHand === true;
      const other = byHand
        ? undefined
        : await this.otherAccount(
            projectId,
            resolved.account.id,
            resolved.agent,
          );
      if (other) {
        agentAccount = other;
        resolved = await this.agents.resolve(projectId, {
          ...(host ? { host } : {}),
          agentAccount,
        });
      } else if (byHand || cause.kind === "continuation") {
        throw new BadRequestError(empty);
      } else {
        await this.enqueue(
          projectId,
          user,
          name,
          body,
          key,
          cause,
          startedByJobId,
        );
        return { heldFor: empty, skipped: [] };
      }
    }
    const { agent, models: runModels } = resolved;
    // A run that starts is the one that waited for these args, if any:
    // taken off only now, so a run refused above leaves it waiting.
    await this.queue.deleteMany({
      projectId: { eq: projectId },
      prompt: { eq: name },
      key: { eq: key },
    });
    // Before the built-in's `prepare`, which writes its prompt around it.
    const text = PromptService.joinRules(
      renderPromptText(prompt.text, values),
      rules,
    );
    const repository = await this.jobService.repositoryOf(projectId);
    const source =
      prompt.source === "none" || !repository
        ? { mode: "none" as const }
        : {
            mode: prompt.source,
            ...(prompt.ref ? { ref: prompt.ref } : {}),
          };
    const builtin = prompt.builtin ? this.registry.get(name) : undefined;
    const plan =
      (await builtin?.prepare?.({
        projectId,
        startedBy: user.id,
        prompt,
        text,
        items,
        cause,
        source,
      })) ?? {};
    const { after, skipped, ...changes } = plan;
    // Live host models take precedence; otherwise a family alias resolves to
    // its latest model id (#Q4504, #Q4879). A continued run keeps its
    // predecessor's model when running on the same agent and none is
    // explicitly named (#Q4982).
    const sameAgent =
      previous !== undefined &&
      (previous.input.agent ?? DEFAULT_AGENT) === agent;
    // The bot override's model only when it is the resolved agent's: an
    // override saved for another agent CLI leaves the CLI's default.
    const botModel =
      botSettings?.model && modelBelongsTo(agent, botSettings.model, runModels)
        ? botSettings.model
        : undefined;
    const model = PromptRunService.modelOf(
      agent,
      body.model ??
        (sameAgent ? previous.input.model : undefined) ??
        prompt.model ??
        botModel,
      runModels,
    );
    const resumed = previous
      ? await this.resumeOf(previous, changes.source ?? source, {
          freshSession: body.freshSession,
        })
      : undefined;
    // A conversation is resumed on the agent that holds it, and one that
    // keeps them (#Q4648, #Q4666, #Q4649): a run continued on another agent
    // starts afresh in the same workspace.
    if (
      resumed?.session &&
      (!agentSupportsSessions(agent) ||
        (previous?.input.agent ?? DEFAULT_AGENT) !== agent)
    ) {
      delete resumed.session;
    }
    const basePrompt = PromptRunService.withPlaybook(
      changes.prompt ?? [AgentRunPreamble.MARKER, "", text].join("\n"),
      botSettings?.playbook,
    );
    const finalPrompt = body.continuationNote
      ? PromptRunService.withContinuationNote(basePrompt, body.continuationNote)
      : basePrompt;
    const job = await this.agents.start({
      projectId,
      resolved,
      repository: repository ?? null,
      ...(host ? { host } : {}),
      ...(agentAccount ? { agentAccount } : {}),
      ...(runAgent ? { agent: runAgent } : {}),
      ...(model ? { model } : {}),
      source,
      timeoutSeconds: prompt.timeoutSeconds,
      // Its idle window (#Q4718), when the project set one.
      ...(prompt.idleSeconds ? { idleSeconds: prompt.idleSeconds } : {}),
      startedBy: user.id,
      // Run by a member, not by its trigger (#Q4917): the one run that
      // still starts while the project's jobs are frozen. A landing run a
      // member asked for (Land now) too (#Q5101).
      ...(cause.kind === "hand" || cause.byHand ? { byHand: true } : {}),
      // The job whose event started a triggered run: the chain guard reads
      // it (#Q4277).
      ...(startedByJobId ? { startedByJobId } : {}),
      subjectType: "prompt",
      subjectId: name,
      bot,
      // The bot's declared tools (#E240) bound its job's key.
      ...(botSettings?.tools?.length
        ? { allowedTools: botSettings.tools }
        : {}),
      ...PromptRunService.scopeOf(prompt, args),
      // What the prompt does, not where its code comes from (#Q4586): a
      // prompt that writes changes code and runs the checks even in a
      // project with no repository, where its source falls back to none.
      lane: prompt.source === "write" ? "write" : "read",
      // A built-in that works a batch of quests runs on one `b/<job>`
      // (#Q5816), and so does a duplicate of one (#Q5830); a continued run
      // keeps the branch it continues.
      ...(prompt.branch === "batch" ? { batchBranch: true } : {}),
      ...changes,
      prompt: finalPrompt,
      // A time the project set wins over the one a built-in plans (#Q4344).
      ...(timeoutSet === undefined ? {} : { timeoutSeconds: timeoutSet }),
      ...resumed,
      ...(rules ? { rules: rules.reference } : {}),
      // The text as written, before its args and the preamble (#Q4435), and
      // its rules (#Q6670).
      record: {
        prompt: name,
        args,
        cause,
        promptHash: await this.hashOf(
          PromptService.joinRules(prompt.text, rules),
        ),
        title: prompt.title,
      },
    });
    await after?.(job.id);
    const openingPrompt = body.continuationNote?.trim()
      ? `${body.continuationNote.trim()}\n\n${text}`
      : text;
    const sessionRef = await this.jobSessions.ensureSession({
      projectId,
      job,
      openingPrompt,
      bot,
      ...(previous ? { continueJobId: previous.id } : {}),
      ...(body.replyMessageId ? { replyMessageId: body.replyMessageId } : {}),
    });
    return {
      jobId: job.id,
      ...(sessionRef?.roomId ? { roomId: sessionRef.roomId } : {}),
      ...(job.machine ? { machine: job.machine } : {}),
      ...(job.waits ? { waits: job.waits } : {}),
      url: await this.pageOf(projectId, job.id, sessionRef?.roomId),
      skipped: skipped ?? [],
    };
  }

  /**
   * A job's page in Lore (#Q6825), as `AgentRunService` answers it.
   */
  protected async pageOf(
    projectId: number,
    jobId: string,
    roomId?: string,
  ): Promise<string> {
    const projectUrl = this.registry.projectUrlOf(
      await this.projects.getById(projectId),
    );
    return roomId
      ? `${projectUrl}/sessions/${roomId}`
      : `${projectUrl}/jobs/${jobId}`;
  }

  /**
   * Refuses a run that takes an option needing a confirmation without it, or
   * that its starter's rank does not allow (#Q6102): here, before a host is
   * asked. A run that continues a job keeps the options that job was
   * confirmed with, and its starter still needs the permissions.
   */
  protected assertConfirmed(
    prompt: Pick<PromptResource, "name" | "args" | "pipeline">,
    args: PromptJobArg[],
    kept: Record<string, string>,
    body: Pick<PromptRunBody, "confirm">,
    cause: PromptJobCause,
    permissions: string[] | undefined,
  ): void {
    const taken = PromptRunService.confirmedOf(prompt, args);
    const item = args.find((it) => it.type !== "choice");
    const named = taken.map((it) => `${it.name}=${it.value}`).join(", ");
    // A release is known by its tag, which is its value here.
    const subject =
      item?.reference ??
      (item?.type === "release" ? item.value : item?.title) ??
      item?.value;
    const what = `${named}${subject ? ` on ${subject}` : ""}`;
    if (taken.length && !["hand", "continuation"].includes(cause.kind)) {
      throw new BadRequestError(
        `A triggered run of ${prompt.name} cannot take ${named}: it needs a member's confirmation`,
      );
    }
    const needed = [
      ...(prompt.pipeline ? ["ci:run"] : []),
      ...(taken.length && prompt.args.some((it) => it.type === "release")
        ? ["release:manage"]
        : []),
    ];
    for (const permission of needed) {
      if (!this.security.grants(permissions, permission)) {
        throw new ForbiddenError(
          `A run of ${prompt.name}${taken.length ? ` with ${named}` : ""} needs the ${permission} permission`,
        );
      }
    }
    if (
      body.confirm !== true &&
      taken.some((it) => kept[it.name] !== it.value)
    ) {
      throw new BadRequestError(
        `${prompt.name} with ${what} needs a confirmation: run it again with confirm`,
      );
    }
  }

  /**
   * The args of a run that took an option needing a confirmation.
   */
  public static confirmedOf(
    prompt: Pick<PromptResource, "args">,
    args: PromptJobArg[],
  ): PromptJobArg[] {
    return args.filter((it) =>
      prompt.args
        .find((arg) => arg.name === it.name)
        ?.confirm?.includes(it.value),
    );
  }

  /**
   * What the run's key may start and may not do (#Q6102), read from the
   * prompt once, so an edit of it changes no running job.
   */
  public static scopeOf(
    prompt: Pick<PromptResource, "args" | "pipeline">,
    args: PromptJobArg[],
  ): Pick<AgentJobRequest, "pipeline" | "rehearsal"> {
    const confirmed = new Set(
      PromptRunService.confirmedOf(prompt, args).map((it) => it.name),
    );
    const guarded = prompt.args.filter((arg) => arg.confirm?.length);
    return {
      ...(prompt.pipeline
        ? {
            pipeline: {
              slug: prompt.pipeline,
              inputs: Object.fromEntries(args.map((it) => [it.name, it.value])),
              unconfirmed: guarded
                .map((arg) => arg.name)
                .filter((name) => !confirmed.has(name)),
            },
          }
        : {}),
      ...(guarded.length && confirmed.size === 0 ? { rehearsal: true } : {}),
    };
  }

  /**
   * Another agent account a triggered run may take when its own is out of
   * credit (#Q5162): one the project may use, of the same agent CLI, not
   * out of credit and not rate limited. Undefined when there is none.
   */
  protected async otherAccount(
    projectId: number,
    accountId: string,
    agent: string,
  ): Promise<string | undefined> {
    for (const { account } of await this.agentAccounts.usable(projectId)) {
      if (account.id === accountId || account.agent !== agent) continue;
      if (await this.credit.refusal(account)) continue;
      if (await this.quota.limitedRefusal(account)) continue;
      if (await this.agentAccounts.refusalFor(projectId, account)) continue;
      return account.name;
    }
    return undefined;
  }

  /**
   * A prompt's text as a SHA-256 hex digest (#Q4435): what tells two runs
   * of the same words from two runs of an edited prompt.
   */
  public async hashOf(text: string): Promise<string> {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(text),
    );
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  /**
   * The job a run continues (#Q4340): one of this project's agent jobs of
   * this prompt that ended unfinished. Its host is the run's whatever the
   * request names, since its workspace is there.
   */
  protected async continuable(
    projectId: number,
    name: string,
    body: PromptRunBody,
  ): Promise<HostJob> {
    const previous = await this.jobs.findOne({
      where: { id: { eq: body.continue as string } },
    });
    if (!previous || previous.projectId !== projectId) {
      throw new BadRequestError(`No job ${body.continue} in this project`);
    }
    if (previous.kind !== "agent" || previous.prompt !== name) {
      throw new BadRequestError(
        `Job ${previous.id} is not a run of ${name}: only a run of the same prompt continues it`,
      );
    }
    const canContinue =
      PromptRunService.CONTINUABLE.includes(previous.status) ||
      (body.allowSucceeded === true && previous.status === "succeeded");
    if (!canContinue) {
      throw new BadRequestError(
        `Job ${previous.id} ${previous.status === "succeeded" ? "succeeded" : "has not ended"}: only a job that failed, timed out or was cancelled is continued, run the prompt afresh instead`,
      );
    }
    return previous;
  }

  /**
   * What a continued run takes from the job it continues: its workspace,
   * its write branch with Bay told to reuse the worktree it kept, and its
   * agent session, resumed when the job's log shows the agent reported it
   * (a job that failed before its agent started has none to resume).
   *
   * With `freshSession: true` (#Q4982, context-size auto-restart), the
   * workspace and git write branch are reused while the agent session is left
   * unset so a fresh conversation starts instead of overflowing again.
   */
  public async resumeOf(
    previous: HostJob,
    source: NonNullable<AgentJobRequest["source"]>,
    options: { freshSession?: boolean } = {},
  ): Promise<Pick<AgentJobRequest, "workspace" | "source" | "session">> {
    const kept = previous.input.source;
    const out: Pick<AgentJobRequest, "workspace" | "source" | "session"> = {};
    if (previous.input.workspace) out.workspace = previous.input.workspace;
    if (source.mode === "write" && kept?.mode === "write" && kept.branch) {
      out.source = { ...source, branch: kept.branch, resume: true };
    }
    if (options.freshSession) return out;
    const session = previous.input.session;
    if (session) {
      const stdout = await this.hostJobs
        .text(previous.id, "stdout")
        .catch(() => "");
      const started = AgentTranscript.parse(
        stdout,
        previous.input.agent,
      ).entries.some((entry) => entry.kind === "session");
      if (started) out.session = { id: session.id, resume: true };
    }
    return out;
  }

  /**
   * Prepends a continuation note right after the preamble marker (if present)
   * so `AgentRunPreamble.place` still expands the marker at the top (#Q4982).
   */
  public static withContinuationNote(promptText: string, note: string): string {
    const trimmed = note.trim();
    if (!trimmed) return promptText;
    if (promptText.startsWith(AgentRunPreamble.MARKER)) {
      const rest = promptText
        .slice(AgentRunPreamble.MARKER.length)
        .replace(/^\n+/, "");
      return [AgentRunPreamble.MARKER, "", trimmed, "", rest].join("\n");
    }
    return [trimmed, "", promptText].join("\n");
  }

  /**
   * A model as a run sends it (#Q4504): a family alias of `AGENT_MODELS`
   * resolved to the family's latest id, for the run's agent or, with none
   * named, any; an id or an unknown name as given.
   */
  /**
   * The prompt with a bot's playbook (#E240) placed right after the
   * preamble's marker, or in front when the prompt has none. No playbook,
   * the prompt unchanged.
   */
  public static withPlaybook(prompt: string, playbook?: string): string {
    const text = playbook?.trim();
    if (!text) return prompt;
    const block = `<persona-and-playbook>\n${text}\n</persona-and-playbook>`;
    const marker = AgentRunPreamble.MARKER;
    return prompt.includes(marker)
      ? prompt.replace(marker, () => `${marker}\n\n${block}`)
      : `${block}\n\n${prompt}`;
  }

  public static modelOf(
    agent: string | undefined,
    model: string | undefined,
    hostModels?: HostJobToolModel[],
  ): string | undefined {
    if (!model) return undefined;
    if (hostModels?.some((it) => it.id === model)) return model;
    const lists = agent
      ? [AGENT_MODELS[agent] ?? []]
      : Object.values(AGENT_MODELS);
    for (const list of lists) {
      const hit = list.find((it) => it.alias === model);
      if (hit) return hit.model;
    }
    return model;
  }

  /**
   * The arg values as two runs are compared: sorted `name=value` pairs.
   * Static, since a job's end compares its own args the same way.
   */
  public static keyOf(list: PromptJobArg[] | undefined | null): string {
    return JSON.stringify(
      (list ?? [])
        .map((it) => `${it.name}=${it.value}`)
        .sort((a, b) => a.localeCompare(b)),
    );
  }

  /**
   * The project's queued or running job of this prompt with these arg
   * values, if any.
   */
  public async activeJob(
    projectId: number,
    name: string,
    key: string,
  ): Promise<HostJob | undefined> {
    const running = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        prompt: { eq: name },
        status: { inArray: ["queued", "running"] },
      },
    });
    return running.find((job) => PromptRunService.keyOf(job.args) === key);
  }

  /**
   * The run that waits behind the active one: one per prompt and arg values,
   * so a run asked for while one already waits adds nothing.
   */
  protected async enqueue(
    projectId: number,
    user: UserAccountToken,
    name: string,
    body: PromptRunBody,
    key: string,
    cause: PromptJobCause,
    startedByJobId: string | undefined,
  ): Promise<void> {
    const where = {
      projectId: { eq: projectId },
      prompt: { eq: name },
      key: { eq: key },
    };
    if (await this.queue.findOne({ where })) return;
    try {
      await this.queue.create({
        projectId,
        prompt: name,
        key,
        ...(body.args ? { args: body.args } : {}),
        ...(body.host ? { host: body.host } : {}),
        ...(body.agentAccount ? { agentAccount: body.agentAccount } : {}),
        ...(body.agent ? { agent: body.agent } : {}),
        ...(body.model ? { model: body.model } : {}),
        userId: user.id,
        cause,
        ...(startedByJobId ? { startedByJobId } : {}),
      });
    } catch (error) {
      // Two asked at once: the unique index kept the first, which is enough.
      if (!(await this.queue.findOne({ where }))) throw error;
    }
  }

  /**
   * Takes the run waiting for these arg values, if one does: whoever gets
   * it starts it. Answers nothing when another caller took it first.
   */
  public async take(
    projectId: number,
    name: string,
    key: string,
  ): Promise<PromptQueueEntry | undefined> {
    const entry = await this.queue.findOne({
      where: {
        projectId: { eq: projectId },
        prompt: { eq: name },
        key: { eq: key },
      },
    });
    if (!entry) return undefined;
    const taken = await this.queue.deleteMany({ id: { eq: entry.id } });
    return taken.length ? entry : undefined;
  }
}
/**
 * A run's request: a value per arg, and where it runs. No source and no
 * ref: those are the prompt's.
 */
export interface PromptRunBody {
  args?: Record<string, string>;
  host?: string;
  /**
   * The agent account, by name (#Q4636): absent, the prompt's or the default.
   */
  agentAccount?: string;
  /**
   * Explicit host-login agent id (#Q4879): mutually exclusive with
   * `agentAccount`.
   */
  agent?: string;
  model?: string;
  /**
   * The member's confirmation of an option that needs one (#Q6102).
   */
  confirm?: boolean;
  /**
   * The job this run continues (#Q4340): one of the prompt's runs that
   * failed, timed out or was cancelled. Its args stand when none are given.
   */
  continue?: string;
  /**
   * When continuing a job, keep its workspace and git write branch while
   * starting a brand-new agent session instead of resuming the prior
   * conversation (#Q4982).
   */
  freshSession?: boolean;
  /**
   * Optional continuation note prepended to the prompt right after the
   * preamble marker (#Q4982).
   */
  continuationNote?: string;
  /**
   * Allow continuing a `succeeded` job (used by reply-to-resume in `Job`
   * Agent Sessions, #E236 Review Decision 4).
   */
  allowSucceeded?: boolean;
  /**
   * Existing user message id when a `Job` session reply already persisted the
   * message before triggering continuation (#E236, #Q5598).
   */
  replyMessageId?: string;
}

/**
 * What a run answers: the job it started, or, for a prompt whose concurrency
 * is `queue`, the running job it waits behind.
 */
export interface PromptRunOutcome {
  jobId?: string;
  /**
   * The page of the job it started, its session's when it has one, or of the
   * running job it waits behind. A bare path when Lore does not know its own
   * address.
   */
  url?: string;
  /**
   * Linked `Job` Agent Session room id (`chat_rooms.id`, #E236, #Q5597).
   */
  roomId?: string;
  queuedBehind?: string;
  /**
   * The machine that has the job, by slug, or why it still waits for one
   * (#E274).
   */
  machine?: string;
  waits?: string;
  /**
   * Why the run waits (#Q5162): its account is out of credit and the
   * project has no other one. It starts once the account works again.
   */
  heldFor?: string;
  skipped: number[];
}
