import { createHash } from "node:crypto";

import { $hook, $inject, Alepha } from "alepha";
import { ApiKeyService } from "alepha/api/keys";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { McpToolShortCircuitSignal } from "alepha/mcp";
import { $repository } from "alepha/orm";
import {
  ResourceGateMemoProvider,
  type UserAccountToken,
} from "alepha/security";
import { ForbiddenError } from "alepha/server";

import { type JobKey, jobKeys } from "../entities/jobKeys.ts";
import { projects } from "../entities/projects.ts";
import { ChatToolPolicy } from "../schemas/ChatToolPolicy.ts";
import { LorePermissions } from "../security/LorePermissions.ts";
import {
  HostJobs,
  type HostJobKeyScope,
  type HostJobSummary,
} from "./HostJobs.ts";
import { HostJobStateService } from "./HostJobStateService.ts";
import { McpProjectScope } from "./McpProjectScope.ts";

/**
 * Job keys (#Q3995): the one credential a host job holds, minted when its
 * machine pulls the spec, revoked when the job ends.
 *
 * A job key is a framework API key (`ak_lorejob_...`) owned by the member who
 * started the job, so their rank bounds it, plus a `job_keys` row of pins
 * checked here, server side, whatever the prompt asked for:
 *
 * - **where it may be used**: Lore's MCP, nothing else (#Q4222). An
 *   `ak_lorejob_` credential on any other route, `/api` and git included, is
 *   refused before it is resolved. Bay hands it to the agent in its MCP
 *   configuration only;
 * - **one project**: the MCP run is pinned to it (`McpProjectScope`), so a
 *   tool resolving any other project throws;
 * - optionally **one quest**, **a set of feedback items**, **one epic** or
 *   **one error**, for the tools that name one. Any other tool the owner's rank allows is
 *   open, within the project: there is no tool allowlist since #Q4222.
 *
 * Expires after the job's timeout plus {@link MARGIN_SECONDS}, and is
 * revoked on every terminal status. A run key (`ak_lorerun_`, #Q5852) is a
 * row of the same table, revoked with it: see `RunKeyService`. Its owner never gets the framework's
 * "API key expires soon" notice for it: there is nothing to rotate.
 */
export class JobKeyService {
  /**
   * The prefix every job key's token carries: what the route guard reads
   * before any key is resolved. It begins with `ak`, the prefix the
   * framework's key resolver reads, and fits the key's 10-character
   * `tokenPrefix` column.
   */
  public static readonly PREFIX = "ak_lorejob";

  /**
   * What a key outlives its job's timeout by: the spec pull and a final MCP
   * call after the deadline.
   */
  public static readonly MARGIN_SECONDS = 900;

  /**
   * The tools a pinned quest constrains, and those it leaves to the project
   * pin: a list or a create names no quest.
   */
  /**
   * The quest tools an epic pin holds to the epic's own quests (#Q4214).
   * `quest_list` stays project wide: the review reads the epic's quests
   * with it, and a list writes nothing.
   */
  public static readonly EPIC_QUEST_TOOLS = new Set([
    "quest_get",
    "quest_update",
    "quest_objective_set",
  ]);

  /**
   * The creates an epic pin files under the epic, by `epic_number`.
   */
  public static readonly EPIC_CREATE_TOOLS = new Set([
    "quest_create",
    "folio_create",
  ]);

  /**
   * The error tools an error pin holds to its error (#Q4471), by their
   * `error_id`. `error_list` stays project wide: it names none, and lists
   * what the key's owner may read anyway.
   */
  public static readonly ERROR_TOOLS = new Set([
    "error_get",
    "error_comment_add",
    "error_resolve",
    "error_reopen",
    "error_forward",
  ]);

  /**
   * What a dry run's key may do (#Q6102), under its owner's rank: read
   * everything a member reads, file quests and folios, and start the
   * pipeline its prompt names, which is told it is a dry run. Listed rather
   * than subtracted, so a permission added later stays out until named here.
   */
  public static readonly REHEARSAL_PERMISSIONS = [
    ...LorePermissions.MEMBER_DEFAULT.filter((it) => it.endsWith(":read")),
    "quest:create",
    "quest:update",
    "folio:write",
    "ci:run",
  ];

  public static readonly UNPINNED_TOOLS = new Set([
    "quest_list",
    "quest_create",
    "quest_tags",
    "feedback_list",
  ]);

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly rows = $repository(jobKeys);
  protected readonly memo = $inject(ResourceGateMemoProvider);
  protected readonly projects = $repository(projects);
  protected readonly users = $repository(users);
  protected readonly apiKeys = $inject(ApiKeyService);
  protected readonly port = $inject(HostJobs);
  protected readonly mcp = $inject(McpProjectScope);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Whether a quest belongs to an epic: Plan's, registered here, since the
   * quests are its entity. Absent, an epic pin refuses every quest tool it
   * constrains.
   */
  protected epicMembership?: EpicMembership;

  /**
   * Context key holding the chat job key's current MCP tool call (#Q5093,
   * was the one-shot approval grant of #Q4896). Seeded per `/mcp` request
   * and cleared on `mcp:tool:call:end`.
   */
  public static readonly CHAT_CALL_KEY = "lore.mcp.chatCall";

  /**
   * The outside text no member trusted (#Q4287): Plan's, registered here,
   * since feedback and quests are its entities. Absent, nothing is hidden.
   */
  protected outsideText?: OutsideTextSource;

  /**
   * Chat confirmation-card gate (#Q4896): `@lore/chat`'s `ChatPendingCallService`
   * registers here so `JobKeyService` holds risky writes server-side without
   * importing `@lore/chat`.
   */
  protected chatApprovalGate?: ChatToolApprovalGate;

  /**
   * Where a credential answered to a chat bot is handed over (#Q5896):
   * `@lore/chat`'s `ChatCredentials`, which hides it in the room.
   */
  protected chatCredentialSink?: ChatCredentialSink;

  constructor() {
    this.port.registerKeyIssuer({
      mint: (job, scope) => this.mint(job, scope),
      revoke: (jobId) => this.revoke(jobId),
    });
  }

  /**
   * Registers Plan's quest-in-epic lookup (#Q4214).
   */
  public registerEpicMembership(lookup: EpicMembership): void {
    this.epicMembership = lookup;
  }

  /**
   * Registers Plan's reader of untrusted feedback and the quests born of it
   * (#Q4287).
   */
  public registerOutsideText(source: OutsideTextSource): void {
    this.outsideText = source;
  }

  /**
   * Registers `@lore/chat`'s confirmation-card gate for a chat's destructive
   * calls (#Q4896, #Q5093).
   */
  public registerChatApprovalGate(gate: ChatToolApprovalGate): void {
    this.chatApprovalGate = gate;
  }

  /**
   * Registers `@lore/chat`'s keeper of the credentials its bots were
   * answered (#Q5896).
   */
  public registerChatCredentialSink(sink: ChatCredentialSink): void {
    this.chatCredentialSink = sink;
  }

  /**
   * Called by every MCP tool whose answer carries a credential, before it
   * answers (#Q5896): a chat bot reads the value, and the room it writes in
   * never shows it, neither in its messages nor in its tool trace. Nothing
   * happens for any other caller.
   */
  public async answersCredential(
    ...values: (string | undefined)[]
  ): Promise<void> {
    const call = this.chatCall();
    if (!call || !this.chatCredentialSink) return;
    const given = values.filter((it): it is string => !!it);
    if (given.length === 0) return;
    await this.chatCredentialSink.hold(call.sessionId, given);
  }

  /**
   * The MCP tool call a chat job key is making now, past every check of
   * {@link onToolCall}, or `undefined` outside one (#Q5093). A bot is
   * trusted to start what a member could (a prompt run, a workflow, Land the
   * PR) under the member's own rights; the services that refuse every other
   * job key read this to tell the chat's call apart.
   */
  public chatCall(): ChatToolCall | undefined {
    return this.alepha.context.get<{ call?: ChatToolCall }>(
      JobKeyService.CHAT_CALL_KEY,
    )?.call;
  }

  /**
   * Whether the current MCP call is `key`'s own, made from a chat, whatever
   * the tool (#Q5896): a chat bot may call every MCP tool its member's rank
   * allows, so a guard that refuses a job key lets this one through. `key`
   * is the caller's job key, as the reader resolved it.
   */
  public isChatCall(
    key: Pick<JobKey, "chatSessionId" | "userId"> | undefined,
  ): boolean {
    const call = this.chatCall();
    if (!call || !key?.chatSessionId) return false;
    return call.sessionId === key.chatSessionId && call.userId === key.userId;
  }

  /**
   * Whether the current MCP call is a chat job key's call to one of `tools`
   * (#Q5093): `key` is the caller's job key, as the reader resolved it.
   */
  public isChatCallTo(
    key: Pick<JobKey, "chatSessionId" | "userId"> | undefined,
    tools: Iterable<string>,
  ): boolean {
    const tool = this.chatCall()?.tool;
    return !!tool && this.isChatCall(key) && new Set(tools).has(tool);
  }

  /**
   * Whether a key is a bot's: a project bot's chat (`chatAgentId`) or a
   * built-in's chat or job (`bot`). A CI job's key names none.
   */
  public static isBot(
    key: Pick<JobKey, "chatAgentId" | "bot"> | undefined,
  ): boolean {
    return !!key && !!(key.chatAgentId || key.bot);
  }

  /**
   * Computes the canonical SHA-256 hex digest of MCP tool arguments (#Q4896).
   */
  public static argumentsHash(args: Record<string, unknown>): string {
    return createHash("sha256")
      .update(ChatToolPolicy.canonicalJson(args))
      .digest("hex");
  }

  /**
   * The job key the current MCP call authenticated with, or undefined for a
   * member's own session or API key.
   */
  public async current(): Promise<JobKey | undefined> {
    const request = this.alepha.store.get("alepha.http.request") as
      | { user?: UserAccountToken }
      | undefined;
    return this.scopeOf(request?.user);
  }

  /**
   * What a job key may not read in a project (#Q4287): the untrusted
   * feedback items no member trusted and the quests born of one nobody
   * confirmed, by number. Undefined for a member's own session or key, so a
   * read stays as it was for them. Every MCP read that carries their text
   * leaves them out with it, whatever the prompt asked.
   */
  public async hiddenFor(projectId: number): Promise<OutsideText | undefined> {
    if (!this.outsideText || !(await this.current())) return undefined;
    return this.outsideText.hidden(projectId);
  }

  /**
   * Whether one of `hidden`'s items is what a row names: its kind
   * (`quest`, `feedback`) and number, or a link to its page.
   */
  public static names(
    hidden: OutsideText,
    row: { kind?: string; number?: unknown; href?: string },
  ): boolean {
    const number = Number(row.number);
    if (row.kind === "quest" && hidden.quests.has(number)) return true;
    if (row.kind === "feedback" && hidden.feedback.has(number)) return true;
    const href = row.href ?? "";
    if (!href.includes(`/${hidden.slug}/`)) return false;
    const quest = /\/quests\/(\d+)/.exec(href);
    if (quest && hidden.quests.has(Number(quest[1]))) return true;
    const item = /feedback(?:=|\/)(\d+)/.exec(href);
    return !!item && hidden.feedback.has(Number(item[1]));
  }

  /**
   * Mints a key for a job and answers its token, once. A second mint for
   * the same job (a redelivered spec pull) revokes the first, and leaves the
   * job's run key alone (#Q5852).
   */
  public async mint(
    job: HostJobSummary,
    scope: HostJobKeyScope,
  ): Promise<string> {
    await this.revoke(job.id, "job");
    const userId = job.startedBy ?? (await this.ownerOf(job.projectId));
    const owner = await this.users.findOne({ where: { id: { eq: userId } } });
    const roles = (owner as { roles?: string[] } | undefined)?.roles ?? [
      "user",
    ];
    const expiresAt = new Date(
      this.dateTime.nowMillis() +
        (job.input.timeoutSeconds + JobKeyService.MARGIN_SECONDS) * 1000,
    );
    const { apiKey, token } = await this.apiKeys.create({
      userId,
      name: `job ${job.id}`,
      description: `Host job ${job.id} (${job.kind}${job.input.agent ? `, ${job.input.agent}` : ""})`,
      roles: scope.rehearsal && roles.length === 0 ? ["user"] : roles,
      // A dry run's key is scoped, any other bounded by its owner's rank.
      ...(scope.rehearsal
        ? { permissions: JobKeyService.REHEARSAL_PERMISSIONS }
        : {}),
      expiresAt,
      prefix: JobKeyService.PREFIX,
      // It lives for one job and is revoked when the job ends: no notice
      // asks its owner to rotate it (#Q4578).
      expiryNotice: false,
    });
    await this.rows.create({
      apiKeyId: apiKey.id,
      jobId: job.id,
      projectId: job.projectId,
      userId,
      questNumber: scope.questId,
      feedbackNumber: scope.feedbackId,
      feedbackNumbers: scope.feedbackIds,
      epicNumber: scope.epicId,
      errorId: scope.errorId,
      chatRoomId: scope.chatRoomId,
      chatSessionId: scope.chatSessionId,
      chatAgentId: scope.chatAgentId,
      ...(job.bot ? { bot: job.bot } : {}),
      allowedTools: scope.allowedTools?.length ? scope.allowedTools : undefined,
      expiresAt: expiresAt.toISOString(),
    });
    return token;
  }

  /**
   * Revokes every live key of a job, its run key included (#Q5852), or only
   * those of one `kind`: `job` is every row that is not a run key's.
   */
  public async revoke(jobId: string, kind?: "job" | "run"): Promise<void> {
    const live = await this.rows.findMany({
      where: { jobId: { eq: jobId }, revokedAt: { isNull: true } },
    });
    for (const row of live) {
      if (kind && (row.kind ?? "job") !== kind) continue;
      await this.apiKeys.revoke(row.apiKeyId, row.userId).catch((error) => {
        this.log.warn("A job key's api key could not be revoked", {
          jobId,
          error,
        });
      });
      await this.rows.updateById(row.id, {
        revokedAt: new Date(this.dateTime.nowMillis()).toISOString(),
      });
    }
  }

  /**
   * The pipeline a job key's run may start (#Q6102), from its job: undefined
   * for a run whose prompt names none.
   */
  public async pipelineOf(
    key: Pick<JobKey, "jobId">,
  ): Promise<HostJobKeyScope["pipeline"]> {
    return (await this.port.get(key.jobId))?.input.key?.pipeline;
  }

  /**
   * The pins of the job key a caller authenticated with, or undefined when
   * the caller holds no job key. A revoked or expired pin row is answered
   * too: the api key behind it is refused already, and a caller holding one
   * is still a job key, never a member.
   */
  public async scopeOf(
    user: UserAccountToken | undefined,
  ): Promise<JobKey | undefined> {
    const credential = (user as { credential?: { type?: string; id?: string } })
      ?.credential;
    if (credential?.type !== "api-key" || !credential.id) {
      return undefined;
    }
    return this.memo.resolve(`lore:jobKeyScope:${credential.id}`, () =>
      this.rows.findOne({ where: { apiKeyId: { eq: credential.id } } }),
    );
  }

  /**
   * A job key is for MCP, nothing else: refused on any other route, `/api`
   * and git included, before it is even resolved, by its token's prefix.
   */
  protected readonly onRequest = $hook({
    on: "server:request:before",
    priority: "first",
    handler: ({ request }) => {
      const path = request.url.pathname;
      if (path === "/mcp" || path.startsWith("/mcp/")) {
        this.alepha.context.set<{ call?: ChatToolCall }>(
          JobKeyService.CHAT_CALL_KEY,
          {},
        );
        return;
      }
      const token = this.tokenOf(
        (request.headers as Record<string, string | undefined>).authorization,
      );
      if (!token?.startsWith(`${JobKeyService.PREFIX}_`)) {
        return;
      }
      throw new ForbiddenError("A job key reaches Lore's MCP only");
    },
  });

  /**
   * Filters `tools/list` per caller (#Q4895): a chat job key sees only the
   * tools permitted by `ChatToolPolicy` and `allowedTools`; non-chat callers
   * never see `card_show` (#E249). `memory_update` is every bot's, in a chat
   * or a job, and nobody else's (#Q5993). `onToolCall` remains the
   * authoritative guard.
   */
  protected readonly onToolsList = $hook({
    on: "mcp:tool:list:before",
    handler: async (payload) => {
      const request = this.alepha.store.get("alepha.http.request") as
        | { user?: UserAccountToken }
        | undefined;
      const user =
        request?.user ??
        (payload.context?.data as UserAccountToken | undefined);
      const key = await this.scopeOf(user);
      if (key?.chatSessionId) {
        payload.tools = payload.tools.filter((tool) =>
          ChatToolPolicy.isAllowed(tool.name, {
            allowedTools: key.allowedTools,
            hasMemory: JobKeyService.isBot(key),
          }),
        );
        return;
      }
      payload.tools = payload.tools.filter(
        (tool) =>
          (tool.name !== ChatToolPolicy.MEMORY_TOOL ||
            JobKeyService.isBot(key)) &&
          // A card goes under a chat answer, which no other caller has (#E249).
          tool.name !== ChatToolPolicy.CARD_TOOL &&
          // A job-mode bot's declared tools (#E240) narrow its job's list.
          (!key?.allowedTools?.length ||
            tool.name === ChatToolPolicy.ATTACHMENT_TOOL ||
            tool.name === ChatToolPolicy.MEMORY_TOOL ||
            key.allowedTools.includes(tool.name)),
      );
    },
  });

  /**
   * Every MCP call made with a job key: the run pinned to the key's project,
   * a pinned quest, feedback item, epic or error the only one named, and a
   * chat's destructive call held until the member approves it on a card
   * (#Q4896). Nothing else in a chat asks (#Q5093): bots are trusted.
   */
  protected readonly onToolCall = $hook({
    on: "mcp:tool:call:begin",
    handler: async ({ name, args, context, annotations }) => {
      const holder = this.alepha.context.get<{ call?: ChatToolCall }>(
        JobKeyService.CHAT_CALL_KEY,
      );
      if (holder) {
        holder.call = undefined;
      }
      const request = this.alepha.store.get("alepha.http.request") as
        | { user?: UserAccountToken }
        | undefined;
      const user =
        request?.user ?? (context?.data as UserAccountToken | undefined);
      const key = await this.scopeOf(user);
      if (!key) return;
      this.check(key, name, args);
      await this.checkEpicQuest(key, name, args);
      await this.checkOutsideText(key, name, args);

      // Whether the member approved this call on a card (#Q5828).
      let confirmed = false;
      if (
        key.chatSessionId &&
        ChatToolPolicy.needsConfirmation(
          name,
          annotations,
          await this.jobStatusFor(name, args),
          args,
        )
      ) {
        if (!this.chatApprovalGate) {
          // Worded by what the tool does (#Q5828): a cancel stops a job.
          const does = ChatToolPolicy.CONFIRM_WHEN_RUNNING.has(name)
            ? "stops a running job"
            : "deletes for good";
          throw new ForbiddenError(
            `Tool '${name}' ${does} and needs a member's confirmation, which is unavailable`,
          );
        }
        const argumentsHash = JobKeyService.argumentsHash(args);
        const verdict = await this.chatApprovalGate.checkOrHold({
          key,
          tool: name,
          args,
          argumentsHash,
        });
        if (verdict.kind === "held") {
          throw new McpToolShortCircuitSignal({
            result: {
              content: [{ type: "text", text: verdict.message }],
            },
          });
        }
        confirmed = true;
      }

      if (key.chatSessionId && holder) {
        holder.call = {
          sessionId: key.chatSessionId,
          userId: key.userId,
          tool: name,
          confirmed,
        };
      }

      // A bot files feedback into another project as the member, the
      // reporter's own gate deciding (#Q4631, #Q5093): the one call a chat
      // key makes outside its room's project.
      if (!(key.chatSessionId && name === "feedback_submit")) {
        this.mcp.pin(key.projectId);
      }
    },
  });

  /**
   * The status of the job a tool of {@link ChatToolPolicy.CONFIRM_WHEN_RUNNING}
   * names by `id` (#Q5795), read only for those tools; undefined when the
   * tool is another or the job does not exist (the tool answers that itself).
   */
  protected async jobStatusFor(
    name: string,
    args: Record<string, unknown>,
  ): Promise<string | undefined> {
    if (!ChatToolPolicy.CONFIRM_WHEN_RUNNING.has(name)) return undefined;
    if (typeof args.id !== "string") return undefined;
    const job = await this.port.get(args.id);
    // One its machine has not picked up has not started (#Q6536).
    return job && HostJobStateService.awaitsMachine(job)
      ? "queued"
      : job?.status;
  }

  protected readonly onToolEnd = $hook({
    on: "mcp:tool:call:end",
    handler: () => {
      const holder = this.alepha.context.get<{ call?: ChatToolCall }>(
        JobKeyService.CHAT_CALL_KEY,
      );
      if (holder) {
        holder.call = undefined;
      }
    },
  });

  /**
   * Refuses a call a key does not allow. Public for the specs.
   */
  public check(key: JobKey, name: string, args: Record<string, unknown>) {
    if (key.revokedAt) {
      throw new ForbiddenError("This job key is revoked");
    }
    if (name === ChatToolPolicy.MEMORY_TOOL && !JobKeyService.isBot(key)) {
      throw new ForbiddenError(
        "memory_update is a bot's own: this job runs as no bot",
      );
    }
    if (key.chatSessionId) {
      if (
        key.allowedTools?.length &&
        name !== ChatToolPolicy.MEMORY_TOOL &&
        name !== ChatToolPolicy.ATTACHMENT_TOOL &&
        name !== ChatToolPolicy.CARD_TOOL &&
        !key.allowedTools.includes(name)
      ) {
        throw new ForbiddenError(`Tool '${name}' is not enabled for this bot`);
      }
    } else if (name === ChatToolPolicy.CARD_TOOL) {
      // A card goes under a chat answer, which no other job has (#E249).
      throw new ForbiddenError("card_show is only available in a chat session");
    } else if (
      key.allowedTools?.length &&
      name !== ChatToolPolicy.ATTACHMENT_TOOL &&
      name !== ChatToolPolicy.MEMORY_TOOL &&
      !key.allowedTools.includes(name)
    ) {
      // A job-mode bot's declared tools (#E240) bound its job's key too.
      throw new ForbiddenError(`Tool '${name}' is not enabled for this bot`);
    }
    const named = this.numberOf(args);
    if (
      key.questNumber !== undefined &&
      key.questNumber !== null &&
      name.startsWith("quest_") &&
      !JobKeyService.UNPINNED_TOOLS.has(name) &&
      named !== key.questNumber
    ) {
      throw new ForbiddenError(
        `This job key reaches quest ${key.questNumber} only`,
      );
    }
    const pinned = this.feedbackPins(key);
    if (
      pinned &&
      name.startsWith("feedback_") &&
      !JobKeyService.UNPINNED_TOOLS.has(name) &&
      (named === undefined || !pinned.includes(named))
    ) {
      throw new ForbiddenError(this.feedbackRefusal(pinned));
    }
    const epic = key.epicNumber ?? undefined;
    if (epic !== undefined) {
      if (name.startsWith("epic_") && named !== epic) {
        throw new ForbiddenError(`This job key reaches epic ${epic} only`);
      }
      // A finding the run will not take is a loose quest (#Q4689): to do
      // since #Q4809, tagged when it waits on a person. Only a quest under
      // no epic that the run does not take itself, never one under another
      // epic.
      const looseQuest =
        name === "quest_create" &&
        (args.epic_number === undefined || args.epic_number === null) &&
        args.accept !== true;
      if (
        JobKeyService.EPIC_CREATE_TOOLS.has(name) &&
        args.epic_number !== epic &&
        !looseQuest
      ) {
        throw new ForbiddenError(
          `This job key files under epic ${epic} only: pass epic_number ${epic}, or file a loose quest (no epic_number, no accept)`,
        );
      }
      // A quest of the epic stays in it: moving it out would take it past
      // the pin.
      if (
        name === "quest_update" &&
        args.epic_number !== undefined &&
        args.epic_number !== epic
      ) {
        throw new ForbiddenError(
          `This job key keeps quests in epic ${epic}: no epic_number but ${epic}`,
        );
      }
    }
    const error = key.errorId ?? undefined;
    if (
      error !== undefined &&
      JobKeyService.ERROR_TOOLS.has(name) &&
      args.error_id !== error
    ) {
      throw new ForbiddenError(`This job key reaches error ${error} only`);
    }
    // A quest links a feedback item by `feedback_shortId`: a pinned key
    // links only its own, or a triage could accept and file against an
    // item it was never given.
    const linked = args.feedback_shortId;
    if (
      pinned &&
      typeof linked === "number" &&
      linked !== 0 &&
      !pinned.includes(linked)
    ) {
      throw new ForbiddenError(this.feedbackRefusal(pinned));
    }
  }

  /**
   * An epic pin's quest writes and reads reach the epic's own quests only
   * (#Q4214): a lookup, since a call names the quest and not its epic. A
   * quest the review filed under the epic a moment ago passes, since it is
   * read at the call. Public for the specs.
   */
  public async checkEpicQuest(
    key: JobKey,
    name: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    const epic = key.epicNumber ?? undefined;
    if (epic === undefined || !JobKeyService.EPIC_QUEST_TOOLS.has(name)) {
      return;
    }
    const quest = {
      shortId: typeof args.shortId === "number" ? args.shortId : undefined,
      id: typeof args.id === "number" ? args.id : undefined,
    };
    const inEpic =
      (quest.shortId !== undefined || quest.id !== undefined) &&
      this.epicMembership !== undefined &&
      (await this.epicMembership(key.projectId, epic, quest));
    if (!inEpic) {
      throw new ForbiddenError(
        `This job key reaches the quests of epic ${epic} only`,
      );
    }
  }

  /**
   * A tool naming an untrusted feedback item no member trusted, or a quest
   * born of one nobody confirmed, is refused under a job key, pinned or not
   * (#Q4287). The refusal names the item and what lets it through.
   */
  public async checkOutsideText(
    key: JobKey,
    name: string,
    args: Record<string, unknown>,
  ): Promise<void> {
    if (!this.outsideText) return;
    const refusal = await this.outsideText.refuse(key.projectId, name, args);
    if (refusal) throw new ForbiddenError(refusal);
  }

  /**
   * The feedback items a key is pinned to, or undefined when it is not.
   */
  protected feedbackPins(key: JobKey): number[] | undefined {
    if (key.feedbackNumbers?.length) return key.feedbackNumbers;
    if (key.feedbackNumber !== undefined && key.feedbackNumber !== null) {
      return [key.feedbackNumber];
    }
    return undefined;
  }

  protected feedbackRefusal(pinned: number[]): string {
    return pinned.length === 1
      ? `This job key reaches feedback ${pinned[0]} only`
      : `This job key reaches feedback ${pinned.join(", ")} only`;
  }

  /**
   * The per-project number a call names, by the parameter MCP tools use.
   */
  protected numberOf(args: Record<string, unknown>): number | undefined {
    const value = args.shortId ?? args.number;
    return typeof value === "number" ? value : undefined;
  }

  protected tokenOf(authorization?: string): string | undefined {
    if (!authorization) return undefined;
    const bearer = /^Bearer\s+(\S+)$/i.exec(authorization);
    if (bearer?.[1]) return bearer[1];
    const basic = /^Basic\s+(\S+)$/i.exec(authorization);
    if (!basic?.[1]) return undefined;
    try {
      const decoded = atob(basic[1]);
      return decoded.slice(decoded.indexOf(":") + 1);
    } catch {
      return undefined;
    }
  }

  protected async ownerOf(projectId: number): Promise<string> {
    const project = await this.projects.getOne({
      where: { id: { eq: projectId } },
    });
    return project.createdBy;
  }
}

/**
 * Whether a quest, by its per-project number or its global id, is filed
 * under an epic of a project, by the epic's number.
 */
export type EpicMembership = (
  projectId: number,
  epicNumber: number,
  quest: { shortId?: number; id?: number },
) => Promise<boolean>;

/**
 * Plan's reader of outside text (#Q4287): what a job key may not read in a
 * project, and the refusal of a call naming one of them.
 */
export interface OutsideTextSource {
  hidden(projectId: number): Promise<OutsideText>;
  refuse(
    projectId: number,
    name: string,
    args: Record<string, unknown>,
  ): Promise<string | undefined>;
}

/**
 * The numbers a job key may not read: feedback `shortId`s and quest
 * `shortId`s.
 */
export interface OutsideText {
  feedback: Set<number>;
  quests: Set<number>;
  /**
   * The project's URL slug, to read a link to one of them.
   */
  slug: string;
}

/**
 * The MCP tool call a chat job key is making now (#Q5093): its chat session,
 * the member the key acts for, and the tool.
 */
export interface ChatToolCall {
  sessionId: string;
  userId: string;
  tool: string;
  /**
   * The member approved this very call on a confirmation card (#Q5828).
   * A call that needed none reads false: `job_cancel` then refuses a job
   * that started running since the check.
   */
  confirmed: boolean;
}

/**
 * A one-shot member approval of a destructive chat call (#Q4896), stamped
 * with the approving member and consumed atomically.
 */
export interface ChatToolApprovalGrant {
  callId: string;
  approvedBy: string;
  sessionId: string;
  tool: string;
}

/**
 * Port registered by `@lore/chat` (`ChatPendingCallService`) so `JobKeyService`
 * holds a chat's destructive calls for member confirmation and consumes
 * one-shot grants (#Q4896, #Q5093).
 */
export interface ChatToolApprovalGate {
  checkOrHold(input: {
    key: JobKey;
    tool: string;
    args: Record<string, unknown>;
    argumentsHash: string;
  }): Promise<
    | { kind: "approved"; grant: ChatToolApprovalGrant }
    | { kind: "held"; message: string }
  >;
}

/**
 * Port registered by `@lore/chat` (`ChatCredentials`): keeps the credentials
 * a tool answered in a chat session, to hide them in its room (#Q5896).
 */
export interface ChatCredentialSink {
  hold(sessionId: string, values: string[]): Promise<void>;
}
