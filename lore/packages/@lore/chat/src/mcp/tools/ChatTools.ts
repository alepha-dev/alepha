import { ProjectRoster } from "@lore/core/api";
import { AttachmentContentService, ProjectTools } from "@lore/core/mcp";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError, NotFoundError } from "alepha/server";

import { ChatMessageController } from "../../api/controllers/ChatMessageController.ts";
import { ChatRoomController } from "../../api/controllers/ChatRoomController.ts";
import { ChatCredentials } from "../../api/services/ChatCredentials.ts";

/**
 * Chat from an agent (#E161, #Q3933): the rooms, a room's messages and a
 * message sent as the caller. Each pairs with a `lore chat ...` command. The
 * project's bots are `BotTools`'.
 *
 * They call the API's own actions, so its rules are theirs: a private room
 * the caller is not in does not exist here either, and a sent `@lore` starts
 * a run with the caller's rights, under the same pin and limits as the web.
 */
export class ChatTools {
  protected readonly rooms = $inject(ChatRoomController);
  protected readonly credentials = $inject(ChatCredentials);
  protected readonly messages = $inject(ChatMessageController);
  protected readonly projectTools = $inject(ProjectTools);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly attachmentContent = $inject(AttachmentContentService);

  protected readonly projectParams = {
    project: z
      .integer()
      .describe("Project ID. Required if project_name is not provided.")
      .optional(),
    project_name: z
      .string()
      .describe("Project name (case-insensitive). Alternative to `project`.")
      .optional(),
  };

  chat_room_list = $tool({
    description:
      "List the chat rooms of a project you can see: open rooms and the private rooms you are in, with how many messages and mentions of you are unread in each.",
    title: "List chat rooms",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({ ...this.projectParams }),
      result: z.object({
        rooms: z.array(
          z.object({
            name: z.text(),
            private: z.boolean(),
            archived: z.boolean(),
            joined: z.boolean(),
            unread: z.integer(),
            mentions: z.integer(),
            direct: z.text().optional(),
          }),
        ),
      }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      const [rooms, unread] = await Promise.all([
        this.rooms.listChatRooms({ params: { projectId } }),
        this.messages.getChatUnreadCounts({ params: { projectId } }),
      ]);
      const counts = new Map(unread.items.map((row) => [row.roomId, row]));
      return {
        rooms: rooms.items.map((room) => ({
          name: room.name,
          private: room.private,
          archived: !!room.archivedAt,
          joined: room.joined,
          unread: counts.get(room.id)?.unread ?? 0,
          mentions: counts.get(room.id)?.mentions ?? 0,
          ...(room.direct
            ? { direct: room.direct.handle ?? room.direct.userId }
            : {}),
        })),
      };
    },
  });

  chat_message_list = $tool({
    description:
      "Read a chat room's or direct message's latest messages, newest first. Pass either `room` or `to` (a member's handle). Pass `before` (a message id from the last page) for the page before it.",
    title: "Read chat messages",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({
        room: z
          .string()
          .describe("The room's name, as chat_room_list gives it: `general`.")
          .optional(),
        to: z
          .string()
          .describe(
            "A project member's handle (e.g. `alice` or `@alice`) to read your direct messages with them, in place of `room`.",
          )
          .optional(),
        before: z
          .string()
          .describe("A message id: return the messages older than it.")
          .optional(),
        limit: z
          .integer()
          .min(1)
          .max(100)
          .describe("How many, 50 by default.")
          .optional(),
        ...this.projectParams,
      }),
      result: z.object({
        messages: z.array(
          z.object({
            id: z.text(),
            author: z.text(),
            // A message, not a label: `z.text()` caps at 255 (#Q4334).
            body: z.text({ size: "rich" }),
            createdAt: z.text(),
            edited: z.boolean(),
            deleted: z.boolean(),
            replyTo: z
              .text()
              .describe("The id of the message it replies to.")
              .optional(),
          }),
        ),
        hasMore: z.boolean(),
      }),
    },
    handler: async ({ params }) => {
      const target = await this.roomOrDirect(params, false);
      if (!target) {
        return { messages: [], hasMore: false };
      }
      const { projectId, roomId } = target;
      const page = await this.messages.listChatMessages({
        params: { projectId, roomId },
        query: {
          ...(params.before ? { before: params.before } : {}),
          ...(params.limit ? { limit: params.limit } : {}),
        },
      });
      return {
        messages: page.items.map((message) => ({
          id: message.id,
          author:
            message.agentName ??
            message.agent ??
            message.authorId ??
            "a removed member",
          // A bot's cards read as text after its words (#E249).
          body: [message.body, message.cardsText].filter(Boolean).join("\n\n"),
          createdAt: message.createdAt,
          edited: !!message.editedAt,
          deleted: !!message.deletedAt,
          ...(message.replyTo ? { replyTo: message.replyTo.id } : {}),
        })),
        hasMore: page.hasMore,
      };
    },
  });

  /**
   * Open a file attached to a chat message (#Q5160): what a bot
   * calls to look at the image a member sent it. Allowed in every chat
   * (`ChatToolPolicy.ATTACHMENT_TOOL`).
   */
  chat_attachment_get = $tool({
    description:
      "Open a file attached to a chat message in a room you can see, by its id. An image comes back inline as an image you can look at, a text-like file (txt, csv, json, markdown) decoded, anything else as a note naming it. A chat turn names the files the member attached with their ids.",
    title: "Get chat attachment",
    annotations: { readOnlyHint: true, idempotentHint: true },
    rules: {
      "response.too-large": {
        limit: 16 * 1024 * 1024,
        reason:
          "Chat attachments up to 10 MiB are returned inline as base64 MCP content blocks (~13.3 MiB plus JSON-RPC envelope)",
      },
    },
    schema: {
      params: z.object({
        file: z
          .string()
          .describe("The file's id, as the message or the turn names it."),
        ...this.projectParams,
      }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      const file = await this.messages.getChatAttachment({
        params: { projectId, fileId: params.file },
      });
      return this.attachmentContent.render(file);
    },
  });

  chat_message_send = $tool({
    description:
      "Post a message in a chat room or direct message, as you. Pass either `room` or `to` (a member's handle; opens the direct room on first send). Markdown, 4000 characters at most. `@name` mentions a member who can see the room and notifies them; `@lore`, or a bot's handle (bot_list), asks that bot, which answers in the room with your rights. `#Q12` references link. `reply_to` answers one message: it is quoted above yours, and its author is pinged as by a mention unless `silent`.",
    title: "Send a chat message",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: z.object({
        room: z.string().describe("The room's name: `general`.").optional(),
        to: z
          .string()
          .describe(
            "A project member's handle (e.g. `alice` or `@alice`) to send a direct message to, in place of `room`.",
          )
          .optional(),
        body: z.string().describe("The message, in Markdown."),
        reply_to: z
          .string()
          .describe(
            "The id of the message this one replies to, in the same room, as chat_message_list gives it.",
          )
          .optional(),
        silent: z
          .boolean()
          .describe(
            "With `reply_to`: do not ping the author of the message replied to. A bot replied to silently does not answer.",
          )
          .optional(),
        ...this.projectParams,
      }),
      result: z.object({ id: z.text() }),
    },
    handler: async ({ params }) => {
      if (params.silent && !params.reply_to) {
        throw new BadRequestError("`silent` goes with `reply_to`.");
      }
      const target = await this.roomOrDirect(params, true);
      const { projectId, roomId } = target!;
      // A bot never posts a credential a tool answered it (#Q5896).
      const mask = await this.credentials.maskOfCall();
      const sent = await this.messages.sendChatMessage({
        params: { projectId, roomId },
        body: {
          body: mask?.text(params.body) ?? params.body,
          ...(params.reply_to
            ? { replyTo: params.reply_to, ping: !params.silent }
            : {}),
        },
      });
      return { id: sent.id };
    },
  });

  /**
   * Resolve either a named room or a direct message with a member handle
   * (`to`). When `createIfMissing` is true (send), opens the direct room on
   * first send; when false (list), returns `undefined` if no direct room exists
   * yet so read-only calls create nothing.
   */
  protected async roomOrDirect(
    params: {
      room?: string;
      to?: string;
      project?: number;
      project_name?: string;
    },
    createIfMissing: boolean,
  ): Promise<{ projectId: number; roomId: string } | undefined> {
    if (params.room && params.to) {
      throw new BadRequestError("Pass either `room` or `to`, not both.");
    }
    if (!params.room && !params.to) {
      throw new BadRequestError("Pass `room` or `to`.");
    }
    if (params.room) {
      return this.room({
        room: params.room,
        project: params.project,
        project_name: params.project_name,
      });
    }
    const projectId = await this.projectTools.resolveProjectId(
      params.project,
      params.project_name,
    );
    const wanted = params.to!.trim().replace(/^@/, "").toLowerCase();
    const roster = await this.roster.of(projectId);
    const member = roster.find(
      (it) =>
        it.name.toLowerCase() === wanted ||
        it.userId.toLowerCase() === wanted ||
        it.label.toLowerCase() === wanted,
    );
    if (!member) {
      throw new NotFoundError(`Member "${params.to}" not found`);
    }
    if (createIfMissing) {
      const direct = await this.rooms.openDirectChatRoom({
        params: { projectId },
        body: { userId: member.userId },
      });
      return { projectId, roomId: direct.id };
    }
    const rooms = await this.rooms.listChatRooms({ params: { projectId } });
    const existing = rooms.items.find(
      (it) => it.direct?.userId === member.userId,
    );
    if (!existing) {
      return undefined;
    }
    return { projectId, roomId: existing.id };
  }

  /**
   * A room by its name, among those the caller can see: a private room they
   * are not in is as unknown here as it is everywhere.
   */
  protected async room(params: {
    room: string;
    project?: number;
    project_name?: string;
  }): Promise<{ projectId: number; roomId: string }> {
    const projectId = await this.projectTools.resolveProjectId(
      params.project,
      params.project_name,
    );
    const rooms = await this.rooms.listChatRooms({ params: { projectId } });
    const room = rooms.items.find(
      (it) => it.name === params.room.replace(/^#/, "").toLowerCase(),
    );
    if (!room) {
      throw new NotFoundError(
        `No room named "${params.room}" here that you can see: chat_room_list gives their names.`,
      );
    }
    return { projectId, roomId: room.id };
  }
}
