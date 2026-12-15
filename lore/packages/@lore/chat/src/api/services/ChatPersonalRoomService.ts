import { randomUUID } from "node:crypto";

import { LorePermissions } from "@lore/core/api";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError, NotFoundError } from "alepha/server";

import { type ChatAgent, chatAgents } from "../entities/chatAgents.ts";
import { chatMessages } from "../entities/chatMessages.ts";
import { chatRoomMembers } from "../entities/chatRoomMembers.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import type { ChatMessageResource } from "../schemas/chatMessageResourceSchema.ts";
import { ChatAgentEngine } from "./ChatAgentEngine.ts";
import { ChatAgentRunner } from "./ChatAgentRunner.ts";
import { type ChatPageContext } from "./ChatHostPreamble.ts";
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

  protected readonly rooms = $repository(chatRooms);
  protected readonly members = $repository(chatRoomMembers);
  protected readonly messages = $repository(chatMessages);
  protected readonly agents = $repository(chatAgents);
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
  ): Promise<ChatRoom> {
    const agentKey = agentId ?? "lore";
    if (agentId) {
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
   * Lists the member's float conversations in `projectId` for `agentId` (or
   * Lore when omitted), newest activity first (#Q4884, #Q4898).
   */
  public async listConversations(
    projectId: number,
    userId: string,
    agentId?: string,
  ): Promise<AssistantConversationResource[]> {
    const agentKey = agentId ?? "lore";
    const rooms = await this.rooms.findMany({
      where: {
        projectId: { eq: projectId },
        personalOf: { eq: userId },
        agent: { eq: agentKey },
      },
      orderBy: [{ column: "updatedAt", direction: "desc" }],
      limit: ChatPersonalRoomService.MAX_HISTORY,
    });
    if (rooms.length === 0) {
      return [];
    }
    const details = await Promise.all(
      rooms.map(async (room) => {
        const [firstHuman, latest] = await Promise.all([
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
        ]);
        const firstLine = firstHuman[0]?.body
          .split("\n")
          .find((line) => line.trim())
          ?.trim()
          .slice(0, ChatPersonalRoomService.TITLE_LENGTH);
        return {
          id: room.id,
          ...(firstLine ? { title: firstLine } : {}),
          updatedAt: latest[0]?.createdAt ?? room.updatedAt,
          agent: room.agent ?? "lore",
        };
      }),
    );
    return details.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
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
    },
  ): Promise<AssistantSendResult> {
    this.assertCanChat(user);
    const body = input.body ?? "";
    const attachments = input.attachments ?? [];
    if (!body.trim() && attachments.length === 0) {
      throw new BadRequestError("A message needs words or a file");
    }
    await this.messageService.assertOwnUploads(attachments, user.id);

    const room = input.roomId
      ? await this.personalRoom(projectId, input.roomId, user.id)
      : await this.createRoom(projectId, user.id, input.agentId);

    const agentKey = room.agent ?? "lore";
    const agentRow =
      agentKey === "lore"
        ? undefined
        : await this.liveAgent(projectId, agentKey);
    if (agentKey !== "lore" && !agentRow) {
      throw new NotFoundError("This agent no longer exists");
    }

    const resolved = await this.engine.of(projectId, agentRow);
    if (!resolved.ok) {
      throw new BadRequestError(resolved.reason);
    }

    const parsed = this.parser.parse(body, [], []);
    const userMessage = await this.messages.create({
      roomId: room.id,
      authorId: user.id,
      body,
      references: parsed.references,
      ...(attachments.length ? { attachments } : {}),
    });
    await this.rooms.updateById(room.id, {
      updatedAt: this.dateTime.nowISOString(),
    });

    const [decoratedMessage] = await this.messageService.decorate([
      userMessage,
    ]);
    await this.live.send([user.id], {
      type: "message.created",
      projectId,
      roomId: room.id,
      message: decoratedMessage!,
    });

    const started = await this.hostSessions.startTurn(
      room,
      userMessage,
      user,
      {
        handle: agentRow?.handle ?? "lore",
        agent: agentRow,
      },
      { pageContext: input.pageContext },
    );

    const decoratedAnswer =
      started.handled && started.answer
        ? (await this.messageService.decorate([started.answer]))[0]
        : undefined;

    return {
      roomId: room.id,
      message: decoratedMessage!,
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
        deletedAt: { isNull: true },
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
