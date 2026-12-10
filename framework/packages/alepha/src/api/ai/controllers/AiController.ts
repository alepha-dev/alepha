import { $inject, createMiddleware, type ProvidingMiddleware, z } from "alepha";
import { $rateLimit } from "alepha/rate-limit";
import {
  $secure,
  type SecureMiddleware,
  type UserAccountToken,
} from "alepha/security";
import { $action, $sse } from "alepha/server";

import type { AiConversationEntity } from "../entities/aiConversationEntity.ts";
import { aiChatBodySchema } from "../schemas/aiChatBodySchema.ts";
import { aiConversationDetailSchema } from "../schemas/aiConversationDetailSchema.ts";
import { aiConversationListQuerySchema } from "../schemas/aiConversationListQuerySchema.ts";
import { aiConversationResourceSchema } from "../schemas/aiConversationResourceSchema.ts";
import type { AiPageContextInput } from "../schemas/aiPageContextSchema.ts";
import { aiResumeBodySchema } from "../schemas/aiResumeBodySchema.ts";
import { aiStreamEventSchema } from "../schemas/aiStreamEventSchema.ts";
import { AiBudgetService } from "../services/AiBudgetService.ts";
import {
  AiChatService,
  type AiTurnOverrides,
} from "../services/AiChatService.ts";
import { AiConversationService } from "../services/AiConversationService.ts";
import { AiSettings } from "../services/AiSettings.ts";

/**
 * The endpoint {@link AiController.guard} is building a gate for.
 */
export type AiEndpoint = "chat" | "resume" | "list" | "detail";

/**
 * The assistant's HTTP surface: chat and resume as `$sse` streams, the
 * conversation list and detail as `$action`s.
 *
 * Every endpoint is behind {@link AiController.guard} (`$secure()` unless
 * the app narrows it) and scoped to the caller: another user's
 * conversation is a 404, never a 403. On the streams, every refusal happens
 * in a `use` middleware, before the stream opens, so it is the response's
 * status: 400 a malformed answer or an assistant name nothing declares, 401
 * anonymous, 404 not yours, 409 not waiting on that call, 429 over the turn
 * rate or the token budget.
 */
export class AiController {
  protected readonly url: string = "/ai";
  protected readonly group: string = "ai";
  protected readonly settings = $inject(AiSettings);
  protected readonly chatService = $inject(AiChatService);
  protected readonly conversations = $inject(AiConversationService);
  protected readonly budget = $inject(AiBudgetService);

  /**
   * Turns per minute per user, from the `api.ai` parameter. `limit` cannot
   * await, so the streams load the parameter first (`settings.middleware()`).
   */
  protected readonly turns = $rateLimit({
    name: "api:ai:turns",
    limit: () => this.settings.current.turnsPerMinute,
    window: [1, "minute"],
  });

  public readonly chat = $sse({
    path: `${this.url}/chat`,
    group: this.group,
    description:
      "Send a message to the assistant and stream its turn, in a new conversation or an existing one",
    use: [
      this.guard("chat"),
      this.settings.middleware(),
      this.perUser(),
      this.budget.middleware(),
      this.chatGate(),
    ],
    schema: { body: aiChatBodySchema, data: aiStreamEventSchema },
    handler: async ({ body, user, conversation, overrides, emit }) => {
      for await (const event of this.chatService.chat(
        conversation,
        user,
        body,
        overrides,
      )) {
        emit(event);
      }
    },
  });

  public readonly resume = $sse({
    path: `${this.url}/conversations/:id/resume`,
    group: this.group,
    description:
      "Answer the call a conversation waits on (approve, deny, or a client tool's result) and stream the rest of the turn",
    use: [
      this.guard("resume"),
      this.settings.middleware(),
      this.perUser(),
      this.budget.middleware(),
      this.resumeGate(),
    ],
    schema: {
      params: z.object({ id: z.uuid() }),
      body: aiResumeBodySchema,
      data: aiStreamEventSchema,
    },
    handler: async ({ body, user, conversation, overrides, emit }) => {
      for await (const event of this.chatService.resume(
        conversation,
        user,
        this.chatService.toResume(body),
        body.assistant,
        body.context,
        overrides,
      )) {
        emit(event);
      }
    },
  });

  public readonly listConversations = $action({
    method: "GET",
    path: `${this.url}/conversations`,
    group: this.group,
    description: "The caller's assistant conversations, most recent first",
    use: [this.guard("list")],
    schema: {
      query: aiConversationListQuerySchema,
      response: z.array(aiConversationResourceSchema),
    },
    handler: async ({ user, query }) =>
      (await this.conversations.list(user.id, query)).map((row) =>
        this.conversations.toResource(row),
      ),
  });

  public readonly getConversation = $action({
    method: "GET",
    path: `${this.url}/conversations/:id`,
    group: this.group,
    description: "One of the caller's conversations, with its messages",
    use: [this.guard("detail")],
    schema: {
      params: z.object({ id: z.uuid() }),
      response: aiConversationDetailSchema,
    },
    handler: async ({ params, user }) => {
      const conversation = await this.conversations.owned(user.id, params.id);
      const rows = await this.conversations.rows(conversation.id);
      return {
        conversation: this.conversations.toResource(conversation),
        messages: rows.map((row) => this.conversations.toMessageResource(row)),
      };
    },
  });

  /**
   * The turn's overrides (model, instructions, tools) for the `persona` a
   * chat or a resume names: none by default, so a body's `persona` changes
   * nothing until an app substitutes a subclass that resolves it. Read on
   * the server and checked there: the body names a persona, never what it
   * does. Each request is resolved on its own: a resume should name the
   * persona of the turn it continues, and nothing here checks that it does,
   * so whatever a persona may do must already hold under the caller's own
   * rights.
   *
   * Called by the gates, before the stream opens: a refusal thrown here
   * (an unknown persona, one the caller may not use) is the request's own
   * status, and no conversation is created or call claimed for it.
   *
   * @example
   * ```ts
   * class MyAiController extends AiController {
   *   protected override async overrides(body: { persona?: string }) {
   *     if (!body.persona) return {};
   *     const agent = await this.agents.get(body.persona);
   *     return { model: agent.model, instructions: agent.playbook };
   *   }
   * }
   * ```
   */
  protected async overrides(
    _body: { persona?: string; context?: AiPageContextInput },
    _user: UserAccountToken,
  ): Promise<AiTurnOverrides> {
    return {};
  }

  /**
   * The scope a new conversation is recorded under (a project's id, say),
   * which the history narrows to. The body's own `scope` by default: it only
   * labels the caller's own conversations. An app that knows the scope on
   * the server (from the page context it checked) returns it instead.
   *
   * Called by the chat gate, once the overrides are resolved, for every new
   * turn; only a conversation the turn creates records it.
   */
  protected async scopeOf(
    body: { scope?: string; context?: AiPageContextInput },
    _user: UserAccountToken,
  ): Promise<string | undefined> {
    return body.scope;
  }

  /**
   * Who may talk to the assistant: the first middleware of every endpoint
   * here, and the one that resolves `user`. Any signed-in user by default.
   *
   * An app narrows it by substituting a subclass, since the assistant
   * spends its model budget: a back office lets staff in only, and can fold
   * in a kill switch or a stricter rate of its own.
   *
   * ⚠️ It is called while this class's fields are built, before a
   * subclass's own fields exist: inject what it needs, do not read fields.
   *
   * `endpoint` names the endpoint it guards, so a stricter limit can apply
   * to turns (`chat`, `resume`) and not to reading the history.
   *
   * @example
   * ```ts
   * class StaffAiController extends AiController {
   *   protected override guard(_endpoint: AiEndpoint) {
   *     return $secure({ roles: ["staff"] });
   *   }
   * }
   * alepha.with({ provide: AiController, use: StaffAiController });
   * ```
   */
  protected guard(_endpoint: AiEndpoint): SecureMiddleware {
    return $secure();
  }

  /**
   * The turn limiter, keyed on the user the guard resolved.
   */
  protected perUser() {
    return this.turns.middleware({
      key: (context: { user: UserAccountToken }) => `user:${context.user.id}`,
    });
  }

  /**
   * Resolve the conversation of a new turn before the stream opens: a 404
   * for one the caller does not own, a 409 for one waiting on a call.
   */
  protected chatGate(): ProvidingMiddleware<{
    conversation: AiConversationEntity;
    overrides: AiTurnOverrides;
  }> {
    return createMiddleware({
      name: "aiChatGate",
      handler: ({ next }) => {
        return async (...args: any[]) => {
          const context = args[0];
          // An unknown or missing assistant name is a 400 here, before a
          // conversation is created for the turn.
          this.chatService.assistant(context.body.assistant);
          context.overrides = await this.overrides(context.body, context.user);
          context.conversation = await this.chatService.conversationFor(
            context.user.id,
            context.body,
            await this.scopeOf(context.body, context.user),
          );
          return next(...args);
        };
      },
    }) as ProvidingMiddleware<{
      conversation: AiConversationEntity;
      overrides: AiTurnOverrides;
    }>;
  }

  /**
   * Claim the call a resume answers before the stream opens: a 404 for a
   * conversation the caller does not own, a 409 for a call it does not wait
   * on (or one a concurrent resume claimed first).
   */
  protected resumeGate(): ProvidingMiddleware<{
    conversation: AiConversationEntity;
    overrides: AiTurnOverrides;
  }> {
    return createMiddleware({
      name: "aiResumeGate",
      handler: ({ next }) => {
        return async (...args: any[]) => {
          const context = args[0];
          // A malformed answer, or an unknown or missing assistant name, is
          // a 400 here, before the call is claimed.
          this.chatService.toResume(context.body);
          this.chatService.assistant(context.body.assistant);
          context.overrides = await this.overrides(context.body, context.user);
          context.conversation = await this.chatService.claim(
            context.user.id,
            context.params.id,
            context.body.callId,
            { persona: context.body.persona },
          );
          return next(...args);
        };
      },
    }) as ProvidingMiddleware<{
      conversation: AiConversationEntity;
      overrides: AiTurnOverrides;
    }>;
  }
}
