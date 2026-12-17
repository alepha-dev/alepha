import type { PrimitiveSide } from "alepha";
import { $inject, createPrimitive, Primitive, type ZType } from "alepha";
import type { DurationLike } from "alepha/datetime";
import { KIND } from "alepha/internal";
import type { ToolPrimitive } from "alepha/mcp";
import type { UserAccountToken } from "alepha/security";
import type { ActionPrimitive } from "alepha/server";

import type {
  AiEndReason,
  AiMessage,
  AiToolDefinition,
  AiUsage,
} from "../providers/AiProvider.ts";
import { AiAgentRunner } from "../services/AiAgentRunner.ts";
import type { AiPageContext } from "../services/AiContextBlock.ts";

/**
 * What a call the user denied returns to the model, as a tool error. The
 * chat UI reads it back to tell a denial from a failure in a stored
 * conversation (`@alepha/ui`'s `useAiChat`), so it stays this exact text.
 */
export const AI_CALL_DENIED = AiAgentRunner.CALL_DENIED;

/**
 * Appended to the last tool result before a turn's final model call, when
 * the turn's token bound is near or `maxSteps` leaves it one call.
 */
export const AI_TURN_WRAP_UP = AiAgentRunner.TURN_WRAP_UP;

/**
 * The answer to a call the model asked for on a turn's final model call.
 */
export const AI_TURN_SPENT = AiAgentRunner.TURN_SPENT;

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Declares an assistant: a system prompt, the `$action`s it may call, and a
 * tool loop that runs them as the signed-in user.
 *
 * - **Tools are `$action`s.** Each becomes a tool named after the action,
 *   described by its `description`, taking `{ params, query, body }` for the
 *   parts the action declares. It runs through `action.run(input, { user })`,
 *   so the action's own `use: [$secure(...)]` decides, and the assistant can
 *   never do more than the user could. A refusal, a validation error or a
 *   thrown error goes back to the model as a tool error.
 * - **A `$tool` is a tool too** (`alepha/mcp`), so a tool written for outside
 *   agents is offered to the assistant without a wrapper action. The model
 *   sees its `description` and `schema.params`; the call runs
 *   `tool.execute()` as the turn's user (its `use: [$secure(...)]` decides)
 *   with the turn's signal as `context.signal`. It is not an MCP call:
 *   `mcp:tool:call:end` does not fire.
 * - **Mutations wait for the user.** A call to a non-GET action, or to a
 *   `$tool` that is not `annotations.readOnlyHint` (or whatever `confirm`
 *   says), pauses the turn with a `confirm` event; a client tool (see
 *   {@link clientTool}) pauses with a `client_tool` event.
 * - **Re-entrant.** The loop's whole state is the message list. A pause ends
 *   the stream; resuming is a new `stream()` with the stored messages and
 *   `resume: { callId, decision }` or `{ callId, result }`. An approved call
 *   runs the input stored in the messages, never input sent back by a
 *   browser. Nothing lives in memory between requests, which is the shape
 *   that works on Workers.
 * - **Page context** rides on the latest user message, capped at 8 KB, never
 *   in the system prompt, which stays cacheable.
 *
 * @example
 * ```ts
 * class Support {
 *   invoices = $inject(InvoiceApi);
 *
 *   assistant = $ai({
 *     system: "You help with invoices. Be brief.",
 *     tools: [this.invoices.list, this.invoices.create],
 *   });
 *
 *   async answer(messages: AiMessage[], user: UserAccountToken) {
 *     for await (const event of this.assistant.stream({ messages, user })) {
 *       // persist `message` events, forward `text`, stop on a pause
 *     }
 *   }
 * }
 * ```
 */
export const $ai = (options: AiPrimitiveOptions): AiPrimitive =>
  createPrimitive(AiPrimitive, options);

/**
 * What `$ai({ tools })` takes: actions, MCP tools and client tools.
 */
export type AiToolList = Array<
  ActionPrimitive<any> | ToolPrimitive<any> | AiClientTool
>;

/**
 * A tool the browser runs (`navigate`, `fillForm`): calling it pauses the
 * turn with a `client_tool` event, and the result comes back on resume.
 */
export const clientTool = (
  name: string,
  options: { description: string; schema: ZType },
): AiClientTool => ({ kind: "client", name, ...options });

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Options of {@link $ai}.
 */
export interface AiPrimitiveOptions {
  /**
   * Name of the assistant, in logs. Defaults to the property key.
   */
  name?: string;

  /**
   * Model id for this assistant. Falls back to `AI_MODEL`.
   */
  model?: string;

  /**
   * The system prompt, or a function of the user. Keep it stable across the
   * turns of a conversation: it is what the vendor caches.
   */
  system: string | ((ctx: { user?: UserAccountToken }) => string);

  /**
   * The tools: `$action`s, `$tool`s (`alepha/mcp`), and client tools from
   * {@link clientTool}.
   *
   * An action takes `{ params, query, body }` for the parts it declares; a
   * `$tool` takes its own `schema.params`. Both run as the turn's user.
   *
   * A function is called once, on the first turn (or the first read of
   * `definitions`), instead of when the class is created. Use it when the
   * tools live on classes the app should not create at boot: the classes
   * holding them are then created on that first use.
   */
  tools?: AiToolList | (() => AiToolList);

  /**
   * The tools this user is offered on a turn, by name: what the model sees.
   * A name outside the list is neither sent to the vendor nor run if the
   * model calls it anyway (it gets a tool error). Return `undefined` to offer
   * every tool. A turn's own `tools` wins over this.
   *
   * It narrows what the model is shown, it is not the security boundary:
   * every action still runs its own `use: [$secure(...)]`.
   *
   * `context` is the turn's page context, on a chat and on a resume alike,
   * so an app can offer per page what the user may do there (the tools of
   * the project they are looking at). ⚠️ It is client-supplied: it narrows
   * what the model is shown and is never a security input, since every
   * tool still runs its own gate.
   *
   * @example
   * ```ts
   * allow: ({ user }) => user?.roles?.includes("admin") ? undefined : ["list"],
   * ```
   */
  allow?: (ctx: {
    user?: UserAccountToken;
    context?: AiPageContext;
  }) => string[] | undefined | Promise<string[] | undefined>;

  /**
   * Whether a call to this tool waits for the user's approval. `method` is
   * the action's HTTP method, or `"TOOL"` for a `$tool`. Default: every
   * action whose method is not GET, and every `$tool` that is not
   * `annotations.readOnlyHint: true`.
   */
  confirm?: (tool: { name: string; method: string }) => boolean;

  /**
   * What a call that succeeded wrote, as a short line.
   *
   * A client shows it after the call's label ("Created an invoice
   * INV-12"), so a write that ran without a confirmation still says what
   * it wrote, in markdown the client renders as it renders a reply. Read
   * from the call's name, its input and its result as the model reads it
   * (serialized, and cut at `maxResultLength`). Return undefined for no
   * line. It rides on the turn's `message` event of the result, and is not
   * stored.
   */
  summarize?: (call: AiCallSummaryInput) => string | undefined;

  /**
   * Model calls per turn. The tool results read by the last one tell the
   * model to answer, as when `turnTokens` is near, so a turn that uses
   * every call ends with an answer; a call the last one still asks for is
   * answered with an error, never run, and the turn ends with `end: length`.
   *
   * @default 10
   */
  maxSteps?: number;

  /**
   * Tokens (input plus output, summed over the model calls) one turn may
   * spend. Every model call resends the system prompt, the tool definitions
   * and the whole conversation, so a turn of eight tool calls costs about
   * eight times its context. A token the vendor reads from its prompt cache
   * counts a tenth (`AiUsageWeight`), as it does against a budget of
   * `alepha/api/ai`: on Anthropic the tool definitions and the system prompt
   * are cached, so what a turn pays in full is its first call and what the
   * conversation grows by. When the next call would cross this bound, the
   * last tool results tell the model to answer, and that call is the turn's
   * last: a call it still asks for is answered with an error, never run,
   * and the turn ends with `end: length`. A turn's own `tokenBudget` lowers
   * it.
   *
   * Unset: no bound but `maxSteps`.
   */
  turnTokens?: number;

  /**
   * Calls of one tool a turn may make. A call past it is answered with an
   * error telling the model to work with what it has, and not run. An
   * identical call (same tool, same input) is never run twice in a turn,
   * whatever this is: the second is answered with a pointer to the first.
   *
   * Unset: no cap.
   */
  maxCallsPerTool?: number;

  /**
   * Characters of one tool result the model reads. A JSON result over it
   * is shrunk to valid JSON (a list's last items dropped, a long text
   * shortened) and wrapped as `{ truncated, result }`, the note saying what
   * was cut and to ask for less; other text is cut, with the same note. A
   * result is resent on every later call of the turn, so this bounds the
   * cost of a large read.
   *
   * @default the provider's `toolResultLength`: 32768, more on a vendor
   * with a large context window
   */
  maxResultLength?: number;

  /**
   * Wall-clock bound on one `stream()`, aborting the model call in flight.
   */
  timeout?: DurationLike;

  /**
   * Upper bound on the tokens of each model response.
   */
  maxTokens?: number;
}

/**
 * A client tool, from {@link clientTool}.
 */
export interface AiClientTool {
  kind: "client";
  name: string;
  description: string;
  schema: ZType;
}

/**
 * One step of a turn: what `stream()` takes.
 */
export interface AiTurnInput {
  /**
   * The conversation as stored. For a new turn, the user's new message is
   * last; for a resume, the stored messages as they were at the pause.
   */
  messages: AiMessage[];

  /**
   * The page the user is on: appended to their new message, and passed to
   * the `allow` option. A resume appends nothing, but should carry the
   * context of the turn it continues, so `allow` offers the same tools and
   * the approved call is still offered (client-supplied either way).
   */
  context?: AiPageContext;

  /**
   * The resolved user every tool runs as. Without one, a `$secure` action
   * refuses, which is the safe default; there is no "system" fallback.
   */
  user?: UserAccountToken;

  /**
   * Continue a paused turn: the user's decision on a confirmation, or a
   * client tool's result.
   */
  resume?: AiResume;

  /**
   * The tools offered on this turn, by name; the rest are neither sent to
   * the model nor run. Wins over the `allow` option. Omitted: `allow`
   * decides, and without it every tool is offered.
   */
  tools?: string[];

  /**
   * Tokens this turn may still spend, such as what is left of the user's
   * budget: the turn wraps up before crossing it, as with the `turnTokens`
   * option, counted the same way, and the lower of the two wins.
   */
  tokenBudget?: number;

  /**
   * The model for this turn, instead of the `model` option: a persona that
   * runs on a cheaper or a stronger model than the app's default. The model
   * each assistant message was answered by is reported on its `message`
   * event.
   *
   * ⚠️ Server-side only: never fill it from a request body, or any user
   * picks the model their budget pays for.
   */
  model?: string;

  /**
   * Text appended after the system prompt for this turn: a persona and its
   * playbook. The system prompt is never replaced, so its rules still hold;
   * it stays one cacheable prefix per set of instructions.
   *
   * ⚠️ Server-side only: never fill it from a request body, or any user
   * writes their own system prompt. A resume needs the instructions of the
   * turn it continues.
   */
  instructions?: string;

  /**
   * Cancels the turn. Combined with the ambient signal and `timeout`.
   */
  signal?: AbortSignal;
}

/**
 * The answer that resumes a paused turn: a decision on a confirmation, or a
 * client tool's result.
 */
export type AiResume =
  | { callId: string; decision: "approve" | "deny" }
  | { callId: string; result: unknown };

/**
 * The call a paused turn waits on. Persist it: resuming checks the
 * `callId` against it.
 */
export interface AiPendingCall {
  callId: string;
  name: string;
  input: Record<string, unknown>;
  kind: "confirm" | "client_tool";
}

/**
 * One event of a turn.
 *
 * - `text`: a delta of the assistant's reply, to forward.
 * - `message`: a message complete, to persist in order (the user's message
 *   with its context, each assistant message with its usage, each tool
 *   result).
 * - `tool_call`: an automatic call starting, for a progress line.
 * - `confirm` / `client_tool`: the turn paused on this call; persist it.
 * - `end`: the turn is over (`stop`, `length`) or paused (`paused`).
 */
export type AiTurnEvent =
  | { type: "text"; text: string }
  | {
      type: "message";
      message: AiMessage;
      usage?: AiUsage;
      model?: string;
      /**
       * On a tool result: `summarize`'s line for the call, when it gave one.
       */
      summary?: string;
    }
  | {
      type: "tool_call";
      callId: string;
      name: string;
      input: Record<string, unknown>;
    }
  | ({ type: "confirm" } & Omit<AiPendingCall, "kind">)
  | ({ type: "client_tool" } & Omit<AiPendingCall, "kind">)
  | { type: "end"; reason: AiEndReason | "paused" };

/**
 * What `summarize` reads of a call that succeeded.
 */
export interface AiCallSummaryInput {
  name: string;
  input: Record<string, unknown>;
  /**
   * The result as the model reads it: JSON for a structured result.
   */
  content: string;
}

/**
 * What one `stream()` has called so far: the first call id of each tool and
 * input, and the calls of each tool.
 */
export interface AiCallLedger {
  results: Map<string, string>;
  counts: Map<string, number>;
}

/**
 * What `run()` collects.
 */
export interface AiTurnResult {
  /**
   * The messages this step produced, in order: persist them after the
   * stored ones.
   */
  messages: AiMessage[];
  /**
   * The final assistant text of this step.
   */
  text: string;
  usage: AiUsage;
  reason: AiEndReason | "paused";
  pending?: AiPendingCall;
}

// ---------------------------------------------------------------------------------------------------------------------

export class AiPrimitive extends Primitive<AiPrimitiveOptions> {
  /**
   * `boot` for the pure controller rule: read by the AI provider at start.
   */
  public static override readonly side: PrimitiveSide = "boot";

  protected readonly runner = $inject(AiAgentRunner);

  /**
   * The tools by name, with their vendor definitions. Built and checked at
   * init when `tools` is a list, so a bad name or a missing description fails
   * at start; on first use when it is a function.
   */
  protected built?: Map<string, AiTool>;

  protected get tools(): Map<string, AiTool> {
    this.built ??= this.runner.buildTools(this.name, this.options);
    return this.built;
  }

  public get name(): string {
    return this.options.name ?? `${this.config.propertyKey}`;
  }

  /**
   * The tool definitions sent to the vendor, in declaration order (stable,
   * so the vendor caches them).
   */
  public get definitions(): AiToolDefinition[] {
    return this.runner.definitionsOf(this.tools);
  }

  protected onInit(): void {
    if (typeof this.options.tools !== "function") {
      this.built = this.runner.buildTools(this.name, this.options);
    }
  }

  /**
   * Run one step of a turn: until the model stops, a call needs the user, or
   * a bound is hit.
   */
  public stream(input: AiTurnInput): AsyncIterable<AiTurnEvent> {
    return this.runner.stream(this.name, this.options, this.tools, input);
  }

  /**
   * Run one step of a turn and collect it.
   */
  public run(input: AiTurnInput): Promise<AiTurnResult> {
    return this.runner.run(this.name, this.options, this.tools, input);
  }

  /**
   * The call the conversation is waiting on, read from the messages: the
   * first tool call of the last assistant message with no result yet.
   */
  public pendingOf(messages: AiMessage[]): AiPendingCall | undefined {
    return this.runner.pendingOf(this.tools, messages);
  }
}

$ai[KIND] = AiPrimitive;

// ---------------------------------------------------------------------------------------------------------------------

export type AiTool =
  | {
      kind: "action";
      action: ActionPrimitive<any>;
      parts: Array<"params" | "query" | "body">;
      definition: AiToolDefinition;
    }
  | { kind: "tool"; tool: ToolPrimitive<any>; definition: AiToolDefinition }
  | { kind: "client"; definition: AiToolDefinition };
