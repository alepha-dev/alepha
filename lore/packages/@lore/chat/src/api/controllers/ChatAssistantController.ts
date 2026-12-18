import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action, okSchema } from "alepha/server";

import { assistantSessionResourceSchema } from "../schemas/assistantSessionResourceSchema.ts";
import { chatMessageBodySchema } from "../schemas/chatMessageBodySchema.ts";
import { chatMessageResourceSchema } from "../schemas/chatMessageResourceSchema.ts";
import { ChatPersonalRoomService } from "../services/ChatPersonalRoomService.ts";

/**
 * Project-scoped endpoints for the in-app assistant float (#Q4898).
 *
 * Every action requires the `chat` capability (`$ownsProject({ capability: "chat" })`,
 * review decision Q5 option C): hidden when `chat` is off, backed by hidden
 * personal chat rooms and Agent host sessions (`ChatHostSessions`).
 */
export class ChatAssistantController {
  protected readonly service = $inject(ChatPersonalRoomService);

  protected ownsProject = (requires: string) =>
    $ownsProject({ requires, param: "projectId", capability: "chat" });

  public readonly getAssistantStatus = $action({
    method: "GET",
    path: "/projects/:projectId/chat/assistant/status",
    use: [this.ownsProject("project:read")],
    description:
      "Whether this project has a host engine for the assistant float, and whether the caller may chat (`ai:chat`).",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        enabled: z.boolean(),
        allowed: z.boolean(),
        reason: z.enum(["role"]).optional(),
      }),
    },
    handler: async ({ params, user }) =>
      this.service.status(params.projectId, user!),
  });

  public readonly listAssistantConversations = $action({
    method: "GET",
    path: "/projects/:projectId/chat/assistant/conversations",
    use: [this.ownsProject("chat:read")],
    description:
      "The caller's float / Agents conversations in this project with Lore or a picked project agent, pinned first then newest activity first.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        agentId: z.uuid().optional(),
        before: z.datetime().optional(),
      }),
      response: z.object({
        items: z.array(
          z.object({
            id: z.uuid(),
            title: z.text().optional(),
            updatedAt: z.datetime(),
            agent: z.text(),
            status: z.enum(["running", "paused", "idle"]),
            warm: z.boolean(),
            pinned: z.boolean().optional(),
            pinnedAt: z.datetime().optional(),
          }),
        ),
        hasMore: z.boolean().optional(),
        nextCursor: z.datetime().optional(),
      }),
    },
    handler: async ({ params, query, user }) =>
      this.service.listConversations(
        params.projectId,
        user!.id,
        query.agentId,
        query.before,
      ),
  });

  public readonly setAssistantConversationPinned = $action({
    method: "PATCH",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/pin",
    use: [this.ownsProject("chat:read")],
    description:
      "Pin or unpin one of the caller's personal agent sessions in Agents mode.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        roomId: z.uuid(),
      }),
      body: z.object({
        pinned: z.boolean(),
      }),
      response: z.object({
        id: z.uuid(),
        pinned: z.boolean(),
        pinnedAt: z.datetime().optional(),
      }),
    },
    handler: async ({ params, body, user }) =>
      this.service.setConversationPinned(
        params.projectId,
        params.roomId,
        user!.id,
        body.pinned,
      ),
  });

  public readonly sendAssistantMessage = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/send",
    use: [this.ownsProject("chat:read")],
    description:
      "Send a message in a personal float conversation (creating one when `roomId` is omitted) and start a host session turn.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        roomId: z.uuid().optional(),
        agentId: z.uuid().optional(),
        // Optional with files (#Q5160): a message with an image may have
        // no text.
        body: chatMessageBodySchema.optional(),
        attachments: z.array(z.uuid()).max(10).optional(),
        pageContext: z
          .object({
            route: z.text().optional(),
            page: z.text().optional(),
            data: z.record(z.text(), z.any()).optional(),
          })
          .optional(),
        modelOverride: z.text({ maxLength: 128 }).nullable().optional(),
        sourceOverride: z.enum(["read", "none"]).nullable().optional(),
      }),
      response: z.object({
        roomId: z.uuid(),
        message: chatMessageResourceSchema,
        answer: chatMessageResourceSchema.optional(),
      }),
    },
    handler: async ({ params, body, user }) =>
      this.service.send(params.projectId, user!, body),
  });

  public readonly decideAssistantCall = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/messages/:messageId/decision",
    use: [this.ownsProject("chat:read")],
    description:
      "Approve or deny the risky write a personal float conversation is paused on.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        roomId: z.uuid(),
        messageId: z.uuid(),
      }),
      body: z.object({ decision: z.enum(["approve", "deny"]) }),
      response: okSchema,
    },
    handler: async ({ params, body, user }) => {
      await this.service.decide(
        params.projectId,
        params.roomId,
        params.messageId,
        user!,
        body.decision,
      );
      return { ok: true };
    },
  });

  public readonly getAssistantSession = $action({
    method: "GET",
    path: "/projects/:projectId/chat/assistant/session",
    use: [this.ownsProject("chat:read")],
    description:
      "Caller-scoped session metadata, overrides, available models and chat skills for the expanded assistant harness.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        roomId: z.uuid().optional(),
        agentId: z.uuid().optional(),
      }),
      response: assistantSessionResourceSchema,
    },
    handler: async ({ params, query, user }) =>
      this.service.getSession(params.projectId, user!, query),
  });

  public readonly updateAssistantSession = $action({
    method: "PATCH",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/session",
    use: [this.ownsProject("chat:read")],
    description:
      "Update per-conversation narrow-only model/source overrides and recycle any warm live job.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        roomId: z.uuid(),
      }),
      body: z.object({
        modelOverride: z.text({ maxLength: 128 }).nullable().optional(),
        sourceOverride: z.enum(["read", "none"]).nullable().optional(),
      }),
      response: assistantSessionResourceSchema,
    },
    handler: async ({ params, body, user }) =>
      this.service.updateSession(params.projectId, params.roomId, user!, body),
  });

  public readonly restartAssistantSession = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/restart",
    use: [this.ownsProject("chat:read")],
    description:
      "Restart the warm Bay job for a personal conversation while preserving session history.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        roomId: z.uuid(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.service.restartSession(params.projectId, params.roomId, user!);
      return { ok: true };
    },
  });

  public readonly stopAssistantTurn = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/stop",
    use: [this.ownsProject("chat:read")],
    description:
      "Stop the running host turn in a personal float conversation, keeping whatever already streamed.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        roomId: z.uuid(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.service.stop(params.projectId, params.roomId, user!);
      return { ok: true };
    },
  });
}
