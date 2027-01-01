import { $ownsProject } from "@lore/core/api";
import { HOST_JOB_STATUSES } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $action, okSchema } from "alepha/server";

import { assistantAgentIdSchema } from "../schemas/assistantAgentIdSchema.ts";
import { assistantSessionResourceSchema } from "../schemas/assistantSessionResourceSchema.ts";
import { botUnavailableSchema } from "../schemas/botUnavailableSchema.ts";
import { chatMessageBodySchema } from "../schemas/chatMessageBodySchema.ts";
import { chatMessageResourceSchema } from "../schemas/chatMessageResourceSchema.ts";
import { chatPinOrderSchema } from "../schemas/chatPinOrderSchema.ts";
import { chatSessionWakeResourceSchema } from "../schemas/chatSessionWakeResourceSchema.ts";
import { ChatPersonalRoomService } from "../services/ChatPersonalRoomService.ts";
import { ChatSessionWakes } from "../services/ChatSessionWakes.ts";

/**
 * Project-scoped endpoints for the in-app assistant float (#Q4898) and
 * Agents mode (`Lore`, custom bots, and built-in `Job` sessions, #E236).
 *
 * Bots are not Chat's (#Q5697): `Lore`/custom bot endpoints require
 * `project:read` (`ai:chat` to write), whether or not Chat is on; `Job`
 * session endpoints require `prompts` + `machine:read`.
 */
export class ChatAssistantController {
  protected readonly service = $inject(ChatPersonalRoomService);
  protected readonly wakes = $inject(ChatSessionWakes);

  /**
   * A personal bot room or a `Job` session (#Q5697): any member, whether or
   * not Chat or Prompts is on. The service then checks what the room needs:
   * `chat` and `chat:read` for a team room, `prompts` and `machine:read` for
   * a `Job` session, `project:read` (+ `ai:chat` to send) for a bot's.
   */
  protected ownsMember = () =>
    $ownsProject({ requires: "project:read", param: "projectId" });

  public readonly getAssistantStatus = $action({
    method: "GET",
    path: "/projects/:projectId/chat/assistant/status",
    use: [this.ownsMember()],
    description:
      "Whether this project has a host engine for the assistant float (`Lore`), whether the caller may chat (`ai:chat`), why no engine answers when they may, and whether `Job` sessions (`prompts` + `machine:read`) are available.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({
        enabled: z.boolean(),
        allowed: z.boolean(),
        reason: z.enum(["role"]).optional(),
        unavailable: botUnavailableSchema.optional(),
        jobsEnabled: z.boolean().optional(),
        jobsAllowed: z.boolean().optional(),
      }),
    },
    handler: async ({ params, user }) =>
      this.service.status(params.projectId, user!),
  });

  public readonly listAssistantConversations = $action({
    method: "GET",
    path: "/projects/:projectId/chat/assistant/conversations",
    use: [this.ownsMember()],
    description:
      "The caller's sessions in this project, pinned first then newest activity first: their conversations with Lore or a picked project bot, or the project-shared sessions of a job-mode bot (`agentId`, its handle). `all` lists every bot's the caller can read, without the automated runs that ended well unless `automated` is true.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        agentId: assistantAgentIdSchema.optional(),
        all: z.boolean().optional(),
        automated: z.boolean().optional(),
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
            /**
             * Where the caller put it among their pinned sessions (#Q6599);
             * absent on one never placed, which comes above those.
             */
            pinPosition: z.integer().optional(),
            jobStatus: z.enum(HOST_JOB_STATUSES).optional(),
            /**
             * A running job's last output and its idle window (#Q6544): what
             * says it is silent.
             */
            lastEventAt: z.string().optional(),
            idleSeconds: z.integer().optional(),
            prompt: z.text().optional(),
            hostJobId: z.uuid().optional(),
          }),
        ),
        hasMore: z.boolean().optional(),
        nextCursor: z.datetime().optional(),
      }),
    },
    handler: async ({ params, query, user }) =>
      this.service.listConversations(params.projectId, user!.id, query),
  });

  public readonly setAssistantConversationPinned = $action({
    method: "PATCH",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/pin",
    use: [this.ownsMember()],
    description:
      "Pin or unpin a personal agent session or a `Job` session in Agents mode.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        roomId: z.uuid(),
      }),
      body: z.object({
        pinned: z.boolean(),
        /**
         * The caller's pinned sessions, this one among them, in the order
         * they are now shown: where it was dropped. A pin without it is
         * placed on top.
         */
        order: chatPinOrderSchema.optional(),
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
        body.order,
      ),
  });

  public readonly orderAssistantConversations = $action({
    method: "PUT",
    path: "/projects/:projectId/chat/assistant/pins",
    use: [this.ownsMember()],
    description:
      "Order the caller's pinned sessions. The order is their own: nobody else's list moves.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({ order: chatPinOrderSchema }),
      response: okSchema,
    },
    handler: async ({ params, body, user }) => {
      await this.service.orderConversations(
        params.projectId,
        user!.id,
        body.order,
      );
      return { ok: true };
    },
  });

  public readonly renameAssistantConversation = $action({
    method: "PATCH",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/title",
    use: [this.ownsMember()],
    description:
      "Rename a personal agent session or a `Job` session in Agents mode (pass an empty string or null to clear the custom title).",
    schema: {
      params: z.object({
        projectId: z.integer(),
        roomId: z.uuid(),
      }),
      body: z.object({
        title: z.text({ maxLength: 120 }).nullable(),
      }),
      response: z.object({
        id: z.uuid(),
        title: z.text().optional(),
      }),
    },
    handler: async ({ params, body, user }) =>
      this.service.renameConversation(
        params.projectId,
        params.roomId,
        user!.id,
        body.title,
      ),
  });

  public readonly sendAssistantMessage = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/send",
    use: [this.ownsMember()],
    description:
      "Send a message in a personal float conversation (creating one when `roomId` is omitted) or steer/resume a `Job` session.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        roomId: z.uuid().optional(),
        agentId: assistantAgentIdSchema.optional(),
        // Optional with files (#Q5160): a message with an image may have
        // no text.
        body: chatMessageBodySchema.optional(),
        attachments: z.array(z.uuid()).max(10).optional(),
        // Stored on the message (#Q5754): the page drops its optimistic
        // copy once a stored message carrying the key is in view.
        idempotencyKey: z.text({ maxLength: 64 }).optional(),
        pageContext: z
          .object({
            route: z.text().optional(),
            page: z.text().optional(),
            data: z.record(z.text(), z.any()).optional(),
          })
          .optional(),
        modelOverride: z.text({ maxLength: 128 }).nullable().optional(),
        sourceOverride: z.enum(["read", "none", "write"]).nullable().optional(),
        // The machine a new session starts on, for good (#Q6746).
        hostOverride: z.uuid().optional(),
        // The agent of that machine whose model was picked, for good (#Q6842).
        agentOverride: z.text({ maxLength: 32 }).optional(),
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
    use: [this.ownsMember()],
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

  public readonly answerAssistantAsk = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/messages/:messageId/ask",
    use: [this.ownsMember()],
    description:
      "Answer, or skip, the question a Job session's agent asked through `ask`: the answer resumes the job.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        roomId: z.uuid(),
        messageId: z.uuid(),
      }),
      body: z.object({
        answers: z
          .array(z.text({ minLength: 1, maxLength: 2000 }))
          .max(4)
          .optional(),
        skip: z.boolean().optional(),
      }),
      response: okSchema,
    },
    handler: async ({ params, body, user }) => {
      await this.service.answerJobAsk(
        params.projectId,
        params.roomId,
        params.messageId,
        user!,
        body,
      );
      return { ok: true };
    },
  });

  public readonly getAssistantSession = $action({
    method: "GET",
    path: "/projects/:projectId/chat/assistant/session",
    use: [this.ownsMember()],
    description:
      "Caller-scoped session metadata, overrides, available models and chat skills for the expanded assistant harness or a `Job` session.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        roomId: z.uuid().optional(),
        agentId: assistantAgentIdSchema.optional(),
        // A new session's picked machine: its models and its refusal.
        hostId: z.uuid().optional(),
      }),
      response: assistantSessionResourceSchema,
    },
    handler: async ({ params, query, user }) =>
      this.service.getSession(params.projectId, user!, query),
  });

  public readonly restartAssistantSession = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/conversations/:roomId/restart",
    use: [this.ownsMember()],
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
    use: [this.ownsMember()],
    description:
      "Stop the running host turn in a personal float conversation or cancel a running `Job` session.",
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

  /**
   * The pending wakes of the member's sessions (#Q5803): of one room with
   * `roomId`, else every one of the member's in the project.
   */
  public readonly listChatSessionWakes = $action({
    method: "GET",
    path: "/projects/:projectId/chat/assistant/wakes",
    use: [this.ownsMember()],
    description:
      "The pending wakes of an Agents session, or of all your sessions in the project.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({ roomId: z.uuid().optional() }),
      response: z.object({ items: z.array(chatSessionWakeResourceSchema) }),
    },
    handler: async ({ params, query, user }) => ({
      items: await this.wakes.list(params.projectId, user!, query.roomId),
    }),
  });

  /**
   * Cancels a pending wake of a session the member can open (#Q5803).
   */
  public readonly cancelChatSessionWake = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/wakes/:wakeId/cancel",
    use: [this.ownsMember()],
    description: "Cancel a pending wake of an Agents session.",
    schema: {
      params: z.object({ projectId: z.integer(), wakeId: z.uuid() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      await this.wakes.cancelAs(params.projectId, user!, params.wakeId);
      return { ok: true };
    },
  });

  /**
   * Asks a timer wake of a session (#Q5805): Lore starts a turn in it in
   * `minutes`, on the member's behalf. The session is `roomId`, or the
   * calling bot's own, read from its job key.
   */
  public readonly wakeChatSessionIn = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/wakes/timer",
    use: [this.ownsMember()],
    description:
      "Wake an Agents session in a number of minutes, replacing its pending wake.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        roomId: z.uuid().optional(),
        minutes: z.integer().min(1).max(ChatSessionWakes.MAX_TIMER_MINUTES),
        note: z.text({ maxLength: 500 }),
      }),
      response: z.object({
        wake: chatSessionWakeResourceSchema,
        wakesLeft: z.integer(),
      }),
    },
    handler: async ({ params, body, user }) =>
      this.wakes.requestTimer({
        projectId: params.projectId,
        user: user!,
        minutes: body.minutes,
        note: body.note,
        ...(body.roomId ? { roomId: body.roomId } : {}),
      }),
  });

  /**
   * Asks an event wake of a session (#Q5804): Lore starts a turn in it when
   * quest `quest` changes status (to `status`, when given) or job `job`
   * ends. The session is `roomId`, or the calling bot's own. `reached`
   * answers a target already reached, and nothing is asked.
   */
  public readonly wakeChatSessionOn = $action({
    method: "POST",
    path: "/projects/:projectId/chat/assistant/wakes/event",
    use: [this.ownsMember()],
    description:
      "Wake an Agents session when a quest changes status or a job ends, replacing its pending wake.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({
        roomId: z.uuid().optional(),
        quest: z.integer().min(1).optional(),
        status: z.enum(ChatSessionWakes.QUEST_STATUSES).optional(),
        job: z.uuid().optional(),
        note: z.text({ maxLength: 500 }),
      }),
      response: z.object({
        wake: chatSessionWakeResourceSchema.optional(),
        wakesLeft: z.integer().optional(),
        reached: z.text().optional(),
      }),
    },
    handler: async ({ params, body, user }) =>
      this.wakes.requestEvent({
        projectId: params.projectId,
        user: user!,
        note: body.note,
        ...(body.roomId ? { roomId: body.roomId } : {}),
        ...(body.quest !== undefined ? { quest: body.quest } : {}),
        ...(body.status ? { status: body.status } : {}),
        ...(body.job ? { job: body.job } : {}),
      }),
  });
}
