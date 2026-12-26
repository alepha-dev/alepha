import {
  type ChatRoomAgentOption,
  type ChatRoomPoster,
  type ChatRoomPostReplyInput,
  type ChatRoomPostReplyResult,
  ChatRoomPosts,
  ProjectRecipients,
  ProjectSecurityService,
  PromptRegistry,
} from "@lore/core/api";
import { agentSupportsChat } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { type Bot, bots } from "../entities/bots.ts";
import { chatMessages } from "../entities/chatMessages.ts";
import { chatRoomMembers } from "../entities/chatRoomMembers.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { dailyBriefPromptText } from "../prompts/dailyBriefPrompt.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatHostSessions } from "./ChatHostSessions.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMentionParser } from "./ChatMentionParser.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatPersonalRoomService } from "./ChatPersonalRoomService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";

/**
 * Connects `@lore/chat` to `@lore/prompts` through `@lore/core/api` ports
 * (`PromptRegistry` + `ChatRoomPosts`) with zero cross-package imports
 * (#E202, #Q4900):
 *
 * - Registers the `room` prompt arg type (visible project rooms + `"personal"`).
 * - Registers the built-in `daily-brief` prompt (off/manual by default), a
 *   `@triager` run whose `room` is optional (#Q5704).
 * - Posts succeeded prompt-run replies into the resolved room as `chatAgent`
 *   (else `@lore`), verifying room access at post time and seeding
 *   `chat_sessions` with the prompt job's exact `workspace` for `--resume`.
 *   `"personal"` is the starter's session for that prompt alone (#Q6373).
 */
export class ChatPromptBridge implements ChatRoomPoster {
  public static readonly PERSONAL = "personal";

  /**
   * The built-in bot `daily-brief` runs as (#Q5704), registered by Plan:
   * named by handle, since Chat never imports Plan.
   */
  public static readonly TRIAGE_BOT = "triager";

  protected readonly registry = $inject(PromptRegistry);
  protected readonly posts = $inject(ChatRoomPosts);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly recipients = $inject(ProjectRecipients);
  protected readonly roomService = $inject(ChatRoomService);
  protected readonly personalRooms = $inject(ChatPersonalRoomService);
  protected readonly hostSessions = $inject(ChatHostSessions);
  protected readonly messageService = $inject(ChatMessageService);
  protected readonly parser = $inject(ChatMentionParser);
  protected readonly audience = $inject(ChatAudience);
  protected readonly live = $inject(ChatLive);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly rooms = $repository(chatRooms);
  protected readonly members = $repository(chatRoomMembers);
  protected readonly messages = $repository(chatMessages);
  protected readonly agents = $repository(bots);

  constructor() {
    this.posts.register(this);

    this.registry.registerArg({
      type: "room",
      permission: "chat:read",
      // A room exists only with Chat on: `daily-brief`'s optional room is
      // left out with Chat off, and the brief still runs (#Q5704).
      available: async (project) =>
        this.security.hasCapability(
          await this.security.capabilitiesOf(project.id),
          "chat",
        ),
      resolve: async ({ project, value, userId }) =>
        this.resolveRoomArg(project.id, value, userId),
    });

    this.registry.registerOptions("room", async (projectId, _accepts, userId) =>
      this.roomArgOptions(projectId, userId),
    );

    // A `@triager` session (#Q5704), Chat on or off: the room is optional,
    // and the reply is posted there only when one is given.
    this.registry.register({
      name: "daily-brief",
      title: "Daily brief",
      description:
        "Summarize what moved since yesterday, what waits on a person, and what is overdue, and post it into a chat room when one is given.",
      args: [{ name: "room", type: "room", optional: true }],
      source: "none",
      permission: "machine:read",
      bot: ChatPromptBridge.TRIAGE_BOT,
      text: dailyBriefPromptText,
      oneShot: true,
    });
  }

  /**
   * The project's own bots, Chat on or off (#Q5697): a bot is not Chat's.
   */
  public async listAgents(projectId: number): Promise<ChatRoomAgentOption[]> {
    const rows = await this.agents.findMany({
      where: {
        projectId: { eq: projectId },
        builtin: { eq: false },
      },
      orderBy: [{ column: "handle", direction: "asc" }],
    });
    return rows.flatMap((row) =>
      row.handle ? [{ handle: row.handle, name: row.name }] : [],
    );
  }

  public async postPromptReply(
    input: ChatRoomPostReplyInput,
  ): Promise<ChatRoomPostReplyResult> {
    const capabilities = await this.security.capabilitiesOf(input.projectId);
    if (!this.security.hasCapability(capabilities, "chat")) {
      return { posted: false, reason: "Chat is turned off on this project" };
    }

    const refusal = await this.recipients.refusal(
      input.projectId,
      input.startedBy,
      "chat:write",
    );
    if (refusal) {
      return { posted: false, reason: refusal };
    }

    const wantedHandle =
      input.agentHandle?.trim().replace(/^@/, "").toLowerCase() || "lore";
    const agentRow =
      wantedHandle === "lore"
        ? undefined
        : await this.agents.findOne({
            where: {
              projectId: { eq: input.projectId },
              handle: { eq: wantedHandle },
              builtin: { eq: false },
            },
          });
    const agentHandle = agentRow?.handle ?? "lore";
    const agentKey = agentRow?.id ?? "lore";

    const roomResult = await this.resolveTargetRoom(input, agentRow);
    if (!roomResult.ok) {
      return { posted: false, reason: roomResult.reason };
    }
    const room = roomResult.room;

    const body = input.body.trim();
    const parsed = this.parser.parse(body, [], []);
    const message = await this.messages.create({
      roomId: room.id,
      agent: agentHandle,
      ...(agentRow ? { agentId: agentRow.id } : {}),
      body,
      references: parsed.references,
      agentRun: {
        status: "done",
        mentionerId: input.startedBy,
        jobId: input.jobId,
      },
    });
    await this.rooms.updateById(room.id, {
      updatedAt: this.dateTime.nowISOString(),
    });

    const [decorated] = await this.messageService.decorate([message]);
    if (decorated) {
      const recipients = await this.audience.of(room);
      await this.live.send(recipients, {
        type: "message.created",
        projectId: input.projectId,
        roomId: room.id,
        message: decorated,
      });
    }

    if (
      input.sessionId &&
      input.hostId &&
      input.workspace &&
      input.agentCli &&
      agentSupportsChat(input.agentCli)
    ) {
      await this.hostSessions.seedPromptSession({
        projectId: input.projectId,
        roomId: room.id,
        userId: input.startedBy,
        agentKey,
        sessionId: input.sessionId,
        hostId: input.hostId,
        agentCli: input.agentCli,
        workspace: input.workspace,
        lastMessageId: message.id,
      });
    }

    return { posted: true, roomId: room.id, messageId: message.id };
  }

  protected async resolveRoomArg(
    projectId: number,
    value: string,
    userId?: string,
  ): Promise<{ fields: Record<string, string | number> } | undefined> {
    const capabilities = await this.security.capabilitiesOf(projectId);
    if (!this.security.hasCapability(capabilities, "chat")) {
      return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (trimmed.toLowerCase() === ChatPromptBridge.PERSONAL) {
      return {
        fields: {
          id: ChatPromptBridge.PERSONAL,
          name: ChatPromptBridge.PERSONAL,
          reference: "personal session",
        },
      };
    }
    const wantedName = trimmed.replace(/^#/, "").toLowerCase();
    if (userId) {
      const visible = await this.roomService.visibleRooms(projectId, userId);
      const hit = visible.find(
        (room) =>
          !room.archivedAt &&
          (room.id === trimmed || room.name.toLowerCase() === wantedName),
      );
      if (!hit) return undefined;
      return {
        fields: {
          id: hit.id,
          name: hit.name,
          reference: `#${hit.name}`,
        },
      };
    }
    const openRooms = await this.rooms.findMany({
      where: {
        projectId: { eq: projectId },
        private: { eq: false },
        personalOf: { isNull: true },
        archivedAt: { isNull: true },
      },
    });
    const hit = openRooms.find(
      (room) => room.id === trimmed || room.name.toLowerCase() === wantedName,
    );
    if (!hit) return undefined;
    return {
      fields: {
        id: hit.id,
        name: hit.name,
        reference: `#${hit.name}`,
      },
    };
  }

  protected async roomArgOptions(
    projectId: number,
    userId?: string,
  ): Promise<Array<{ value: string; label: string }>> {
    const capabilities = await this.security.capabilitiesOf(projectId);
    if (!this.security.hasCapability(capabilities, "chat")) {
      return [];
    }
    const list = userId
      ? (await this.roomService.visibleRooms(projectId, userId)).filter(
          (room) => !room.archivedAt,
        )
      : await this.rooms.findMany({
          where: {
            projectId: { eq: projectId },
            private: { eq: false },
            personalOf: { isNull: true },
            archivedAt: { isNull: true },
          },
          orderBy: [{ column: "name", direction: "asc" }],
        });
    return [
      {
        value: ChatPromptBridge.PERSONAL,
        label: "Personal (a session of its own)",
      },
      ...list.map((room) => ({ value: room.id, label: `#${room.name}` })),
    ];
  }

  protected async resolveTargetRoom(
    input: ChatRoomPostReplyInput,
    agent?: Bot,
  ): Promise<{ ok: true; room: ChatRoom } | { ok: false; reason: string }> {
    const { projectId, roomId, startedBy: userId } = input;
    if (roomId.trim().toLowerCase() === ChatPromptBridge.PERSONAL) {
      // A session of the prompt's own (#Q6373), never the member's latest:
      // the post replaces the agent session of the room it lands in.
      const room = await this.personalRooms.promptRoom(
        projectId,
        userId,
        {
          name: input.prompt.name,
          title:
            input.prompt.title ?? this.registry.get(input.prompt.name)?.title,
        },
        agent,
      );
      return { ok: true, room };
    }
    const room = await this.rooms.findOne({
      where: { id: { eq: roomId }, projectId: { eq: projectId } },
    });
    if (!room) {
      return { ok: false, reason: "the room no longer exists" };
    }
    if (room.archivedAt) {
      return { ok: false, reason: `the room #${room.name} is archived` };
    }
    if (ChatRoomService.isJobRoom(room)) {
      return {
        ok: false,
        reason: "cannot post a prompt reply into a Job session room",
      };
    }
    if (room.personalOf) {
      if (room.personalOf !== userId) {
        return {
          ok: false,
          reason: "the starter does not have access to that personal room",
        };
      }
      return { ok: true, room };
    }
    if (room.private) {
      const member = await this.members.findOne({
        where: { roomId: { eq: room.id }, userId: { eq: userId } },
      });
      if (!member) {
        return {
          ok: false,
          reason: `the starter is no longer a member of the private room #${room.name}`,
        };
      }
    }
    return { ok: true, room };
  }
}
