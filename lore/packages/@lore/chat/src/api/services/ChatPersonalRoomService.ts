import { createHash, randomUUID } from "node:crypto";

import {
  BuiltinBotRegistry,
  HostJobs,
  HostJobService,
  HostJobStateService,
  JobSessions,
  LorePermissions,
  ProjectSecurityService,
  PromptRegistry,
} from "@lore/core/api";
import {
  HOST_JOB_TERMINAL,
  type HostJob,
  type HostJobStatus,
  hostJobs,
  machines,
  modelBelongsTo,
  projects,
  scratchBranchOf,
} from "@lore/core/schemas";
import { $inject, Alepha, z } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import {
  $repository,
  DatabaseProvider,
  DbConflictError,
  type PgQueryWhereOrSQL,
  type SQL,
  sql,
} from "alepha/orm";
import {
  ResourceGateMemoProvider,
  SecurityProvider,
  type UserAccountToken,
} from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { type Bot, bots } from "../entities/bots.ts";
import { chatMessages } from "../entities/chatMessages.ts";
import { chatRoomMembers } from "../entities/chatRoomMembers.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import type { AssistantSessionResource } from "../schemas/assistantSessionResourceSchema.ts";
import type { ChatSource } from "../schemas/botResourceSchema.ts";
import type { BotUnavailable } from "../schemas/botUnavailableSchema.ts";
import type { ChatMessageResource } from "../schemas/chatMessageResourceSchema.ts";
import type { ChatMessageWake } from "../schemas/chatMessageWakeSchema.ts";
import { BotEngine, type BotEngineHosts } from "./BotEngine.ts";
import { BotRunner } from "./BotRunner.ts";
import { ChatAskService } from "./ChatAskService.ts";
import { ChatAudience } from "./ChatAudience.ts";
import {
  type ChatCardAnswerReads,
  ChatCardService,
} from "./ChatCardService.ts";
import { ChatHostPreamble, type ChatPageContext } from "./ChatHostPreamble.ts";
import { ChatHostSessions } from "./ChatHostSessions.ts";
import { ChatKeptWork } from "./ChatKeptWork.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMentionParser } from "./ChatMentionParser.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";
import { ChatSessionOrderService } from "./ChatSessionOrderService.ts";
import { ChatWriteRights } from "./ChatWriteRights.ts";
import { JobSessionService } from "./JobSessionService.ts";

export interface AssistantStatusResource {
  enabled: boolean;
  allowed: boolean;
  reason?: "role";
  unavailable?: BotUnavailable;
  jobsEnabled?: boolean;
  jobsAllowed?: boolean;
}

/**
 * What a session's title is made of.
 */
export interface TitledJob extends Pick<HostJob, "prompt" | "args"> {
  input: Pick<HostJob["input"], "about">;
}

/**
 * A job as the list of sessions reads it, without its prompt or its reply.
 */
export interface ListedJob
  extends
    TitledJob,
    Pick<HostJob, "id" | "kind" | "status" | "startedAt" | "lastEventAt"> {
  idleSeconds?: number;
}

export interface AssistantConversationResource {
  id: string;
  title?: string;
  updatedAt: string;
  agent: string;
  status: "running" | "paused" | "idle";
  warm: boolean;
  pinned: boolean;
  pinnedAt?: string;
  /**
   * Where the member put it among their pinned sessions (#Q6599), from 0.
   * Absent on one they never placed: those come first, newest pin on top.
   */
  pinPosition?: number;
  jobStatus?: HostJobStatus;
  lastEventAt?: string;
  idleSeconds?: number;
  prompt?: string;
  hostJobId?: string;
}

/**
 * Which sessions {@link ChatPersonalRoomService.listConversations} answers.
 */
export interface AssistantConversationQuery {
  /**
   * One bot's: a job-mode bot's handle, or a project bot's id. Lore's when
   * absent.
   */
  agentId?: string;
  /**
   * Every bot's, `agentId` aside.
   */
  all?: boolean;
  automated?: boolean;
  before?: string;
}

export interface AssistantConversationPage {
  items: AssistantConversationResource[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface AssistantSendResult {
  roomId: string;
  message: ChatMessageResource;
  answer?: ChatMessageResource;
}

/**
 * Hidden personal chat rooms backing the in-app assistant float (#Q4898) and
 * prompt-run personal posts (#Q4900).
 *
 * Each conversation is a private `chat_rooms` row with `personalOf = userId`
 * and `agent = "lore" | agent.id`. It is excluded from `ChatRoomService.visibleRooms`
 * and Chat unread counts, and only `personalOf` may read, write, decide cards
 * or stop turns in it.
 */
export class ChatPersonalRoomService {
  /**
   * How an automated run ends when nobody needs to look at it.
   */
  protected static readonly ENDED_WELL: HostJobStatus[] = [
    "succeeded",
    "cancelled",
  ];

  /**
   * What `send` throws, as a `ConflictError`, when a wake finds a turn
   * running (#Q5803): the wake waits its turn.
   */
  public static readonly TURN_BUSY = "A turn is running in this session";

  /**
   * Who may pick a session's machine (#Q6746): who may see the machines.
   */
  public static readonly PICK_NEEDS_MACHINE_READ =
    "Picking the machine of a session requires the machine:read permission";

  public static readonly MAX_HISTORY = 50;
  public static readonly TITLE_LENGTH = 80;
  public static readonly UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  protected readonly asks = $inject(ChatAskService);
  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly jobSessionService = $inject(JobSessionService);
  protected readonly projects = $repository(projects);
  protected readonly ranks = $inject(RankService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly rooms = $repository(chatRooms);
  protected readonly members = $repository(chatRoomMembers);
  protected readonly messages = $repository(chatMessages);
  protected readonly agents = $repository(bots);
  protected readonly sessions = $repository(chatSessions);
  protected readonly keptWork = $inject(ChatKeptWork);
  protected readonly writeRights = $inject(ChatWriteRights);
  protected readonly orders = $inject(ChatSessionOrderService);
  protected readonly hostJobRows = $repository(hostJobs);
  protected readonly machineRows = $repository(machines);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly hostJobService = $inject(HostJobService);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly builtinBots = $inject(BuiltinBotRegistry);
  protected readonly prompts = $inject(PromptRegistry);
  protected readonly preamble = $inject(ChatHostPreamble);
  protected readonly roomService = $inject(ChatRoomService);
  protected readonly messageService = $inject(ChatMessageService);
  protected readonly parser = $inject(ChatMentionParser);
  protected readonly engine = $inject(BotEngine);
  protected readonly memo = $inject(ResourceGateMemoProvider);
  protected readonly hostSessions = $inject(ChatHostSessions);
  protected readonly runner = $inject(BotRunner);
  protected readonly audience = $inject(ChatAudience);
  protected readonly live = $inject(ChatLive);
  protected readonly security = $inject(SecurityProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Project-scoped assistant status (#Q4898, #E236):
   * - `enabled` / `allowed` report the interactive `Lore` assistant
   *   (requires `project:read`, a host engine, and `ai:chat`; not the `chat`
   *   capability, #Q5697).
   * - `unavailable` says why no engine answers, to a member who may chat
   *   (#Q6607): the Bots page lists `Lore` all the same.
   * - `jobsEnabled` / `jobsAllowed` report `Job` Agent Sessions (requires
   *   `prompts` capability and `machine:read`, independent of `chat`).
   */
  public async status(
    projectId: number,
    user: UserAccountToken,
  ): Promise<AssistantStatusResource> {
    const caps = await this.projectSecurity.capabilitiesOf(projectId);
    const promptsOn = this.projectSecurity.hasCapability(caps, "prompts");

    let enabled = false;
    let allowed = false;
    let reason: "role" | undefined;
    let unavailable: BotUnavailable | undefined;
    // Bots are not Chat's (#Q5697): `project:read` is enough to see them.
    if (await this.projectSecurity.holds(projectId, user.id, "project:read")) {
      const resolved = await this.engine.of(
        projectId,
        undefined,
        undefined,
        undefined,
        undefined,
        await this.hostsOf(projectId),
      );
      const mayChat = this.security.checkUserPermission(
        user,
        LorePermissions.AI_CHAT,
      ).isAuthorized;
      if (resolved.ok) {
        enabled = true;
        allowed = mayChat;
        if (!allowed) {
          reason = "role";
        }
      } else if (mayChat) {
        unavailable = { code: resolved.code, reason: resolved.reason };
      }
    }

    let jobsEnabled: boolean | undefined;
    let jobsAllowed: boolean | undefined;
    if (promptsOn) {
      jobsEnabled = true;
      jobsAllowed = await this.projectSecurity.holds(
        projectId,
        user.id,
        "machine:read",
      );
    }

    return {
      enabled,
      allowed,
      ...(reason ? { reason } : {}),
      ...(unavailable ? { unavailable } : {}),
      ...(jobsEnabled
        ? { jobsEnabled, jobsAllowed: Boolean(jobsAllowed) }
        : {}),
    };
  }

  /**
   * The session `prompt`'s runs post into for this member, answered by
   * `agentKey` (#Q6373): made on the first run, found again by the next ones,
   * and never one the member started, whose agent session the post replaces.
   *
   * Its `name`, unique in the project, is what tells it, so two runs ending
   * at once share one session. It is titled after the prompt until the member
   * renames it.
   */
  public async promptRoom(
    projectId: number,
    userId: string,
    prompt: { name: string; title?: string },
    agent?: Bot,
  ): Promise<ChatRoom> {
    const name = this.promptRoomName(userId, agent?.id ?? "lore", prompt.name);
    const find = () =>
      this.rooms.findOne({
        where: {
          projectId: { eq: projectId },
          name: { eq: name },
          personalOf: { eq: userId },
        },
      });
    const existing = await find();
    if (existing) return existing;
    try {
      return await this.createRoom(projectId, userId, agent?.id, agent, {
        name,
        generatedTitle: prompt.title?.trim() || prompt.name,
      });
    } catch (error) {
      if (!(error instanceof DbConflictError)) throw error;
      // Another run ended at the same time and made it.
      const made = await find();
      if (!made) throw error;
      return made;
    }
  }

  /**
   * Hashed, since a room's name holds 80 characters and its three parts more.
   */
  protected promptRoomName(
    userId: string,
    agentKey: string,
    prompt: string,
  ): string {
    const key = createHash("sha256")
      .update(`${userId}:${agentKey}:${prompt}`)
      .digest("hex")
      .slice(0, 32);
    return `personal-prompt-${key}`;
  }

  /**
   * Creates a new hidden personal room for one float conversation, or for
   * one prompt's runs ({@link promptRoom}).
   */
  public async createRoom(
    projectId: number,
    userId: string,
    agentId?: string,
    verifiedAgent?: Bot,
    own: Partial<Pick<ChatRoom, "name" | "generatedTitle">> = {},
  ): Promise<ChatRoom> {
    const agentKey = agentId ?? "lore";
    if (agentId && !verifiedAgent) {
      const agent = await this.liveAgent(projectId, agentId);
      if (!agent) {
        throw new NotFoundError("Agent not found");
      }
    }
    // The room and its member commit together (#Q6421).
    return this.database.transactional(async () => {
      const room = await this.rooms.create({
        projectId,
        name: `personal-${randomUUID()}`,
        private: true,
        createdBy: userId,
        personalOf: userId,
        agent: agentKey,
        // Pinned until its member unpins it (#Q6595).
        pinnedAt: this.dateTime.nowISOString(),
        ...own,
      });
      await this.members.create({ roomId: room.id, userId });
      return room;
    });
  }

  /**
   * The member's sessions in `projectId`, in one order and with one cursor:
   * their own chats (Lore's and the project's bots') and the project-shared
   * sessions of the job bots (#Q5958).
   *
   * - `all` lists every bot's; without it, `agentId`'s alone (Lore's when
   *   absent).
   * - `automated: false` leaves out the runs nobody started by hand that
   *   ended without failing. It is the default of `all`.
   *
   * On the first page (`before` omitted), every pinned session comes first,
   * whatever `automated` says, even past `MAX_HISTORY`; then up to
   * `MAX_HISTORY` others, by last activity. With `before`, the ones older
   * than it.
   *
   * A list of every bot's holds what the member can read of it: without
   * `prompts` or `machine:read`, their chats alone.
   */
  public async listConversations(
    projectId: number,
    userId: string,
    options: AssistantConversationQuery = {},
  ): Promise<AssistantConversationPage> {
    const { before } = options;
    const owners = options.all
      ? await this.everyBotOf(projectId, userId)
      : await this.oneBotOf(projectId, userId, options.agentId);
    const scope = this.scopeOf(projectId, userId, owners);
    if (!scope) return { items: [], hasMore: false };
    const automated = options.automated ?? !options.all;

    const [pinnedRooms, unpinnedPage] = await Promise.all([
      before
        ? Promise.resolve<ChatRoom[]>([])
        : this.rooms.findMany({
            where: { ...scope, pinnedAt: { isNotNull: true } },
            orderBy: [{ column: "pinnedAt", direction: "desc" }],
          }),
      this.rooms.findMany({
        where: {
          and: [
            {
              ...scope,
              pinnedAt: { isNull: true },
              ...(before ? { updatedAt: { lt: before } } : {}),
            },
            ...(automated || owners.jobs.length === 0
              ? []
              : [this.notDoneByItself(owners.jobs)]),
          ],
        },
        orderBy: [{ column: "updatedAt", direction: "desc" }],
        limit: ChatPersonalRoomService.MAX_HISTORY + 1,
      }),
    ]);

    const hasMore = unpinnedPage.length > ChatPersonalRoomService.MAX_HISTORY;
    const unpinnedRooms = unpinnedPage.slice(
      0,
      ChatPersonalRoomService.MAX_HISTORY,
    );
    const nextCursor = hasMore ? unpinnedRooms.at(-1)?.updatedAt : undefined;
    const [items, arranged] = await Promise.all([
      this.conversationsOf([...pinnedRooms, ...unpinnedRooms], userId),
      this.orders.arrange(projectId, userId, pinnedRooms),
    ]);
    const byId = new Map(items.map((it) => [it.id, it]));
    return {
      items: [
        ...arranged.flatMap(({ room, position }) => {
          const item = byId.get(room.id);
          return item
            ? [
                {
                  ...item,
                  ...(position === undefined ? {} : { pinPosition: position }),
                },
              ]
            : [];
        }),
        ...items
          .filter((it) => !it.pinned)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      ],
      hasMore,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  /**
   * The rooms of these bots the member sees, or none at all.
   */
  protected scopeOf(
    projectId: number,
    userId: string,
    owners: { chats: string[]; jobs: string[] },
  ) {
    const scopes: PgQueryWhereOrSQL<typeof chatRooms.schema>[] = [];
    if (owners.chats.length > 0) {
      scopes.push({
        personalOf: { eq: userId },
        agent: { inArray: owners.chats },
      });
    }
    if (owners.jobs.length > 0) {
      scopes.push({
        personalOf: { isNull: true },
        hostJobId: { isNotNull: true },
        agent: { inArray: owners.jobs },
      });
    }
    return scopes.length > 0
      ? { projectId: { eq: projectId }, or: scopes }
      : undefined;
  }

  /**
   * Saves the order this member gives their pinned sessions (#Q6599), whole
   * or in part (`ChatSessionOrderService.save`). It is theirs alone, so what
   * reads the list is enough: no `machine:update` for a job's session.
   */
  public async orderConversations(
    projectId: number,
    userId: string,
    roomIds: string[],
  ): Promise<void> {
    const scope = this.scopeOf(
      projectId,
      userId,
      await this.everyBotOf(projectId, userId),
    );
    if (!scope) return;
    const rooms = await this.rooms.findMany({
      where: { ...scope, pinnedAt: { isNotNull: true } },
      columns: ["id", "pinnedAt", "updatedAt"],
    });
    await this.orders.save(projectId, userId, rooms, roomIds);
  }

  /**
   * The bots whose sessions the member may list: `chats` for their own
   * conversations, `jobs` for the project's job sessions. A deleted bot's
   * chats are left out, as they were while each bot had its own list.
   */
  protected async everyBotOf(
    projectId: number,
    userId: string,
  ): Promise<{ chats: string[]; jobs: string[] }> {
    await this.assertBotRead(projectId, userId);
    const readsJobs = await this.projectSecurity.holds(
      projectId,
      userId,
      "machine:read",
    );
    const [own, usable] = await Promise.all([
      this.agents.findMany({
        where: { projectId: { eq: projectId }, builtin: { eq: false } },
        columns: ["id"],
      }),
      // None without `prompts` (`BuiltinBotRegistry.usable`).
      readsJobs ? this.builtinBots.usable(projectId) : [],
    ]);
    return {
      chats: [BuiltinBotRegistry.LORE, ...own.map((bot) => bot.id)],
      jobs: usable.filter((bot) => bot.mode === "job").map((bot) => bot.handle),
    };
  }

  protected async oneBotOf(
    projectId: number,
    userId: string,
    agentId = BuiltinBotRegistry.LORE,
  ): Promise<{ chats: string[]; jobs: string[] }> {
    // Any job-mode bot's sessions (#E240): `runner`'s, or another's.
    if (this.builtinBots.isJobBot(agentId)) {
      await this.assertPromptsMachineRead(projectId, userId, agentId);
      return { chats: [], jobs: [agentId] };
    }
    await this.assertBotRead(projectId, userId);
    return { chats: [agentId], jobs: [] };
  }

  /**
   * Leaves out the sessions whose job started by itself and ended well, with
   * nothing asked that still waits on a person: read in the database, so a
   * page of the list is a full one. A continuation and the next run of a
   * chain start by themselves too, whoever started the first.
   *
   * `->>` reads a JSON key the same way on SQLite and Postgres.
   */
  protected notDoneByItself(jobBots: string[]): SQL {
    const rooms = this.rooms.table;
    const jobs = this.hostJobRows.table;
    const messages = this.messages.table;
    const list = (values: readonly string[]) =>
      sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      );
    return sql`NOT (
      EXISTS (
        SELECT 1 FROM ${jobs}
        WHERE ${jobs.id} = ${rooms.hostJobId}
          AND ${jobs.status} IN (${list(ChatPersonalRoomService.ENDED_WELL)})
          AND ${jobs.cause} ->> 'kind' <> 'hand'
          AND COALESCE(CAST(${jobs.cause} ->> 'byHand' AS TEXT), '') NOT IN ('true', '1')
      )
      AND NOT EXISTS (
        SELECT 1 FROM ${messages}
        WHERE ${this.jobSessionService.openQuestion()}
          AND ${messages.id} = (
            SELECT latest.id FROM ${messages} AS latest
            WHERE latest.room_id = ${rooms.id}
              AND latest.agent IN (${list(jobBots)})
            ORDER BY latest.id DESC
            LIMIT 1
          )
      )
    )`;
  }

  /**
   * The rooms as the list shows them, in a number of statements that does
   * not grow with the page.
   */
  protected async conversationsOf(
    rooms: ChatRoom[],
    userId: string,
  ): Promise<AssistantConversationResource[]> {
    if (rooms.length === 0) return [];
    const own = rooms.filter((room) => room.personalOf);
    const shared = rooms.filter((room) => !room.personalOf);
    const sessions = own.length
      ? await this.sessions.findMany({
          where: {
            roomId: { inArray: own.map((room) => room.id) },
            userId: { eq: userId },
          },
          columns: ["roomId", "agentKey", "activeAnswerId", "jobId"],
        })
      : [];
    const sessionOf = new Map(
      sessions.map((it) => [`${it.roomId}:${it.agentKey}`, it]),
    );
    const jobIds = [
      ...new Set(
        [
          ...shared.map((room) => room.hostJobId),
          ...sessions.map((it) => it.jobId),
        ].filter((id) => !!id) as string[],
      ),
    ];
    const answerIds = sessions.flatMap((it) => it.activeAnswerId ?? []);
    const [jobs, runStatusOf, waiting, edges] = await Promise.all([
      this.listedJobs(jobIds),
      this.jobSessionService.runStatusesOf(answerIds),
      this.waitingJobRooms(shared.map((room) => room.id)),
      this.edgesOf(rooms),
    ]);
    const jobOf = new Map(jobs.map((job) => [job.id, job]));

    return rooms.flatMap((room): AssistantConversationResource[] => {
      const { opening, lastAt } = edges.get(room.id) ?? {};
      const firstLine = opening
        ?.split("\n")
        .find((line) => line.trim())
        ?.trim()
        .slice(0, ChatPersonalRoomService.TITLE_LENGTH);
      const base = {
        id: room.id,
        pinned: Boolean(room.pinnedAt),
        ...(room.pinnedAt ? { pinnedAt: room.pinnedAt } : {}),
      };
      if (room.personalOf) {
        const agent = room.agent ?? BuiltinBotRegistry.LORE;
        const session = sessionOf.get(`${room.id}:${agent}`);
        const title = this.titleOf(room) ?? firstLine;
        const run = session?.activeAnswerId
          ? runStatusOf.get(session.activeAnswerId)
          : undefined;
        return [
          {
            ...base,
            agent,
            ...(title ? { title } : {}),
            updatedAt: lastAt ?? room.updatedAt,
            status: run === "running" || run === "paused" ? run : "idle",
            warm: this.isWarm(
              session?.jobId ? jobOf.get(session.jobId) : undefined,
            ),
          },
        ];
      }
      const job = room.hostJobId ? jobOf.get(room.hostJobId) : undefined;
      // Defense-in-depth: never list pure `kind: "ci"` jobs in Agents.
      if (job && job.kind !== "agent") return [];
      const title = room.title?.trim() || this.jobTitleOf(job) || firstLine;
      const active = job?.status === "queued" || job?.status === "running";
      return [
        {
          ...base,
          agent: room.agent ?? BuiltinBotRegistry.RUNNER,
          ...(title ? { title } : {}),
          updatedAt: room.updatedAt,
          // A question the job asked waits on a person (#Q5764).
          status: waiting.has(room.id) ? "paused" : active ? "running" : "idle",
          warm: this.isWarm(job),
          // One its machine has not picked up waits, as a queued one (#Q6536).
          ...(job
            ? {
                jobStatus: HostJobStateService.awaitsMachine(job)
                  ? "queued"
                  : job.status,
              }
            : {}),
          ...(job?.status === "running" && job.lastEventAt
            ? {
                lastEventAt: job.lastEventAt,
                ...(job.idleSeconds ? { idleSeconds: job.idleSeconds } : {}),
              }
            : {}),
          ...(job?.prompt ? { prompt: job.prompt } : {}),
          ...(room.hostJobId ? { hostJobId: room.hostJobId } : {}),
        },
      ];
    });
  }

  /**
   * Whether a session's job is up on its machine. One its machine has not
   * picked up runs nothing yet, so it is not (#Q6536).
   */
  protected isWarm(
    job: Pick<HostJob, "status" | "startedAt"> | undefined,
  ): boolean {
    return job?.status === "running" && !HostJobStateService.awaitsMachine(job);
  }

  /**
   * What the list reads of its sessions' jobs (#Q6318), and nothing else of
   * their rows: the prompt's text and the reply are up to 160 KB a job,
   * decoded in the server's process.
   */
  protected async listedJobs(jobIds: string[]): Promise<ListedJob[]> {
    if (jobIds.length === 0) return [];
    const [rows, inputs] = await Promise.all([
      this.hostJobRows.findMany({
        where: { id: { inArray: jobIds } },
        columns: [
          "id",
          "kind",
          "status",
          "startedAt",
          "prompt",
          "args",
          "lastEventAt",
        ],
      }),
      this.hostJobService.inputsWithoutPrompt(jobIds),
    ]);
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      startedAt: row.startedAt,
      prompt: row.prompt,
      args: row.args,
      lastEventAt: row.lastEventAt,
      idleSeconds: inputs.get(row.id)?.idleSeconds,
      input: { about: inputs.get(row.id)?.about },
    }));
  }

  /**
   * What each room opened on, a member's first message that says something,
   * and when its last one was written. Each is one walk of `(roomId, id)`
   * from an end of the room, ids being time-ordered (`latestAnswers` in
   * `JobSessionService`).
   */
  protected async edgesOf(
    rooms: ChatRoom[],
  ): Promise<Map<string, { opening?: string; lastAt?: string }>> {
    const room = this.rooms.table;
    const message = this.messages.table;
    const rows = await this.messages.query(
      sql`
        SELECT
          ${room.id} AS room_id,
          (
            SELECT ${message.id} FROM ${message}
            WHERE ${message.roomId} = ${room.id}
              AND ${message.agent} IS NULL
              AND ${message.deletedAt} IS NULL
              AND ${message.body} <> ''
              AND (
                ${room.personalOf} IS NULL
                OR ${message.authorId} = ${room.personalOf}
              )
            ORDER BY ${message.id} ASC
            LIMIT 1
          ) AS first_id,
          (
            SELECT ${message.id} FROM ${message}
            WHERE ${message.roomId} = ${room.id}
              AND ${message.deletedAt} IS NULL
            ORDER BY ${message.id} DESC
            LIMIT 1
          ) AS last_id
        FROM ${room}
        WHERE ${room.id} IN (${sql.join(
          rooms.map((it) => sql`${it.id}`),
          sql`, `,
        )})
      `,
      z.object({
        room_id: z.uuid(),
        first_id: z.uuid().nullish(),
        last_id: z.uuid().nullish(),
      }),
    );
    const ids = rows.flatMap((row) =>
      [row.first_id, row.last_id].filter((id): id is string => !!id),
    );
    if (ids.length === 0) return new Map();
    const messages = new Map(
      (
        await this.messages.findMany({
          where: { id: { inArray: [...new Set(ids)] } },
          columns: ["id", "body", "createdAt"],
        })
      ).map((it) => [it.id, it]),
    );
    return new Map(
      rows.map((row) => [
        row.room_id,
        {
          opening: messages.get(row.first_id ?? "")?.body,
          lastAt: messages.get(row.last_id ?? "")?.createdAt,
        },
      ]),
    );
  }

  /**
   * Pins or unpins a personal agent session or a `Job` session (#Q5590, #E236).
   * Non-assistant rooms, foreign projects, and other members' personal rooms
   * answer 404.
   *
   * `order` is the member's pinned sessions as they dropped this one among
   * them (#Q6599); without it, a pin arrives on top.
   */
  public async setConversationPinned(
    projectId: number,
    roomId: string,
    userId: string,
    pinned: boolean,
    order?: string[],
  ): Promise<{ id: string; pinned: boolean; pinnedAt?: string }> {
    const raw = await this.roomService.roomById(roomId);
    if (!raw || raw.projectId !== projectId) {
      throw new NotFoundError("Room not found");
    }
    let room: ChatRoom;
    if (ChatRoomService.isJobRoom(raw)) {
      await this.assertPromptsMachineRead(projectId, userId);
      if (
        !(await this.projectSecurity.holds(projectId, userId, "machine:update"))
      ) {
        throw new ForbiddenError(
          "Pinning Job sessions requires the machine:update permission",
        );
      }
      room = raw;
    } else {
      await this.assertBotRead(projectId, userId);
      room = await this.personalRoom(projectId, roomId, userId);
    }
    const pinnedAt = pinned ? this.dateTime.nowISOString() : undefined;
    await this.rooms.updateById(
      room.id,
      { pinnedAt: pinnedAt ?? null },
      { touch: false },
    );
    if (pinned && order) {
      await this.orderConversations(projectId, userId, order);
    }
    return {
      id: room.id,
      pinned,
      ...(pinnedAt ? { pinnedAt } : {}),
    };
  }

  /**
   * Renames a personal agent session or a `Job` session (#Q5664). Passing an
   * empty/whitespace string or `null` clears the custom title so the UI falls
   * back to the bot's title, else to the derived one. Non-assistant rooms, foreign projects, and
   * other members' personal rooms answer 404.
   */
  public async renameConversation(
    projectId: number,
    roomId: string,
    userId: string,
    title: string | null,
  ): Promise<{ id: string; title?: string }> {
    const raw = await this.roomService.roomById(roomId);
    if (!raw || raw.projectId !== projectId) {
      throw new NotFoundError("Room not found");
    }
    let room: ChatRoom;
    if (ChatRoomService.isJobRoom(raw)) {
      await this.assertPromptsMachineRead(projectId, userId);
      if (
        !(await this.projectSecurity.holds(projectId, userId, "machine:update"))
      ) {
        throw new ForbiddenError(
          "Renaming Job sessions requires the machine:update permission",
        );
      }
      room = raw;
    } else {
      await this.assertBotRead(projectId, userId);
      room = await this.personalRoom(projectId, roomId, userId);
    }
    const trimmed = title?.trim() || undefined;
    await this.rooms.updateById(
      room.id,
      { title: trimmed ?? null },
      { touch: false },
    );
    const shown = trimmed ?? (room.generatedTitle || undefined);
    return {
      id: room.id,
      ...(shown ? { title: shown } : {}),
    };
  }

  /**
   * The title a session was given: the member's, else the bot's (#Q5987).
   * Absent, the reader falls back to the first line the member wrote.
   */
  protected titleOf(room: ChatRoom): string | undefined {
    return room.title?.trim() || room.generatedTitle?.trim() || undefined;
  }

  /**
   * Caller-scoped session metadata, overrides, available models and chat
   * skills for the expanded harness (#E223, #F1611, #Q5417) or a project-shared
   * `Job` Agent Session (#E236, #Q5597).
   */
  public async getSession(
    projectId: number,
    user: UserAccountToken,
    query: { roomId?: string; agentId?: string; hostId?: string },
  ): Promise<AssistantSessionResource> {
    if (query.roomId) {
      const raw = await this.roomService.roomById(query.roomId);
      if (!raw || raw.projectId !== projectId) {
        throw new NotFoundError("Room not found");
      }
      if (ChatRoomService.isJobRoom(raw)) {
        await this.assertPromptsMachineRead(projectId, user.id);
        return this.buildJobSessionResource(projectId, raw, user.id);
      }
    } else if (query.agentId && this.builtinBots.isJobBot(query.agentId)) {
      await this.assertPromptsMachineRead(projectId, user.id, query.agentId);
      return {
        agent: query.agentId,
        model: "default",
        availableModels: [],
        source: "none",
        defaultSource: "none",
        sourceOverride: null,
        modelOverride: null,
        skills: [],
        warm: false,
        activeStatus: "idle",
      };
    }

    await this.assertBotRead(projectId, user.id);
    const room = query.roomId
      ? await this.personalRoom(projectId, query.roomId, user.id)
      : undefined;
    const agentKey = room ? (room.agent ?? "lore") : (query.agentId ?? "lore");
    const agentRow =
      agentKey === "lore"
        ? undefined
        : await this.liveAgent(projectId, agentKey);

    const canReadMachine = await this.canReadMachines(projectId, user);
    if (query.hostId && !canReadMachine) {
      throw new ForbiddenError(ChatPersonalRoomService.PICK_NEEDS_MACHINE_READ);
    }
    const session = room
      ? await this.sessions.findOne({
          where: {
            roomId: { eq: room.id },
            userId: { eq: user.id },
            agentKey: { eq: agentKey },
          },
        })
      : undefined;
    // One read of the machines, for the engine and for the picker (#Q6841).
    const hosts = await this.hostsOf(projectId);
    const resolved = await this.engine.of(
      projectId,
      agentRow,
      room ? session?.hostOverride : query.hostId,
      session?.hostId,
      session?.agentOverride,
      hosts,
    );
    const machines = canReadMachine ? this.engine.machines(hosts.refs) : [];
    const machineId =
      resolved.host?.id ?? session?.hostOverride ?? session?.hostId;

    const agentCli =
      session?.agentCli ?? (resolved.ok ? resolved.agent : undefined);
    const host = resolved.ok ? resolved.host : undefined;
    const availableModels = agentCli ? BotEngine.modelsOf(host, agentCli) : [];

    // The machine is known once it is picked, or when there is no choice of
    // one (#Q6842). On Auto it is not, and neither is what it can run.
    const onMachine =
      !room && canReadMachine && (query.hostId || !machines.length)
        ? resolved.host
        : undefined;
    let machineAgents = onMachine
      ? BotEngine.machineAgents(onMachine, agentCli)
      : [];
    // A machine that cannot run the bot's own agent may run one of its own.
    // What keeps that one from answering too leaves nothing to pick.
    let usable = resolved;
    if (!resolved.ok && onMachine && machineAgents.length) {
      usable = await this.engine.of(
        projectId,
        agentRow,
        onMachine.id,
        undefined,
        machineAgents[0]!.agent,
        hosts,
      );
      if (!usable.ok) machineAgents = [];
    }

    const defaultSource: "read" | "none" = usable.ok ? usable.source : "none";
    const sourceOverride =
      defaultSource === "none" ? null : (session?.sourceOverride ?? null);
    const source: ChatSource =
      defaultSource === "none" ? "none" : (session?.sourceOverride ?? "read");

    const defaultModel = resolved.ok ? resolved.model : undefined;
    const modelOverride = session?.modelOverride ?? null;
    const model =
      session?.modelOverride ?? session?.model ?? defaultModel ?? "default";

    const skills = await this.preamble.availableSkills(
      projectId,
      agentRow?.tools ?? undefined,
    );

    const [liveJob, activeAnswer] = await Promise.all([
      session?.jobId
        ? this.hostJobs.get(session.jobId)
        : Promise.resolve(undefined),
      session?.activeAnswerId
        ? this.messages.findOne({
            where: { id: { eq: session.activeAnswerId } },
          })
        : Promise.resolve(undefined),
    ]);

    let jobId: string | undefined;
    if (canReadMachine) {
      jobId = session?.jobId ?? undefined;
      if (!jobId && room) {
        const recent = await this.messages.findMany({
          where: { roomId: { eq: room.id }, agent: { isNotNull: true } },
          orderBy: [{ column: "id", direction: "desc" }],
          limit: 5,
        });
        jobId = recent.find((m) => m.agentRun?.jobId)?.agentRun?.jobId;
      }
    }

    const kept = session ? await this.keptWork.of(session) : [];

    const runStatus = activeAnswer?.agentRun?.status;
    const activeStatus: "running" | "paused" | "idle" =
      runStatus === "running" || runStatus === "paused" ? runStatus : "idle";

    const title = room && this.titleOf(room);

    return {
      agent: agentKey,
      ...(resolved.ok
        ? {}
        : { unavailable: { code: resolved.code, reason: resolved.reason } }),
      ...(title ? { title } : {}),
      ...(host?.slug ? { machineSlug: host.slug } : {}),
      ...(machineId ? { machineId } : {}),
      ...(session?.hostOverride ? { machinePicked: true } : {}),
      ...(machines.length ? { machines } : {}),
      ...(agentCli ? { runner: agentCli } : {}),
      ...(resolved.ok && resolved.account?.name
        ? { accountName: resolved.account.name }
        : {}),
      model,
      ...(defaultModel ? { defaultModel } : {}),
      modelOverride,
      availableModels,
      ...(machineAgents.length ? { machineAgents } : {}),
      source,
      defaultSource,
      sourceOverride,
      skills,
      ...(session?.workspace ? { workspace: session.workspace } : {}),
      // The branch a session that writes started on, as a prompt's shows its
      // own (#Q6477).
      ...(source === "write" && session
        ? { ref: scratchBranchOf(session.workspace) }
        : session?.ref
          ? { ref: session.ref }
          : {}),
      ...(session?.commit ? { commit: session.commit } : {}),
      ...(kept.length ? { kept } : {}),
      warm: this.isWarm(liveJob),
      ...(session?.contextTokens !== undefined
        ? { contextTokens: session.contextTokens }
        : {}),
      ...(session?.contextWindow !== undefined
        ? { contextWindow: session.contextWindow }
        : {}),
      ...(session?.turns !== undefined ? { turns: session.turns } : {}),
      ...(session?.lastTurnMs !== undefined
        ? { lastTurnMs: session.lastTurnMs }
        : {}),
      ...(jobId ? { jobId } : {}),
      activeStatus,
    };
  }

  /**
   * The project's machines for the two reads a session page opens with, its
   * status and its session: one read for both when a page or a batch asks
   * them in one request (#Q6841). Never what a message is sent on.
   */
  protected hostsOf(projectId: number): Promise<BotEngineHosts> {
    return this.memo.resolve(`lore.chat.hosts:${projectId}`, () =>
      this.engine.hostsOf(projectId),
    );
  }

  protected async canReadMachines(
    projectId: number,
    user: UserAccountToken,
  ): Promise<boolean> {
    const project = await this.projects.findOne(
      { where: { id: { eq: projectId } } },
      { cache: { ttl: ProjectSecurityService.PROJECT_CACHE_TTL_MS } },
    );
    return project?.organizationId
      ? this.ranks.can(project.organizationId, "machine:read", user)
      : false;
  }

  /**
   * Cancels the session's live warm job while keeping `sessionId` so the next
   * turn resumes history (#Q5417).
   */
  public async restartSession(
    projectId: number,
    roomId: string,
    user: UserAccountToken,
  ): Promise<void> {
    this.assertCanChat(user);
    const room = await this.personalRoom(projectId, roomId, user.id);
    await this.hostSessions.restartWarmSession(
      room,
      user.id,
      room.agent ?? "lore",
    );
  }

  /**
   * Sends a message in a personal float room (creating one when `roomId` is
   * omitted) and starts a host session turn carrying optional `pageContext`.
   */
  public async send(
    projectId: number,
    user: UserAccountToken,
    input: {
      roomId?: string;
      agentId?: string;
      body?: string;
      /**
       * Files uploaded with `uploadChatAttachment` (#Q5160): the member's
       * own, shown in the conversation and named to the agent's turn.
       */
      attachments?: string[];
      /**
       * Names this message for the page that sent it (#Q5754): stored on
       * the message, so the stored copy reaching the page by the live frame
       * or by the reply replaces its optimistic one, matched by key.
       */
      idempotencyKey?: string;
      pageContext?: ChatPageContext;
      modelOverride?: string | null;
      sourceOverride?: ChatSource | null;
      /**
       * The machine a new session starts on, for good (#Q6746).
       */
      hostOverride?: string;
      /**
       * The agent of that machine it runs, on the machine's own sign-in, for
       * good (#Q6842).
       */
      agentOverride?: string;
      /**
       * Lore's own message waking the session (#Q5803), never a member's:
       * `ChatSessionWakes` passes it, no endpoint takes it.
       */
      wake?: ChatMessageWake;
    },
    /**
     * Set when the message is the answer to a bot's card (#Q5995): the
     * conversation, read already, whose open card was just closed.
     */
    answering?: ChatCardAnswerReads,
  ): Promise<AssistantSendResult> {
    if (input.agentId && this.builtinBots.isJobBot(input.agentId)) {
      throw new BadRequestError(
        "Start a new Job session by running a prompt from the launcher",
      );
    }
    if (input.roomId && !answering) {
      const existingRoom = await this.roomService.roomById(input.roomId);
      if (existingRoom && ChatRoomService.isJobRoom(existingRoom)) {
        if (existingRoom.projectId !== projectId) {
          throw new NotFoundError("Room not found");
        }
        return this.sendToJobSession(projectId, existingRoom, user, input);
      }
    }
    await this.assertBotRead(projectId, user.id);
    this.assertCanChat(user);
    const body = input.body ?? "";
    const attachments = input.attachments ?? [];
    if (!body.trim() && attachments.length === 0) {
      throw new BadRequestError("A message needs words or a file");
    }
    if (!input.wake) {
      await this.messageService.assertAllowed(body);
    }
    if (input.sourceOverride === "read") {
      throw new BadRequestError(
        "Source override can only narrow read to none; it cannot widen source mode.",
      );
    }
    if (input.hostOverride) {
      if (input.roomId) {
        throw new BadRequestError(
          "A session stays on the machine it started on: start a new session to use another one.",
        );
      }
      if (!(await this.canReadMachines(projectId, user))) {
        throw new ForbiddenError(
          ChatPersonalRoomService.PICK_NEEDS_MACHINE_READ,
        );
      }
    }
    if (input.agentOverride && !input.hostOverride) {
      throw new BadRequestError(
        input.roomId
          ? "A session keeps the agent it started with: start a new session to use another one."
          : "An agent is picked on a machine: pick the machine too.",
      );
    }
    const uploadedFiles = await this.messageService.assertOwnUploads(
      attachments,
      user.id,
    );

    let room: ChatRoom | undefined;
    let agentRow: Bot | undefined;
    const isNewRoom = !input.roomId;
    if (input.roomId) {
      room =
        answering?.room ??
        (await this.personalRoom(projectId, input.roomId, user.id));
      const agentKey = room.agent ?? "lore";
      agentRow =
        agentKey === "lore"
          ? undefined
          : await this.liveAgent(projectId, agentKey);
      if (agentKey !== "lore" && !agentRow) {
        throw new NotFoundError("This agent no longer exists");
      }
    } else {
      agentRow = input.agentId
        ? await this.liveAgent(projectId, input.agentId)
        : undefined;
      if (input.agentId && !agentRow) {
        throw new NotFoundError("Agent not found");
      }
    }

    const writes = room
      ? await this.writeRights.writesIn(room, user.id)
      : input.sourceOverride === "write";
    if (
      room &&
      input.sourceOverride !== undefined &&
      (writes || input.sourceOverride === "write")
    ) {
      throw new BadRequestError(ChatHostSessions.WRITE_IS_FOR_GOOD);
    }
    if (writes) {
      await this.writeRights.assert(projectId, user.id);
    }

    const resolved = room
      ? await this.engine.ofSession(room, user.id, agentRow)
      : await this.engine.of(
          projectId,
          agentRow,
          input.hostOverride,
          undefined,
          input.agentOverride,
        );
    if (!resolved.ok) {
      throw new BadRequestError(resolved.reason);
    }
    if (!room && writes && resolved.source !== "read") {
      throw new BadRequestError(
        "This bot does not read the project's code, so its session cannot write to it",
      );
    }

    const trimmedModel =
      typeof input.modelOverride === "string"
        ? input.modelOverride.trim()
        : undefined;
    if (trimmedModel) {
      const hostModels = resolved.host.hostAgentModels?.[resolved.agent];
      if (!modelBelongsTo(resolved.agent, trimmedModel, hostModels)) {
        throw new BadRequestError(
          `The model "${trimmedModel}" does not belong to ${resolved.agent}.`,
        );
      }
    }

    room ??= await this.createRoom(projectId, user.id, input.agentId, agentRow);
    const parsed = this.parser.parse(body, [], []);
    const userMessage = await this.messages.create({
      roomId: room.id,
      authorId: user.id,
      body,
      references: parsed.references,
      ...(attachments.length ? { attachments } : {}),
      ...(input.wake ? { wake: input.wake } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    });
    if (!isNewRoom) {
      await this.rooms.updateById(room.id, {
        updatedAt: this.dateTime.nowISOString(),
      });
    }

    const decoratedMessage = this.messageService.toResource(userMessage, {
      mentions: [],
      reactions: [],
      attachments: uploadedFiles.map((file) => ({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        url: `/api/files/${file.id}`,
      })),
    });
    await this.live.send([user.id], {
      type: "message.created",
      projectId,
      roomId: room.id,
      message: decoratedMessage,
    });

    // The member's words answer the bot's open input card first (#E249);
    // a wake is Lore's message, never an answer.
    if (!isNewRoom && !answering && !input.wake && body.trim()) {
      await this.alepha
        .inject(ChatCardService)
        .closeByTypedReply(room, user, undefined, body);
    }

    const started = await this.hostSessions.startTurn(
      room,
      userMessage,
      user,
      {
        handle: agentRow?.handle ?? "lore",
        agent: agentRow,
      },
      {
        pageContext: input.pageContext,
        resolved,
        ...(input.modelOverride !== undefined
          ? { modelOverride: input.modelOverride }
          : {}),
        ...(input.sourceOverride !== undefined
          ? { sourceOverride: input.sourceOverride }
          : {}),
        ...(input.hostOverride ? { hostOverride: input.hostOverride } : {}),
        ...(input.agentOverride ? { agentOverride: input.agentOverride } : {}),
        ...(input.wake ? { whenBusy: "refuse" as const } : {}),
      },
    );
    if (!started.handled && "busy" in started) {
      // A wake found a turn running (#Q5803): its message goes, and the
      // wake waits its turn.
      await this.messages.deleteById(userMessage.id);
      await this.live.send([user.id], {
        type: "message.deleted",
        projectId,
        roomId: room.id,
        messageId: userMessage.id,
      });
      throw new ConflictError(ChatPersonalRoomService.TURN_BUSY);
    }

    const decoratedAnswer =
      started.handled && started.answer
        ? (started.decoratedAnswer ??
          (await this.messageService.decorate([started.answer]))[0])
        : undefined;

    return {
      roomId: room.id,
      message: decoratedMessage,
      ...(decoratedAnswer ? { answer: decoratedAnswer } : {}),
    };
  }

  /**
   * Approves or denies a confirmation card paused in a personal room.
   */
  public async decide(
    projectId: number,
    roomId: string,
    messageId: string,
    user: UserAccountToken,
    decision: "approve" | "deny",
  ): Promise<void> {
    this.assertCanChat(user);
    await this.personalRoom(projectId, roomId, user.id);
    await this.runner.decide(projectId, roomId, messageId, user, decision);
  }

  /**
   * Stops the active host turn in a personal room, or cancels a running `Job`
   * session's host job (#E236).
   */
  public async stop(
    projectId: number,
    roomId: string,
    user: UserAccountToken,
  ): Promise<void> {
    const raw = await this.roomService.roomById(roomId);
    if (!raw || raw.projectId !== projectId) {
      throw new NotFoundError("Room not found");
    }
    if (ChatRoomService.isJobRoom(raw)) {
      await this.assertPromptsMachineRead(projectId, user.id);
      if (raw.hostJobId) {
        await this.hostJobs.cancel(raw.hostJobId, user.id);
      }
      return;
    }
    await this.assertBotRead(projectId, user.id);
    const room = await this.personalRoom(projectId, roomId, user.id);
    await this.hostSessions.stopTurn(room, user.id);
  }

  /**
   * The Job session rooms whose latest answer waits on a question its job
   * asked (#E245, #Q5764).
   */
  protected async waitingJobRooms(roomIds: string[]): Promise<Set<string>> {
    return this.jobSessionService.waitingRooms(roomIds);
  }

  /**
   * Answers, or skips, the question a job asked through `ask` (#E245,
   * #Q5764): the answer goes to the job as the session's next message, the
   * way a member's reply does (a live message while the job runs, else a
   * resumed run), and the card stays, read-only, with the answer and who
   * gave it. Steering permission, as for any reply.
   */
  public async answerJobAsk(
    projectId: number,
    roomId: string,
    messageId: string,
    user: UserAccountToken,
    input: { answers?: string[]; skip?: boolean },
  ): Promise<void> {
    const room = await this.roomService.roomById(roomId);
    if (
      !room ||
      room.projectId !== projectId ||
      !ChatRoomService.isJobRoom(room)
    ) {
      throw new NotFoundError("Job session not found");
    }
    const message = await this.messages.findOne({
      where: { id: { eq: messageId } },
    });
    const pending = message?.agentRun?.pending;
    if (!message || message.roomId !== room.id || !pending) {
      throw new NotFoundError("Question not found");
    }
    if (pending.decidedAt) {
      throw new BadRequestError("This question was already answered");
    }
    const questions = pending.input.questions;
    const answers = input.skip
      ? undefined
      : (input.answers ?? []).map((it) => it.trim());
    if (
      answers &&
      (answers.length !== questions.length || answers.some((it) => !it))
    ) {
      throw new BadRequestError("Answer every question, or skip");
    }
    const name = user.name?.trim() || user.email || "a member";
    const jobId = message.agentRun?.jobId ?? room.hostJobId;
    const job = room.hostJobId
      ? await this.hostJobs.get(room.hostJobId)
      : undefined;
    if (!jobId || !job) {
      throw new BadRequestError("This Job session has no linked host job");
    }
    // The run printed its end and its process is exiting: a live message
    // would reach nobody, and a resume needs the run ended.
    if (job.status === "running" && this.jobSessionService.turnEnded(jobId)) {
      throw new BadRequestError(
        "The job is ending its run: answer again in a moment, once it ended, and the answer resumes it",
      );
    }
    // Claimed first, under the job's lock: one answer gets through, and a
    // log flush or the run's end cannot write the question back over it.
    const claimed = await this.jobSessionService.claimAsk(jobId, message.id, {
      by: user.id,
      byName: name,
      ...(answers ? { answers } : {}),
      status:
        job.status === "running" || job.status === "queued"
          ? "running"
          : job.status === "succeeded"
            ? "done"
            : "failed",
    });
    try {
      await this.sendToJobSession(projectId, room, user, {
        body: ChatAskService.note(pending.input, name, answers),
      });
    } catch (error) {
      await this.jobSessionService.releaseAsk(jobId, message.id, pending);
      throw error;
    }
    const [decorated] = await this.messageService.decorate([claimed.message]);
    if (decorated) {
      await this.live.send(await this.audience.of(room), {
        type: "message.updated",
        projectId,
        roomId: room.id,
        message: decorated,
      });
    }
    await this.asks.settled(projectId, pending.questNumber);
  }

  protected async sendToJobSession(
    projectId: number,
    room: ChatRoom,
    user: UserAccountToken,
    input: {
      body?: string;
      attachments?: string[];
      idempotencyKey?: string;
      wake?: ChatMessageWake;
    },
  ): Promise<AssistantSendResult> {
    await this.assertPromptsMachineRead(projectId, user.id);
    const body = input.body ?? "";
    const attachments = input.attachments ?? [];
    if (!body.trim() && attachments.length === 0) {
      throw new BadRequestError("A message needs words or a file");
    }
    if (!input.wake) {
      await this.messageService.assertAllowed(body);
    }
    if (!room.hostJobId) {
      throw new BadRequestError("This Job session has no linked host job");
    }
    const job = await this.hostJobs.get(room.hostJobId);
    if (!job || job.projectId !== projectId) {
      throw new NotFoundError("Job not found");
    }
    const requiredPermission = await this.jobSessions.permissionForJob(
      projectId,
      job,
    );
    if (
      !(await this.projectSecurity.holds(
        projectId,
        user.id,
        requiredPermission,
      ))
    ) {
      throw new ForbiddenError(
        `Steering or resuming this Job session requires the ${requiredPermission} permission`,
      );
    }

    const uploadedFiles = await this.messageService.assertOwnUploads(
      attachments,
      user.id,
    );

    const attachmentNote =
      uploadedFiles.length > 0
        ? [
            `The member attached these files. Call \`chat_attachment_get\` with its \`file\` id and \`project: ${projectId}\`, which shows an image as an image:`,
            ...uploadedFiles.map(
              (file) =>
                `- ${file.name} (${file.mimeType}, ${file.size} bytes): file \`${file.id}\``,
            ),
          ].join("\n")
        : "";
    const deliveryText = [body.trim(), attachmentNote]
      .filter(Boolean)
      .join("\n\n");

    const parsed = this.parser.parse(body, [], []);
    const audience = await this.audience.of(room);

    if (job.status === "queued") {
      throw new BadRequestError(
        "This job is still queued; wait for it to start before sending a message",
      );
    }

    if (job.status === "running") {
      const jobRow = await this.hostJobRows.findOne({
        where: { id: { eq: job.id } },
      });
      const runners = jobRow?.machineId
        ? await this.hostJobService
            .runnersOf(jobRow.machineId)
            .catch(() => undefined)
        : undefined;
      if (!jobRow || !this.hostJobService.pokeable(jobRow, runners?.tools)) {
        throw new BadRequestError(
          "This running Job session does not accept mid-run messages on its host or agent",
        );
      }

      const userMessage = await this.messages.create({
        roomId: room.id,
        authorId: user.id,
        body,
        references: parsed.references,
        ...(attachments.length ? { attachments } : {}),
        ...(input.wake ? { wake: input.wake } : {}),
        ...(input.idempotencyKey
          ? { idempotencyKey: input.idempotencyKey }
          : {}),
      });
      await this.rooms.updateById(room.id, {
        updatedAt: this.dateTime.nowISOString(),
      });

      try {
        await this.hostJobService.poke(job.id, deliveryText, user.id);
      } catch (error) {
        await this.messages.deleteById(userMessage.id);
        throw error;
      }

      const decoratedMessage = this.messageService.toResource(userMessage, {
        mentions: [],
        reactions: [],
        attachments: uploadedFiles.map((file) => ({
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          url: `/api/files/${file.id}`,
        })),
      });
      await this.live.send(audience, {
        type: "message.created",
        projectId,
        roomId: room.id,
        message: decoratedMessage,
      });
      return { roomId: room.id, message: decoratedMessage };
    }

    if (!HOST_JOB_TERMINAL.includes(job.status)) {
      throw new BadRequestError(
        `Cannot send a message while the job is ${job.status}`,
      );
    }

    // Terminal status (`succeeded`, `failed`, `timed_out`, `cancelled`):
    // persist the reply message, resume the job in the same machine, workspace,
    // and branch (rolling back the message if resume is refused, e.g. merged
    // branch or offline host).
    const userMessage = await this.messages.create({
      roomId: room.id,
      authorId: user.id,
      body,
      references: parsed.references,
      ...(attachments.length ? { attachments } : {}),
      ...(input.wake ? { wake: input.wake } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    });

    const decoratedMessage = this.messageService.toResource(userMessage, {
      mentions: [],
      reactions: [],
      attachments: uploadedFiles.map((file) => ({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        url: `/api/files/${file.id}`,
      })),
    });

    // Broadcast the user's reply before `resumeFromReply` creates and
    // broadcasts the continuation answer so live clients always see them in
    // chronological order; emit `message.deleted` if resume is refused.
    await this.live.send(audience, {
      type: "message.created",
      projectId,
      roomId: room.id,
      message: decoratedMessage,
    });

    let resumedJobId: string;
    try {
      const resumed = await this.jobSessions.resumeFromReply({
        projectId,
        job,
        user,
        replyText: deliveryText,
        replyMessageId: userMessage.id,
      });
      resumedJobId = resumed.jobId;
    } catch (error) {
      await this.messages.deleteById(userMessage.id);
      await this.live.send(audience, {
        type: "message.deleted",
        projectId,
        roomId: room.id,
        messageId: userMessage.id,
      });
      throw error;
    }

    const recentAnswers = await this.messages.findMany({
      where: { roomId: { eq: room.id }, agent: { eq: room.agent ?? "job" } },
      orderBy: [{ column: "id", direction: "desc" }],
      limit: 5,
    });
    const newAnswer = recentAnswers.find(
      (msg) => msg.agentRun?.jobId === resumedJobId,
    );

    // Written by this request and seen by nobody yet, so it has no mention or
    // reaction to read; a file only when its job ended at once.
    const answer =
      newAnswer &&
      (newAnswer.attachments?.length
        ? (await this.messageService.decorate([newAnswer]))[0]
        : this.messageService.toResource(newAnswer, {
            mentions: [],
            reactions: [],
            attachments: [],
          }));

    return {
      roomId: room.id,
      message: decoratedMessage,
      ...(answer ? { answer } : {}),
    };
  }

  protected async buildJobSessionResource(
    projectId: number,
    room: ChatRoom,
    userId: string,
  ): Promise<AssistantSessionResource> {
    const customTitle = room.title?.trim() || undefined;
    const job = room.hostJobId
      ? await this.hostJobRows.findOne({
          where: { id: { eq: room.hostJobId } },
        })
      : undefined;
    if (!job) {
      return {
        agent: room.agent ?? "job",
        ...(customTitle ? { title: customTitle } : {}),
        model: "default",
        availableModels: [],
        source: "none",
        defaultSource: "none",
        sourceOverride: null,
        modelOverride: null,
        skills: [],
        warm: false,
        activeStatus: "idle",
      };
    }

    const [machine, resolvedModel, runners, steerPermission] =
      await Promise.all([
        job.machineId
          ? this.machineRows.findOne({
              where: { id: { eq: job.machineId } },
            })
          : Promise.resolve(undefined),
        this.hostJobService.modelOf(job).catch(() => undefined),
        job.machineId
          ? this.hostJobService.runnersOf(job.machineId).catch(() => undefined)
          : Promise.resolve(undefined),
        this.jobSessions.permissionForJob(projectId, {
          id: job.id,
          projectId: job.projectId,
          machineId: job.machineId ?? undefined,
          kind: job.kind,
          status: job.status,
          startedBy: job.startedBy ?? undefined,
          subjectType: job.subjectType ?? undefined,
          subjectId: job.subjectId ?? undefined,
          queuedAt: job.queuedAt,
          startedAt: job.startedAt ?? undefined,
          endedAt: job.endedAt ?? undefined,
          input: job.input,
          prompt: job.prompt ?? undefined,
          args: job.args ?? undefined,
          cause: job.cause ?? undefined,
        }),
      ]);
    const canSteer = await this.projectSecurity.holds(
      projectId,
      userId,
      steerPermission,
    );

    const sourceMode = job.input.source?.mode ?? "none";
    const branch = job.input.source?.branch ?? job.input.source?.ref;
    const isActive = job.status === "queued" || job.status === "running";
    const pokeable = this.hostJobService.pokeable(job, runners?.tools);
    const jobTitle = this.jobTitleOf(job);

    return {
      agent: room.agent ?? "job",
      ...(customTitle ? { title: customTitle } : {}),
      ...(machine?.slug ? { machineSlug: machine.slug } : {}),
      ...(job.input.agent ? { runner: job.input.agent } : {}),
      ...(job.input.agentAccount?.name
        ? { accountName: job.input.agentAccount.name }
        : {}),
      model: resolvedModel ?? job.input.model ?? "default",
      modelOverride: null,
      availableModels: [],
      source: sourceMode,
      defaultSource: sourceMode,
      sourceOverride: null,
      skills: [],
      ...(job.input.workspace ? { workspace: job.input.workspace } : {}),
      ...(branch ? { ref: branch } : {}),
      ...(job.commit ? { commit: job.commit } : {}),
      warm: this.isWarm(job),
      ...(job.turns !== undefined ? { turns: job.turns } : {}),
      ...(job.inputTokens !== undefined
        ? { contextTokens: job.inputTokens }
        : {}),
      jobId: job.id,
      activeStatus: (await this.waitingJobRooms([room.id])).has(room.id)
        ? "paused"
        : isActive
          ? "running"
          : "idle",
      hostJob: {
        id: job.id,
        status: job.status,
        ...(HostJobStateService.awaitsMachine(job)
          ? { awaitsMachine: true }
          : {}),
        ...(job.prompt ? { prompt: job.prompt } : {}),
        ...(jobTitle ? { title: jobTitle } : {}),
        ...(job.args?.length ? { args: job.args } : {}),
        ...(job.cause ? { cause: job.cause } : {}),
        ...(branch ? { branch } : {}),
        queuedAt: job.queuedAt,
        ...(job.startedAt ? { startedAt: job.startedAt } : {}),
        ...(job.endedAt ? { endedAt: job.endedAt } : {}),
        ...(job.costUsd !== undefined ? { costUsd: job.costUsd } : {}),
        ...(job.inputTokens !== undefined
          ? { inputTokens: job.inputTokens }
          : {}),
        ...(job.outputTokens !== undefined
          ? { outputTokens: job.outputTokens }
          : {}),
        ...(job.cacheReadTokens !== undefined
          ? { cacheReadTokens: job.cacheReadTokens }
          : {}),
        ...(job.cacheWriteTokens !== undefined
          ? { cacheWriteTokens: job.cacheWriteTokens }
          : {}),
        ...(job.turns !== undefined ? { turns: job.turns } : {}),
        ...(pokeable ? { pokeable: true } : {}),
        canSteer,
        steerPermission,
      },
    };
  }

  /**
   * A job session's title: its prompt's title, then the args it ran on or,
   * for a run with no args, what it covers (#Q5887, "Triage · 2 feedback,
   * 1 error"). The title is the one the job recorded; an older job reads the
   * built-in's, and a prompt nobody can name shows its key.
   */
  protected jobTitleOf(job: TitledJob | undefined): string | undefined {
    if (!job) return undefined;
    if (!job.prompt) return undefined;
    const about = job.input.about;
    const title =
      about?.title ?? this.prompts.get(job.prompt)?.title ?? job.prompt;
    const argParts = (job.args ?? [])
      .map((arg) => {
        const ref = arg.reference ?? arg.value;
        return arg.title ? `${ref} ${arg.title}` : ref;
      })
      .filter(Boolean);
    if (!argParts.length) {
      if (about?.feedback) argParts.push(`${about.feedback} feedback`);
      if (about?.errors) {
        argParts.push(`${about.errors} error${about.errors === 1 ? "" : "s"}`);
      }
    }
    const full = argParts.length ? `${title} · ${argParts.join(", ")}` : title;
    return full.slice(0, ChatPersonalRoomService.TITLE_LENGTH);
  }

  /**
   * A member may talk to the project's bots (#Q5697): `project:read`, whether
   * or not Chat is on. `chat:*` stays Chat's, for rooms and direct messages.
   */
  protected async assertBotRead(
    projectId: number,
    userId: string,
  ): Promise<void> {
    if (
      !(await this.projectSecurity.holds(projectId, userId, "project:read"))
    ) {
      throw new ForbiddenError(
        "Talking to the project's bots requires the project:read permission",
      );
    }
  }

  protected async assertPromptsMachineRead(
    projectId: number,
    userId: string,
    bot?: string,
  ): Promise<void> {
    await this.projectSecurity.assertCapability(projectId, "prompts");
    // A job-mode bot whose `needs` the project lacks (#E240) is not there.
    if (bot && !(await this.builtinBots.usableIn(projectId, bot))) {
      throw new NotFoundError(`No bot @${bot} in this project`);
    }
    if (
      !(await this.projectSecurity.holds(projectId, userId, "machine:read"))
    ) {
      throw new ForbiddenError(
        "Accessing Job sessions requires the machine:read permission",
      );
    }
  }

  /**
   * A Job session's host job, as the wakes read its status (#Q5803).
   */
  public async hostJobOf(jobId: string) {
    return this.hostJobs.get(jobId);
  }

  /**
   * The member's own Agents session room, as its page reads it (#Q5803): a
   * Job session needs `prompts` and `machine:read`, a Lore or custom-bot
   * session `project:read` (#Q5697) and to be the member's own. Throws
   * otherwise.
   */
  public async sessionRoom(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<ChatRoom> {
    const raw = await this.roomService.roomById(roomId);
    if (!raw || raw.projectId !== projectId) {
      throw new NotFoundError("Room not found");
    }
    if (ChatRoomService.isJobRoom(raw)) {
      await this.assertPromptsMachineRead(projectId, userId);
      return raw;
    }
    await this.assertBotRead(projectId, userId);
    return this.personalRoom(projectId, roomId, userId);
  }

  protected async personalRoom(
    projectId: number,
    roomId: string,
    userId: string,
  ): Promise<ChatRoom> {
    const room = await this.roomService.visibleRoom(projectId, roomId, userId);
    if (room.personalOf !== userId) {
      throw new NotFoundError("Room not found");
    }
    return room;
  }

  protected async liveAgent(
    projectId: number,
    agentId: string,
  ): Promise<Bot | undefined> {
    // A built-in's handle is no row id (#E240), and Postgres refuses to
    // compare one with a uuid column.
    if (!ChatPersonalRoomService.UUID.test(agentId)) return undefined;
    const row = await this.agents.findOne({
      where: {
        id: { eq: agentId },
        projectId: { eq: projectId },
        builtin: { eq: false },
      },
    });
    return row ?? undefined;
  }

  protected assertCanChat(user: UserAccountToken): void {
    const check = this.security.checkUserPermission(
      user,
      LorePermissions.AI_CHAT,
    );
    if (!check.isAuthorized) {
      throw new ForbiddenError(
        "Your role does not allow talking to the assistant",
      );
    }
  }
}
