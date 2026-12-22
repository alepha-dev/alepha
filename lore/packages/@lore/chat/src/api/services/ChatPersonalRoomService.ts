import { randomUUID } from "node:crypto";

import {
  BuiltinBotRegistry,
  HostJobs,
  HostJobService,
  JobSessions,
  LorePermissions,
  ProjectSecurityService,
  PromptRegistry,
} from "@lore/core/api";
import {
  AGENT_MODELS,
  type AgentId,
  HOST_JOB_TERMINAL,
  type HostJob,
  type HostJobStatus,
  hostJobs,
  machines,
  modelBelongsTo,
  projects,
} from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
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
import type { ChatMessageResource } from "../schemas/chatMessageResourceSchema.ts";
import type { ChatMessageWake } from "../schemas/chatMessageWakeSchema.ts";
import { BotEngine } from "./BotEngine.ts";
import { BotRunner } from "./BotRunner.ts";
import { ChatAskService } from "./ChatAskService.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatCardService } from "./ChatCardService.ts";
import { ChatHostPreamble, type ChatPageContext } from "./ChatHostPreamble.ts";
import { ChatHostSessions } from "./ChatHostSessions.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMentionParser } from "./ChatMentionParser.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";
import { JobSessionService } from "./JobSessionService.ts";

export interface AssistantStatusResource {
  enabled: boolean;
  allowed: boolean;
  reason?: "role";
  jobsEnabled?: boolean;
  jobsAllowed?: boolean;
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
  jobStatus?: HostJobStatus;
  prompt?: string;
  hostJobId?: string;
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
   * What `send` throws, as a `ConflictError`, when a wake finds a turn
   * running (#Q5803): the wake waits its turn.
   */
  public static readonly TURN_BUSY = "A turn is running in this session";

  public static readonly MAX_HISTORY = 50;
  public static readonly TITLE_LENGTH = 80;
  public static readonly UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  protected readonly asks = $inject(ChatAskService);
  protected readonly alepha = $inject(Alepha);
  protected readonly jobSessionService = $inject(JobSessionService);
  protected readonly projects = $repository(projects);
  protected readonly ranks = $inject(RankService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly rooms = $repository(chatRooms);
  protected readonly members = $repository(chatRoomMembers);
  protected readonly messages = $repository(chatMessages);
  protected readonly agents = $repository(bots);
  protected readonly sessions = $repository(chatSessions);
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
    // Bots are not Chat's (#Q5697): `project:read` is enough to see them.
    if (await this.projectSecurity.holds(projectId, user.id, "project:read")) {
      const resolved = await this.engine.of(projectId);
      if (resolved.ok) {
        enabled = true;
        allowed = this.security.checkUserPermission(
          user,
          LorePermissions.AI_CHAT,
        ).isAuthorized;
        if (!allowed) {
          reason = "role";
        }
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
      ...(jobsEnabled
        ? { jobsEnabled, jobsAllowed: Boolean(jobsAllowed) }
        : {}),
    };
  }

  /**
   * The member's default personal room with `agentKey` (`"lore"` or a project
   * agent UUID): returns their most recently updated personal room for that
   * pair, or creates one if none exists yet (#Q4900, #Q4902).
   */
  public async defaultRoom(
    projectId: number,
    userId: string,
    agentId?: string,
  ): Promise<ChatRoom> {
    const agentKey = agentId ?? "lore";
    const existing = await this.rooms.findMany({
      where: {
        projectId: { eq: projectId },
        personalOf: { eq: userId },
        agent: { eq: agentKey },
      },
      orderBy: [{ column: "updatedAt", direction: "desc" }],
      limit: 1,
    });
    if (existing[0]) {
      return existing[0];
    }
    return this.createRoom(projectId, userId, agentId);
  }

  /**
   * Creates a new hidden personal room for one float conversation.
   */
  public async createRoom(
    projectId: number,
    userId: string,
    agentId?: string,
    verifiedAgent?: Bot,
  ): Promise<ChatRoom> {
    const agentKey = agentId ?? "lore";
    if (agentId && !verifiedAgent) {
      const agent = await this.liveAgent(projectId, agentId);
      if (!agent) {
        throw new NotFoundError("Agent not found");
      }
    }
    const room = await this.rooms.create({
      projectId,
      name: `personal-${randomUUID()}`,
      private: true,
      createdBy: userId,
      personalOf: userId,
      agent: agentKey,
    });
    await this.members.create({ roomId: room.id, userId });
    return room;
  }

  /**
   * Lists the member's float / Agents conversations in `projectId` for
   * `agentId` (or Lore when omitted), newest activity first (#Q4884, #Q4898,
   * #Q5590).
   *
   * On the first page (`before` omitted), every pinned conversation for this
   * agent is always included even past `MAX_HISTORY`, followed by up to
   * `MAX_HISTORY` unpinned conversations. When `before` is provided, pages
   * older unpinned conversations with `updatedAt < before`.
   */
  public async listConversations(
    projectId: number,
    userId: string,
    agentId?: string,
    before?: string,
  ): Promise<AssistantConversationPage> {
    // Any job-mode bot's sessions (#E240): `job`'s, or another's.
    if (agentId && this.builtinBots.isJobBot(agentId)) {
      return this.listJobConversations(projectId, userId, agentId, before);
    }
    await this.assertBotRead(projectId, userId);
    const agentKey = agentId ?? "lore";
    const baseWhere = {
      projectId: { eq: projectId },
      personalOf: { eq: userId },
      agent: { eq: agentKey },
    };

    const [pinnedRooms, unpinnedPage] = await Promise.all([
      before
        ? Promise.resolve<ChatRoom[]>([])
        : this.rooms.findMany({
            where: {
              ...baseWhere,
              pinnedAt: { isNotNull: true },
            },
            orderBy: [{ column: "pinnedAt", direction: "desc" }],
          }),
      this.rooms.findMany({
        where: {
          ...baseWhere,
          pinnedAt: { isNull: true },
          ...(before ? { updatedAt: { lt: before } } : {}),
        },
        orderBy: [{ column: "updatedAt", direction: "desc" }],
        limit: ChatPersonalRoomService.MAX_HISTORY + 1,
      }),
    ]);

    const hasMore = unpinnedPage.length > ChatPersonalRoomService.MAX_HISTORY;
    const unpinnedRooms = hasMore
      ? unpinnedPage.slice(0, ChatPersonalRoomService.MAX_HISTORY)
      : unpinnedPage;
    const nextCursor = hasMore
      ? unpinnedRooms[unpinnedRooms.length - 1]?.updatedAt
      : undefined;
    const rooms = [...pinnedRooms, ...unpinnedRooms];

    if (rooms.length === 0) {
      return { items: [], hasMore: false };
    }
    const roomIds = rooms.map((r) => r.id);
    const sessionRows = await this.sessions.findMany({
      where: {
        roomId: { inArray: roomIds },
        userId: { eq: userId },
        agentKey: { eq: agentKey },
      },
    });
    const sessionByRoom = new Map(sessionRows.map((s) => [s.roomId, s]));

    const details = await Promise.all(
      rooms.map(async (room) => {
        const session = sessionByRoom.get(room.id);
        const [firstHuman, latest, activeAnswer, liveJob] = await Promise.all([
          this.messages.findMany({
            where: {
              roomId: { eq: room.id },
              authorId: { eq: userId },
              // An image alone says nothing a title could be.
              body: { ne: "" },
              deletedAt: { isNull: true },
            },
            orderBy: [{ column: "id", direction: "asc" }],
            limit: 1,
          }),
          this.messages.findMany({
            where: {
              roomId: { eq: room.id },
              deletedAt: { isNull: true },
            },
            orderBy: [{ column: "id", direction: "desc" }],
            limit: 1,
          }),
          session?.activeAnswerId
            ? this.messages.findOne({
                where: { id: { eq: session.activeAnswerId } },
              })
            : Promise.resolve(undefined),
          session?.jobId
            ? this.hostJobs.get(session.jobId)
            : Promise.resolve(undefined),
        ]);
        const firstLine = firstHuman[0]?.body
          .split("\n")
          .find((line) => line.trim())
          ?.trim()
          .slice(0, ChatPersonalRoomService.TITLE_LENGTH);
        const title = this.titleOf(room) ?? firstLine;
        const runStatus = activeAnswer?.agentRun?.status;
        const status: "running" | "paused" | "idle" =
          runStatus === "running" || runStatus === "paused"
            ? runStatus
            : "idle";
        return {
          id: room.id,
          ...(title ? { title } : {}),
          updatedAt: latest[0]?.createdAt ?? room.updatedAt,
          agent: room.agent ?? "lore",
          status,
          warm: liveJob?.status === "running",
          pinned: Boolean(room.pinnedAt),
          ...(room.pinnedAt ? { pinnedAt: room.pinnedAt } : {}),
        };
      }),
    );

    const pinnedItems = details
      .filter((it) => it.pinned)
      .sort((a, b) =>
        (b.pinnedAt ?? b.updatedAt).localeCompare(a.pinnedAt ?? a.updatedAt),
      );
    const unpinnedItems = details
      .filter((it) => !it.pinned)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return {
      items: [...pinnedItems, ...unpinnedItems],
      hasMore,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  /**
   * Pins or unpins a personal agent session or a `Job` session (#Q5590, #E236).
   * Non-assistant rooms, foreign projects, and other members' personal rooms
   * answer 404.
   */
  public async setConversationPinned(
    projectId: number,
    roomId: string,
    userId: string,
    pinned: boolean,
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
    query: { roomId?: string; agentId?: string },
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

    const [resolved, session] = await Promise.all([
      this.engine.of(projectId, agentRow),
      room
        ? this.sessions.findOne({
            where: {
              roomId: { eq: room.id },
              userId: { eq: user.id },
              agentKey: { eq: agentKey },
            },
          })
        : Promise.resolve(undefined),
    ]);

    const agentCli =
      session?.agentCli ?? (resolved.ok ? resolved.agent : undefined);
    const host = resolved.ok ? resolved.host : undefined;
    const hostModels = agentCli ? host?.hostAgentModels?.[agentCli] : undefined;
    const availableModels = hostModels?.length
      ? hostModels.map((m) => ({ id: m.id, label: m.label ?? m.id }))
      : agentCli && agentCli in AGENT_MODELS
        ? AGENT_MODELS[agentCli as AgentId].map((m) => ({
            id: m.model,
            label: m.alias,
          }))
        : [];

    const defaultSource: "read" | "none" = resolved.ok
      ? resolved.source
      : "none";
    const sourceOverride =
      defaultSource === "none" ? null : (session?.sourceOverride ?? null);
    const source: "read" | "none" =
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

    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    const canReadMachine = project?.organizationId
      ? await this.ranks.can(project.organizationId, "machine:read", user)
      : false;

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

    const runStatus = activeAnswer?.agentRun?.status;
    const activeStatus: "running" | "paused" | "idle" =
      runStatus === "running" || runStatus === "paused" ? runStatus : "idle";

    const title = room && this.titleOf(room);

    return {
      agent: agentKey,
      ...(title ? { title } : {}),
      ...(host?.slug ? { machineSlug: host.slug } : {}),
      ...(agentCli ? { runner: agentCli } : {}),
      ...(resolved.ok && resolved.account?.name
        ? { accountName: resolved.account.name }
        : {}),
      model,
      ...(defaultModel ? { defaultModel } : {}),
      modelOverride,
      availableModels,
      source,
      defaultSource,
      sourceOverride,
      skills,
      ...(session?.workspace ? { workspace: session.workspace } : {}),
      ...(session?.ref ? { ref: session.ref } : {}),
      ...(session?.commit ? { commit: session.commit } : {}),
      warm: liveJob?.status === "running",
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
   * Updates per-conversation narrow-only model/source overrides and recycles
   * any warm live job (#Q5417).
   */
  public async updateSession(
    projectId: number,
    roomId: string,
    user: UserAccountToken,
    patch: {
      modelOverride?: string | null;
      sourceOverride?: "read" | "none" | null;
    },
  ): Promise<AssistantSessionResource> {
    this.assertCanChat(user);
    const room = await this.personalRoom(projectId, roomId, user.id);
    const agentKey = room.agent ?? "lore";
    const agentRow =
      agentKey === "lore"
        ? undefined
        : await this.liveAgent(projectId, agentKey);
    if (agentKey !== "lore" && !agentRow) {
      throw new NotFoundError("This agent no longer exists");
    }
    await this.hostSessions.updateSessionOverrides(
      room,
      user,
      { handle: agentRow?.handle ?? "lore", agent: agentRow },
      patch,
    );
    return this.getSession(projectId, user, { roomId });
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
      sourceOverride?: "read" | "none" | null;
      /**
       * Lore's own message waking the session (#Q5803), never a member's:
       * `ChatSessionWakes` passes it, no endpoint takes it.
       */
      wake?: ChatMessageWake;
    },
  ): Promise<AssistantSendResult> {
    if (input.agentId && this.builtinBots.isJobBot(input.agentId)) {
      throw new BadRequestError(
        "Start a new Job session by running a prompt from the launcher",
      );
    }
    if (input.roomId) {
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
    if (input.sourceOverride === "read") {
      throw new BadRequestError(
        "Source override can only narrow read to none; it cannot widen source mode.",
      );
    }
    const uploadedFiles = await this.messageService.assertOwnUploads(
      attachments,
      user.id,
    );

    let room: ChatRoom;
    let agentRow: Bot | undefined;
    const isNewRoom = !input.roomId;
    if (input.roomId) {
      room = await this.personalRoom(projectId, input.roomId, user.id);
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
      room = await this.createRoom(projectId, user.id, input.agentId, agentRow);
    }

    const resolved = await this.engine.of(projectId, agentRow);
    if (!resolved.ok) {
      throw new BadRequestError(resolved.reason);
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
    if (!isNewRoom && !input.wake && body.trim()) {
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

  protected async listJobConversations(
    projectId: number,
    userId: string,
    bot: string,
    before?: string,
  ): Promise<AssistantConversationPage> {
    await this.assertPromptsMachineRead(projectId, userId, bot);
    const baseWhere = {
      projectId: { eq: projectId },
      personalOf: { isNull: true },
      hostJobId: { isNotNull: true },
      agent: { eq: bot },
    };

    const [pinnedRooms, unpinnedPage] = await Promise.all([
      before
        ? Promise.resolve<ChatRoom[]>([])
        : this.rooms.findMany({
            where: {
              ...baseWhere,
              pinnedAt: { isNotNull: true },
            },
            orderBy: [{ column: "pinnedAt", direction: "desc" }],
          }),
      this.rooms.findMany({
        where: {
          ...baseWhere,
          pinnedAt: { isNull: true },
          ...(before ? { updatedAt: { lt: before } } : {}),
        },
        orderBy: [{ column: "updatedAt", direction: "desc" }],
        limit: ChatPersonalRoomService.MAX_HISTORY + 1,
      }),
    ]);

    const hasMore = unpinnedPage.length > ChatPersonalRoomService.MAX_HISTORY;
    const unpinnedRooms = hasMore
      ? unpinnedPage.slice(0, ChatPersonalRoomService.MAX_HISTORY)
      : unpinnedPage;
    const nextCursor = hasMore
      ? unpinnedRooms[unpinnedRooms.length - 1]?.updatedAt
      : undefined;
    const rooms = [...pinnedRooms, ...unpinnedRooms];

    if (rooms.length === 0) {
      return { items: [], hasMore: false };
    }

    const jobIds = [
      ...new Set(rooms.flatMap((r) => (r.hostJobId ? [r.hostJobId] : []))),
    ];
    const jobRows = jobIds.length
      ? await this.hostJobRows.findMany({
          where: { id: { inArray: jobIds } },
        })
      : [];
    const jobById = new Map(jobRows.map((j) => [j.id, j]));
    const waiting = await this.waitingJobRooms(rooms.map((r) => r.id));

    const details = await Promise.all(
      rooms.map(async (room) => {
        const job = room.hostJobId ? jobById.get(room.hostJobId) : undefined;
        // Defense-in-depth: never list pure `kind: "ci"` jobs in Agents.
        if (job && job.kind !== "agent") {
          return undefined;
        }
        let title = room.title?.trim() || this.jobTitleOf(job);
        if (!title) {
          const firstMsg = await this.messages.findMany({
            where: {
              roomId: { eq: room.id },
              agent: { isNull: true },
              deletedAt: { isNull: true },
            },
            orderBy: [{ column: "id", direction: "asc" }],
            limit: 1,
          });
          title = firstMsg[0]?.body
            .split("\n")
            .find((line) => line.trim())
            ?.trim()
            .slice(0, ChatPersonalRoomService.TITLE_LENGTH);
        }
        const isActive = job?.status === "queued" || job?.status === "running";
        return {
          id: room.id,
          ...(title ? { title } : {}),
          updatedAt: room.updatedAt,
          agent: room.agent ?? bot,
          // A question the job asked waits on a person (#Q5764).
          status: (waiting.has(room.id)
            ? "paused"
            : isActive
              ? "running"
              : "idle") as "running" | "paused" | "idle",
          warm: job?.status === "running",
          pinned: Boolean(room.pinnedAt),
          ...(room.pinnedAt ? { pinnedAt: room.pinnedAt } : {}),
          ...(job?.status ? { jobStatus: job.status } : {}),
          ...(job?.prompt ? { prompt: job.prompt } : {}),
          ...(room.hostJobId ? { hostJobId: room.hostJobId } : {}),
        };
      }),
    );

    const valid = details.filter(
      (item): item is NonNullable<typeof item> => item !== undefined,
    );
    const pinnedItems = valid
      .filter((it) => it.pinned)
      .sort((a, b) =>
        (b.pinnedAt ?? b.updatedAt).localeCompare(a.pinnedAt ?? a.updatedAt),
      );
    const unpinnedItems = valid
      .filter((it) => !it.pinned)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return {
      items: [...pinnedItems, ...unpinnedItems],
      hasMore,
      ...(nextCursor ? { nextCursor } : {}),
    };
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
    const decoratedAnswer = newAnswer
      ? (await this.messageService.decorate([newAnswer]))[0]
      : undefined;

    return {
      roomId: room.id,
      message: decoratedMessage,
      ...(decoratedAnswer ? { answer: decoratedAnswer } : {}),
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
      warm: job.status === "running",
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
  protected jobTitleOf(job: HostJob | undefined): string | undefined {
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
