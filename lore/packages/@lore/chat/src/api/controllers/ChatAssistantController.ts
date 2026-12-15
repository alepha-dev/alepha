import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action, okSchema } from "alepha/server";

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
      "The caller's float conversations in this project with Lore or a picked project agent, newest first.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        agentId: z.uuid().optional(),
      }),
      response: z.object({
        items: z.array(
          z.object({
            id: z.uuid(),
            title: z.text().optional(),
            updatedAt: z.datetime(),
            agent: z.text(),
          }),
        ),
      }),
    },
    handler: async ({ params, query, user }) => ({
      items: await this.service.listConversations(
        params.projectId,
        user!.id,
        query.agentId,
      ),
    }),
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
