import { $ownsProject } from "@lore/core/api";
import { dashboardCardResourceSchema } from "@lore/core/schemas";
import { $inject, Alepha, z } from "alepha";
import { $action, okSchema } from "alepha/server";

import { chatMessageBodySchema } from "../schemas/chatMessageBodySchema.ts";
import { chatMessageResourceSchema } from "../schemas/chatMessageResourceSchema.ts";
import { chatReactionSchema } from "../schemas/chatReactionSchema.ts";
import { chatRoomFileResourceSchema } from "../schemas/chatRoomFileResourceSchema.ts";
import { chatRoomLinkResourceSchema } from "../schemas/chatRoomLinkResourceSchema.ts";
import { BotRunner } from "../services/BotRunner.ts";
import { ChatBuckets } from "../services/ChatBuckets.ts";
import { ChatCardPinService } from "../services/ChatCardPinService.ts";
import { ChatCardService } from "../services/ChatCardService.ts";
import { ChatMessageService } from "../services/ChatMessageService.ts";
import { ChatRoomInspectorService } from "../services/ChatRoomInspectorService.ts";

/**
 * The messages of a room (#E161, #Q3926). Gated on the `chat` capability and
 * a `chat:*` permission, then on the room's own privacy rule.
 */
export class ChatMessageController {
  protected readonly service = $inject(ChatMessageService);
  protected readonly inspector = $inject(ChatRoomInspectorService);
  protected readonly alepha = $inject(Alepha);

  protected ownsProject = (requires: string) =>
    $ownsProject({ requires, param: "projectId", capability: "chat" });

  /**
   * A personal bot room or a `Job` session (#Q5697): any member, whether or
   * not Chat or Prompts is on. The service then checks what the room needs:
   * `chat` and `chat:read` for a team room, `prompts` and `machine:read` for
   * a `Job` session, `project:read` (+ `ai:chat` to send) for a bot's.
   */
  protected ownsMember = () =>
    $ownsProject({ requires: "project:read", param: "projectId" });

  protected readonly roomParams = z.object({
    projectId: z.integer(),
    roomId: z.uuid(),
  });

  listChatMessages = $action({
    method: "GET",
    path: "/projects/:projectId/chat/rooms/:roomId/messages",
    use: [this.ownsMember()],
    description:
      "The latest messages of a room, newest first; pass `before` (a message id) for the page before it.",
    schema: {
      params: this.roomParams,
      query: z.object({
        before: z.uuid().optional(),
        limit: z.integer().min(1).max(100).optional(),
      }),
      response: z.object({
        items: z.array(chatMessageResourceSchema),
        hasMore: z.boolean(),
      }),
    },
    handler: async ({ params, query, user }) =>
      this.service.list(params.projectId, params.roomId, user!.id, query),
  });

  listChatRoomFiles = $action({
    method: "GET",
    path: "/projects/:projectId/chat/rooms/:roomId/files",
    use: [this.ownsProject("chat:read")],
    description:
      "Attachments shared in a room, newest first, paged on the server (#Q5602).",
    schema: {
      params: this.roomParams,
      query: z.object({
        offset: z.integer().min(0).optional(),
        limit: z.integer().min(1).max(100).optional(),
      }),
      response: z.object({
        items: z.array(chatRoomFileResourceSchema),
        hasMore: z.boolean(),
      }),
    },
    handler: async ({ params, query, user }) =>
      this.inspector.listFiles(
        params.projectId,
        params.roomId,
        user!.id,
        query,
      ),
  });

  listChatRoomLinks = $action({
    method: "GET",
    path: "/projects/:projectId/chat/rooms/:roomId/links",
    use: [this.ownsProject("chat:read")],
    description:
      "Lore items referenced in a room, each once, most recently mentioned first, paged on the server (#Q5602).",
    schema: {
      params: this.roomParams,
      query: z.object({
        offset: z.integer().min(0).optional(),
        limit: z.integer().min(1).max(100).optional(),
      }),
      response: z.object({
        items: z.array(chatRoomLinkResourceSchema),
        hasMore: z.boolean(),
      }),
    },
    handler: async ({ params, query, user }) =>
      this.inspector.listLinks(
        params.projectId,
        params.roomId,
        user!.id,
        query,
      ),
  });

  sendChatMessage = $action({
    method: "POST",
    path: "/projects/:projectId/chat/rooms/:roomId/messages",
    use: [this.ownsProject("chat:write")],
    description:
      "Post a message in a room, as the caller. Markdown, `@handle` mentions and `#Q12` references; 4000 characters at most. `attachments` are file ids from `uploadChatAttachment`, 10 at most; a message with files may have no text.",
    schema: {
      params: this.roomParams,
      body: z.object({
        body: chatMessageBodySchema.optional(),
        attachments: z.array(z.uuid()).max(10).optional(),
        idempotencyKey: z
          .text({ minLength: 1, maxLength: 64 })
          .optional()
          .describe(
            "A key naming this message across retries, such as a UUID. Sent again with the same key, the message is not posted twice: the stored one is returned.",
          ),
        replyTo: z
          .uuid()
          .optional()
          .describe(
            "The id of the message this one replies to, in the same room. Refused when that message was deleted.",
          ),
        ping: z
          .boolean()
          .optional()
          .describe(
            "Whether a reply pings who wrote the message it answers: a member is notified as by a mention, a bot answers. On by default; `false` for a quiet reply.",
          ),
      }),
      response: chatMessageResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      (
        await this.service.send(
          params.projectId,
          params.roomId,
          user!.id,
          body.body ?? "",
          body.attachments ?? [],
          user,
          body.idempotencyKey,
          body.replyTo
            ? { to: body.replyTo, ping: body.ping !== false }
            : undefined,
        )
      ).message,
  });

  getChatAttachment = $action({
    method: "GET",
    path: "/projects/:projectId/chat/attachments/:fileId",
    use: [this.ownsMember()],
    description:
      "Read one file attached to a chat message of a room you can see, its bytes in base64 (#Q5160).",
    schema: {
      params: z.object({ projectId: z.integer(), fileId: z.uuid() }),
      response: z.object({
        id: z.uuid(),
        name: z.text(),
        mimeType: z.text(),
        size: z.number(),
        data: z.string().describe("Base64-encoded file bytes."),
      }),
    },
    handler: async ({ params, user }) =>
      this.service.attachment(params.projectId, params.fileId, user!),
  });

  uploadChatAttachment = $action({
    method: "POST",
    path: "/projects/:projectId/chat/attachments",
    use: [this.ownsMember()],
    description:
      "Upload a file to attach to the next message you send, 10 MB at most. Pass its id in `sendChatMessage`'s `attachments`.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      // The bucket's own cap: without it the framework's 5 MB default for a
      // multipart file refused anything between 5 and 10 MB.
      body: z.object({
        file: z.file({ maxBytes: ChatBuckets.MAX_SIZE_MB * 1024 * 1024 }),
      }),
      response: z.object({
        id: z.uuid(),
        name: z.text(),
        mimeType: z.text(),
        size: z.number(),
        url: z.text(),
      }),
    },
    handler: async ({ params, body, user }) => {
      await this.service.assertCanUpload(params.projectId, user!);
      // Resolved here, not held as a field: a controller stays pure.
      const file = await this.alepha
        .inject(ChatBuckets)
        .attachments.upload(body.file, { user });
      return {
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        url: `/api/files/${file.id}`,
      };
    },
  });

  decideBotCall = $action({
    method: "POST",
    path: "/projects/:projectId/chat/rooms/:roomId/messages/:messageId/decision",
    use: [this.ownsProject("chat:write")],
    description:
      "Approve or deny the write an agent's answer is waiting on. Only the member who mentioned the agent decides.",
    schema: {
      params: this.roomParams.extend({ messageId: z.uuid() }),
      body: z.object({ decision: z.enum(["approve", "deny"]) }),
      response: okSchema,
    },
    handler: async ({ params, body, user }) => {
      await this.alepha
        .inject(BotRunner)
        .decide(
          params.projectId,
          params.roomId,
          params.messageId,
          user!,
          body.decision,
        );
      return { ok: true };
    },
  });

  pinChatCard = $action({
    method: "POST",
    path: "/projects/:projectId/chat/rooms/:roomId/messages/:messageId/cards/:index/pin",
    // The dashboard's right here, the room's in the service, as for its
    // messages: a personal conversation needs no Chat.
    use: [$ownsProject({ requires: "project:update", param: "projectId" })],
    description:
      "Pin a card a bot showed to a project dashboard, the first unless `dashboardId` names another. Lore copies the card it stored, so everyone who can read the project's dashboard sees it. A card that asks for an answer is refused.",
    schema: {
      params: this.roomParams.extend({
        messageId: z.uuid(),
        index: z.integer().min(0).max(3),
      }),
      body: z.object({ dashboardId: z.integer().optional() }),
      response: dashboardCardResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.alepha
        .inject(ChatCardPinService)
        .pin(
          params.projectId,
          params.roomId,
          params.messageId,
          params.index,
          user!,
          body.dashboardId,
        ),
  });

  answerChatCard = $action({
    method: "POST",
    path: "/projects/:projectId/chat/rooms/:roomId/messages/:messageId/cards/:index/answer",
    // A room's or a personal conversation's: the service checks what the
    // room needs, as for its messages.
    use: [this.ownsMember()],
    description:
      "Answer the input of a card a bot showed under its answer: a button's `posts`, the labels of a `choice`, or a field's or form's `values` by name. Only the member who asked the bot answers, once; the answer is then posted to the bot as their next message.",
    schema: {
      params: this.roomParams.extend({
        messageId: z.uuid(),
        index: z.integer().min(0).max(3),
      }),
      body: z.object({
        posts: z.text({ maxLength: 500 }).optional(),
        choice: z
          .array(z.text({ maxLength: 80 }))
          .max(10)
          .optional(),
        values: z.record(z.text(), z.any()).optional(),
      }),
      response: chatMessageResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.alepha
        .inject(ChatCardService)
        .answer(
          params.projectId,
          params.roomId,
          params.messageId,
          params.index,
          user!,
          body,
        ),
  });

  toggleChatReaction = $action({
    method: "POST",
    path: "/projects/:projectId/chat/rooms/:roomId/messages/:messageId/reactions",
    use: [this.ownsProject("chat:write")],
    description:
      "Add your emoji under a message, or take it back if it is already there.",
    schema: {
      params: this.roomParams.extend({ messageId: z.uuid() }),
      body: z.object({ emoji: chatReactionSchema }),
      response: chatMessageResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.toggleReaction(
        params.projectId,
        params.roomId,
        params.messageId,
        user!.id,
        body.emoji,
      ),
  });

  editChatMessage = $action({
    method: "PATCH",
    path: "/projects/:projectId/chat/rooms/:roomId/messages/:messageId",
    use: [this.ownsProject("chat:write")],
    description: "Edit one of your own messages.",
    schema: {
      params: this.roomParams.extend({ messageId: z.uuid() }),
      body: z.object({ body: chatMessageBodySchema }),
      response: chatMessageResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      (
        await this.service.edit(
          params.projectId,
          params.roomId,
          params.messageId,
          user!.id,
          body.body,
        )
      ).message,
  });

  deleteChatMessage = $action({
    method: "DELETE",
    path: "/projects/:projectId/chat/rooms/:roomId/messages/:messageId",
    use: [this.ownsProject("chat:write")],
    description:
      "Delete a message: your own, or any with chat:manage. It keeps its place and loses its text.",
    schema: {
      params: this.roomParams.extend({ messageId: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.service.remove(
        params.projectId,
        params.roomId,
        params.messageId,
        user!.id,
      );
      return { ok: true };
    },
  });

  markChatRoomRead = $action({
    method: "POST",
    path: "/projects/:projectId/chat/rooms/:roomId/read",
    use: [this.ownsProject("chat:read")],
    description:
      "Mark a room read up to a message. The message must be one of the room's: any other id is refused with a 404 and the read state does not move.",
    schema: {
      params: this.roomParams,
      body: z.object({ messageId: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params, body, user }) => {
      await this.service.markRead(
        params.projectId,
        params.roomId,
        user!.id,
        body.messageId,
      );
      return { ok: true };
    },
  });

  setChatRoomNotifyLevel = $action({
    method: "PUT",
    path: "/projects/:projectId/chat/rooms/:roomId/notify",
    use: [this.ownsProject("chat:write")],
    description:
      "Choose how a room reaches you: `mentions` (the default) or `muted`.",
    schema: {
      params: this.roomParams,
      body: z.object({ level: z.enum(["mentions", "muted"]) }),
      response: okSchema,
    },
    handler: async ({ params, body, user }) => {
      await this.service.setNotifyLevel(
        params.projectId,
        params.roomId,
        user!.id,
        body.level,
      );
      return { ok: true };
    },
  });

  getChatUnreadCounts = $action({
    method: "GET",
    path: "/projects/:projectId/chat/unread",
    use: [this.ownsProject("chat:read")],
    description:
      "Unread messages and unread mentions of the caller, for every room of the project they are in.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        items: z.array(
          z.object({
            roomId: z.uuid(),
            unread: z.integer(),
            mentions: z.integer(),
            /**
             * A muted room still counts in its own row, never in the
             * sidebar's total.
             */
            notifyLevel: z.enum(["mentions", "muted"]),
          }),
        ),
      }),
    },
    handler: async ({ params, user }) => ({
      items: await this.service.unreadCounts(params.projectId, user!.id),
    }),
  });
}
