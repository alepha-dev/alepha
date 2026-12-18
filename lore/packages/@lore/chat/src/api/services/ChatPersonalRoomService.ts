import { randomUUID } from "node:crypto";

import { HostJobs, LorePermissions } from "@lore/core/api";
import {
  AGENT_MODELS,
  type AgentId,
  modelBelongsTo,
  projects,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError, NotFoundError } from "alepha/server";

import { type ChatAgent, chatAgents } from "../entities/chatAgents.ts";
import { chatMessages } from "../entities/chatMessages.ts";
import { chatRoomMembers } from "../entities/chatRoomMembers.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import type { AssistantSessionResource } from "../schemas/assistantSessionResourceSchema.ts";
import type { ChatMessageResource } from "../schemas/chatMessageResourceSchema.ts";
import { ChatAgentEngine } from "./ChatAgentEngine.ts";
import { ChatAgentRunner } from "./ChatAgentRunner.ts";
import { ChatHostPreamble, type ChatPageContext } from "./ChatHostPreamble.ts";
import { ChatHostSessions } from "./ChatHostSessions.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMentionParser } from "./ChatMentionParser.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";

export interface AssistantStatusResource {
  enabled: boolean;
  allowed: boolean;
  reason?: "role";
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
  public static readonly MAX_HISTORY = 50;
  public static readonly TITLE_LENGTH = 80;

  protected readonly projects = $repository(projects);
  protected readonly ranks = $inject(RankService);
  protected readonly rooms = $repository(chatRooms);
  protected readonly members = $repository(chatRoomMembers);
  protected readonly messages = $repository(chatMessages);
  protected readonly agents = $repository(chatAgents);
  protected readonly sessions = $repository(chatSessions);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly preamble = $inject(ChatHostPreamble);
  protected readonly roomService = $inject(ChatRoomService);
  protected readonly messageService = $inject(ChatMessageService);
  protected readonly parser = $inject(ChatMentionParser);
  protected readonly engine = $inject(ChatAgentEngine);
  protected readonly hostSessions = $inject(ChatHostSessions);
  protected readonly runner = $inject(ChatAgentRunner);
  protected readonly live = $inject(ChatLive);
  protected readonly security = $inject(SecurityProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Project-scoped assistant status backed by `ChatAgentEngine.of(projectId)`
   * (#Q4898). Returns `enabled: false` when no host engine resolves, and
   * `allowed: false, reason: "role"` when the caller lacks `ai:chat`.
   */
  public async status(
    projectId: number,
    user: UserAccountToken,
  ): Promise<AssistantStatusResource> {
    const resolved = await this.engine.of(projectId);
    if (!resolved.ok) {
      return { enabled: false, allowed: false };
    }
    const allowed = this.security.checkUserPermission(
      user,
      LorePermissions.AI_CHAT,
    ).isAuthorized;
    return {
      enabled: true,
      allowed,
      ...(allowed ? {} : { reason: "role" as const }),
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
    verifiedAgent?: ChatAgent,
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
        const runStatus = activeAnswer?.agentRun?.status;
        const status: "running" | "paused" | "idle" =
          runStatus === "running" || runStatus === "paused"
            ? runStatus
            : "idle";
        return {
          id: room.id,
          ...(firstLine ? { title: firstLine } : {}),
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
   * Pins or unpins one of the caller's personal agent sessions (#Q5590).
   * Non-personal rooms, foreign projects, and other members' rooms answer 404.
   */
  public async setConversationPinned(
    projectId: number,
    roomId: string,
    userId: string,
    pinned: boolean,
  ): Promise<{ id: string; pinned: boolean; pinnedAt?: string }> {
    const room = await this.personalRoom(projectId, roomId, userId);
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
   * Caller-scoped session metadata, overrides, available models and chat
   * skills for the expanded harness (#E223, #F1611, #Q5417). Works before
   * turn 1 (without `roomId` or without a `chat_sessions` row) by reading the
   * resolved engine defaults.
   */
  public async getSession(
    projectId: number,
    user: UserAccountToken,
    query: { roomId?: string; agentId?: string },
  ): Promise<AssistantSessionResource> {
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

    return {
      agent: agentKey,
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
      pageContext?: ChatPageContext;
      modelOverride?: string | null;
      sourceOverride?: "read" | "none" | null;
    },
  ): Promise<AssistantSendResult> {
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
    let agentRow: ChatAgent | undefined;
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
      },
    );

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
   * Stops the active host turn in a personal room, keeping streamed text.
   */
  public async stop(
    projectId: number,
    roomId: string,
    user: UserAccountToken,
  ): Promise<void> {
    const room = await this.personalRoom(projectId, roomId, user.id);
    await this.hostSessions.stopTurn(room, user.id);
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
  ): Promise<ChatAgent | undefined> {
    const row = await this.agents.findOne({
      where: {
        id: { eq: agentId },
        projectId: { eq: projectId },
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
