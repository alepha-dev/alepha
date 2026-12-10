import { $inject, Alepha, AlephaError } from "alepha";
import {
  $ai,
  type AiMessage,
  type AiPageContext,
  type AiPrimitive,
  type AiResume,
  type AiTurnEvent,
  type AiTurnInput,
} from "alepha/ai";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError } from "alepha/server";

import type { AiConversationEntity } from "../entities/aiConversationEntity.ts";
import { AiCallMismatchError } from "../errors/AiCallMismatchError.ts";
import type { AiChatBody } from "../schemas/aiChatBodySchema.ts";
import type { AiResumeBody } from "../schemas/aiResumeBodySchema.ts";
import type { AiStreamEvent } from "../schemas/aiStreamEventSchema.ts";
import { AiBudgetService } from "./AiBudgetService.ts";
import { AiConversationService } from "./AiConversationService.ts";
import { AiSettings } from "./AiSettings.ts";

/**
 * Drives one step of a conversation through the app's `$ai`, persisting
 * every message as it completes and recording a pause.
 *
 * The assistant is the app's own `$ai`: the only one, or the one a request
 * names when the app declares several. This module brings the storage and
 * the endpoints, never the prompt or the tools.
 */
export class AiChatService {
  protected readonly alepha = $inject(Alepha);
  protected readonly conversations = $inject(AiConversationService);
  protected readonly budget = $inject(AiBudgetService);
  protected readonly settings = $inject(AiSettings);

  /**
   * The `$ai` a request talks to.
   *
   * @throws BadRequestError when the name matches none, or when the app
   * declares several and the request names none.
   */
  public assistant(name?: string): AiPrimitive {
    const all = this.alepha.primitives($ai);
    if (name) {
      const found = all.find((ai) => ai.name === name);
      if (!found) {
        throw new BadRequestError(`Unknown assistant '${name}'`);
      }
      return found;
    }
    if (all.length === 1) {
      return all[0];
    }
    if (all.length === 0) {
      throw new AlephaError(
        "alepha/api/ai needs a $ai declared in the app: none is registered.",
      );
    }
    throw new BadRequestError(
      `This app declares ${all.length} assistants: name one (${all.map((ai) => ai.name).join(", ")})`,
    );
  }

  /**
   * The conversation a new turn goes to: the named one if `userId` owns it
   * and it waits on nothing, else a new one, recorded with the body's
   * persona and with `scope` (the body's, unless the server names one).
   *
   * @throws NotFoundError for a conversation `userId` does not own.
   * @throws AiCallMismatchError for one waiting on a call.
   */
  public async conversationFor(
    userId: string,
    body: AiChatBody,
    scope: string | undefined = body.scope,
  ): Promise<AiConversationEntity> {
    if (!body.conversationId) {
      return this.conversations.create(userId, body.message, {
        persona: body.persona,
        scope,
      });
    }
    const conversation = await this.conversations.owned(
      userId,
      body.conversationId,
    );
    this.assertPersona(conversation, body.persona);
    if (conversation.pendingCallId) {
      throw new AiCallMismatchError(
        "This conversation waits on a call: answer it before a new message",
      );
    }
    return conversation;
  }

  /**
   * A conversation runs as the persona it was started with: a turn or a
   * resume naming another (or none, for one started with a persona) is a
   * 400, so a conversation with the assistant never continues as an agent,
   * nor an agent's as the assistant. Conversations recorded before the
   * persona was (no persona and no scope) are not checked.
   *
   * @throws BadRequestError when the persona differs.
   */
  public assertPersona(
    conversation: AiConversationEntity,
    persona: string | undefined,
  ): void {
    if (conversation.persona == null && conversation.scope == null) return;
    if ((conversation.persona ?? undefined) === (persona || undefined)) return;
    throw new BadRequestError(
      "This conversation was started with another persona: open it with that one, or start a new conversation",
    );
  }

  /**
   * Claim a paused conversation's call for a resume.
   *
   * With `check`, the request's persona must be the one the conversation
   * was started with (`assertPersona`).
   *
   * @throws NotFoundError for a conversation `userId` does not own.
   * @throws AiCallMismatchError when it does not wait on `callId`, or a
   * concurrent resume claimed it first.
   */
  public async claim(
    userId: string,
    id: string,
    callId: string,
    check?: { persona?: string },
  ): Promise<AiConversationEntity> {
    const conversation = await this.conversations.owned(userId, id);
    // Before the claim: a refused resume leaves the call waiting.
    if (check) this.assertPersona(conversation, check.persona);
    if (!(await this.conversations.claim(id, callId))) {
      throw new AiCallMismatchError();
    }
    return conversation;
  }

  /**
   * One new turn in `conversation`.
   *
   * `overrides` is the server's, never the request's: a persona's model,
   * instructions and tools (`AiTurnInput.model`, `instructions`, `tools`).
   * `AiChatBody` has no such field on purpose, since its values come from
   * the browser.
   */
  public async *chat(
    conversation: AiConversationEntity,
    user: UserAccountToken,
    body: AiChatBody,
    overrides: AiTurnOverrides = {},
  ): AsyncIterable<AiStreamEvent> {
    yield { type: "conversation", conversationId: conversation.id };
    const assistant = this.assistant(body.assistant);
    const history = await this.conversations.history(conversation.id);
    let seq = await this.conversations.nextSeq(conversation.id);
    const message: AiMessage = { role: "user", content: body.message };

    // With a context, `$ai` emits the user's message augmented with it, and
    // that is what gets stored; without one it emits nothing for it.
    if (!body.context) {
      await this.conversations.append(conversation, seq++, message);
    }

    yield* this.drive(
      conversation,
      seq,
      assistant.stream({
        messages: [...history, message],
        context: body.context,
        user,
        tokenBudget: await this.budget.remaining(user.id),
        ...(await this.overridden(overrides)),
      }),
    );
  }

  /**
   * The resume a request body asks for.
   *
   * @throws BadRequestError unless it carries exactly one of `decision` and
   * `result`.
   */
  public toResume(body: AiResumeBody): AiResume {
    const hasResult = "result" in body && body.result !== undefined;
    if (body.decision && !hasResult) {
      return { callId: body.callId, decision: body.decision };
    }
    if (hasResult && !body.decision) {
      return { callId: body.callId, result: body.result };
    }
    throw new BadRequestError(
      "A resume carries exactly one of 'decision' and 'result'",
    );
  }

  /**
   * Continue a claimed conversation from its stored messages. `context` is
   * the page the user answered from: it is appended to nothing, only handed
   * to the assistant's `allow`, so the resume offers what the paused turn
   * offered. `overrides` must be the paused turn's: without them a resumed
   * persona finishes on the default model, without its instructions, and
   * with every tool `allow` grants rather than its own.
   */
  public async *resume(
    conversation: AiConversationEntity,
    user: UserAccountToken,
    resume: AiResume,
    assistantName?: string,
    context?: AiPageContext,
    overrides: AiTurnOverrides = {},
  ): AsyncIterable<AiStreamEvent> {
    yield { type: "conversation", conversationId: conversation.id };
    const assistant = this.assistant(assistantName);
    const history = await this.conversations.history(conversation.id);
    const seq = await this.conversations.nextSeq(conversation.id);
    if ("decision" in resume) {
      // Read from the stored messages, not from the claimed row: what is
      // announced is the call the loop is about to run (or refuse).
      const pending = assistant.pendingOf(history);
      await this.alepha.events.emit("ai:call:decided", {
        userId: user.id,
        conversationId: conversation.id,
        assistant: assistant.name,
        callId: resume.callId,
        name: pending?.name ?? "",
        input: pending?.input ?? {},
        decision: resume.decision,
      });
    }
    yield* this.drive(
      conversation,
      seq,
      assistant.stream({
        messages: history,
        user,
        resume,
        context,
        tokenBudget: await this.budget.remaining(user.id),
        ...(await this.overridden(overrides)),
      }),
    );
  }

  /**
   * What a turn runs with beyond the request. The model is the server's
   * override (a persona's), else the one an operator saved in `api.ai`,
   * else none, which leaves the `$ai`'s option and `AI_MODEL`. Read through
   * `load()`: on a serverless runtime `current` is the compiled default.
   */
  protected async overridden(
    overrides: AiTurnOverrides,
  ): Promise<AiTurnOverrides> {
    const model =
      overrides.model?.trim() || (await this.savedModel()) || undefined;
    return {
      ...(model ? { model } : {}),
      ...(overrides.instructions
        ? { instructions: overrides.instructions }
        : {}),
      // An empty list is a narrowing too: it offers no tool at all.
      ...(overrides.tools ? { tools: overrides.tools } : {}),
    };
  }

  /**
   * The model an operator saved in `api.ai`, or undefined.
   */
  public async savedModel(): Promise<string | undefined> {
    const saved = (await this.settings.load()).model?.trim();
    return saved || undefined;
  }

  /**
   * Persist and translate a turn's events. A failure after the stream
   * opened becomes an `error` event, then `end`.
   */
  protected async *drive(
    conversation: AiConversationEntity,
    seq: number,
    events: AsyncIterable<AiTurnEvent>,
  ): AsyncIterable<AiStreamEvent> {
    try {
      for await (const event of events) {
        if (event.type === "message") {
          await this.conversations.append(conversation, seq++, event.message, {
            usage: event.usage,
            model: event.model,
          });
          if (event.message.role === "tool") {
            yield {
              type: "tool_result",
              callId: event.message.callId,
              name: event.message.name,
              isError: event.message.isError ?? false,
              // What failed, for a client that has to say so: the error the
              // model reads, cut short. A result's own text stays out.
              ...(event.message.isError
                ? { message: event.message.content.slice(0, 200) }
                : {}),
              // What it did, in the assistant's own words (`summarize`).
              ...(event.summary
                ? { summary: event.summary.slice(0, 500) }
                : {}),
            };
          }
        } else if (event.type === "text") {
          yield { type: "text", text: event.text };
        } else if (event.type === "tool_call") {
          yield { type: "tool_call", callId: event.callId, name: event.name };
        } else if (event.type === "confirm" || event.type === "client_tool") {
          await this.conversations.pause(conversation.id, {
            callId: event.callId,
            name: event.name,
            input: event.input,
            kind: event.type,
          });
          yield {
            type: event.type,
            callId: event.callId,
            name: event.name,
            input: event.input,
          };
        } else if (event.type === "end") {
          await this.conversations.touch(conversation.id);
          yield {
            type: "end",
            reason: event.reason === "tool" ? "stop" : event.reason,
          };
        }
      }
    } catch (error) {
      await this.conversations.touch(conversation.id);
      yield {
        type: "error",
        name: error instanceof Error ? error.name : "Error",
        message: (error instanceof Error ? error.message : String(error)).slice(
          0,
          1000,
        ),
      };
      yield { type: "end", reason: "stop" };
    }
  }
}

/**
 * What the server sets on a turn beyond the request: a persona's model, its
 * instructions, appended after the assistant's system prompt, and the tools
 * it is offered, by name.
 *
 * ⚠️ `tools` wins over the assistant's `allow`, so it must already be
 * narrowed to what this user may be offered: intersect a persona's list with
 * `allow`'s answer, never pass it as it was saved.
 */
export type AiTurnOverrides = Pick<
  AiTurnInput,
  "model" | "instructions" | "tools"
>;
