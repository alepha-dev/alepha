import { $inject, ActionToolSchema, Alepha, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import type { McpContext, ToolPrimitive } from "alepha/mcp";
import type { UserAccountToken } from "alepha/security";
import type { ActionPrimitive } from "alepha/server";

import { AiConfigError } from "../errors/AiConfigError.ts";
import type {
  AiCallLedger,
  AiClientTool,
  AiPendingCall,
  AiPrimitiveOptions,
  AiTool,
  AiTurnEvent,
  AiTurnInput,
  AiTurnResult,
} from "../primitives/$ai.ts";
import {
  AI_CALL_TRUNCATED,
  type AiAssistantMessage,
  type AiEndReason,
  type AiMessage,
  AiProvider,
  type AiToolCall,
  type AiToolDefinition,
  type AiToolMessage,
  type AiUsage,
  type AiUserMessage,
  type AiVendorData,
} from "../providers/AiProvider.ts";
import { AiContextBlock } from "./AiContextBlock.ts";
import { AiToolResultText } from "./AiToolResultText.ts";
import { AiToolSchema } from "./AiToolSchema.ts";
import { AiUsageWeight } from "./AiUsageWeight.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Execution engine behind `$ai`: builds tool registries, runs the
 * re-entrant agent turn loop, enforces repeat/budget/step limits, dispatches
 * `$action` and `$tool` invocations under user impersonation, and handles
 * confirmation / client-tool pauses and resumes.
 */
export class AiAgentRunner {
  public static readonly CALL_DENIED = "Denied by the user.";
  public static readonly TURN_WRAP_UP =
    "[This turn is at its limit of tokens or model calls: answer the user now from what you already read. A further tool call will not run.]";
  public static readonly TURN_SPENT =
    "Not run: this turn is at its limit of tokens or model calls. Answer from what you already read.";
  protected readonly alepha = $inject(Alepha);
  protected readonly provider = $inject(AiProvider);
  protected readonly toolSchema = $inject(AiToolSchema);
  protected readonly resultText = $inject(AiToolResultText);
  protected readonly actionToolSchema = $inject(ActionToolSchema);
  protected readonly contextBlock = $inject(AiContextBlock);
  protected readonly dateTime = $inject(DateTimeProvider);

  // --- Tool registration -----------------------------------------------------------------------------------------

  public buildTools(
    agentName: string,
    options: AiPrimitiveOptions,
  ): Map<string, AiTool> {
    const tools = new Map<string, AiTool>();
    const list =
      typeof options.tools === "function"
        ? options.tools()
        : (options.tools ?? []);
    for (const tool of list) {
      const entry = this.toTool(agentName, tool);
      if (tools.has(entry.definition.name)) {
        throw new AiConfigError(
          {},
          {
            message: `$ai '${agentName}': two tools are named '${entry.definition.name}'.`,
          },
        );
      }
      tools.set(entry.definition.name, entry);
    }
    return tools;
  }

  public definitionsOf(tools: Map<string, AiTool>): AiToolDefinition[] {
    return [...tools.values()].map((tool) => tool.definition);
  }

  // --- Turn execution --------------------------------------------------------------------------------------------

  /**
   * Run one step of a turn: until the model stops, a call needs the user, or
   * a bound is hit.
   */
  public async *stream(
    agentName: string,
    options: AiPrimitiveOptions,
    tools: Map<string, AiTool>,
    input: AiTurnInput,
  ): AsyncIterable<AiTurnEvent> {
    const signal = this.signalOf(options, input);
    const messages = [...input.messages];
    const offered = await this.offeredTo(options, tools, input);
    const ledger: AiCallLedger = { results: new Map(), counts: new Map() };
    const base =
      typeof options.system === "function"
        ? options.system({ user: input.user })
        : options.system;
    const system = input.instructions?.trim()
      ? `${base}\n\n${input.instructions.trim()}`
      : base;
    const model = input.model?.trim() || options.model;

    if (input.resume) {
      const outcome = yield* this.resumeCalls(
        agentName,
        options,
        tools,
        messages,
        input,
        offered,
        ledger,
      );
      if (outcome === "paused") {
        yield { type: "end", reason: "paused" };
        return;
      }
    } else if (input.context) {
      const last = messages[messages.length - 1];
      if (last?.role === "user") {
        const withContext: AiUserMessage = {
          role: "user",
          content: this.contextBlock.append(last.content, input.context),
        };
        messages[messages.length - 1] = withContext;
        yield { type: "message", message: withContext };
      }
    }

    const maxSteps = options.maxSteps ?? 10;
    const limit = this.turnLimit(options, input);
    let spent = 0;
    let final = false;
    for (let step = 0; step < maxSteps; step++) {
      signal.throwIfAborted();
      const assistant: AiAssistantMessage = { role: "assistant", content: "" };
      const calls: AiToolCall[] = [];
      let usage: AiUsage | undefined;
      let vendor: AiVendorData | undefined;
      let reason: AiEndReason = "stop";

      for await (const event of this.provider.chat({
        model,
        system,
        // A copy: the loop appends to its own list, and a provider (or a
        // spec recording requests) must see the conversation as it was sent.
        messages: [...messages],
        tools: offered.length ? offered : undefined,
        maxTokens: options.maxTokens,
        signal,
      })) {
        if (event.type === "text") {
          assistant.content += event.text;
          yield { type: "text", text: event.text };
        } else if (event.type === "tool_call") {
          calls.push({
            id: event.id,
            name: event.name,
            input: event.input,
            ...(event.truncated ? { truncated: true } : {}),
          });
        } else if (event.type === "usage") {
          usage = {
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            ...(event.cachedInputTokens
              ? { cachedInputTokens: event.cachedInputTokens }
              : {}),
            ...(event.cacheWriteInputTokens
              ? { cacheWriteInputTokens: event.cacheWriteInputTokens }
              : {}),
          };
        } else if (event.type === "vendor") {
          vendor = { provider: event.provider, data: event.data };
        } else if (event.type === "end") {
          reason = event.reason;
        }
      }

      if (calls.length) {
        assistant.toolCalls = calls;
      }
      if (vendor) {
        assistant.vendor = vendor;
      }
      messages.push(assistant);
      yield {
        type: "message",
        message: assistant,
        usage: usage ?? { inputTokens: 0, outputTokens: 0 },
        model: this.modelName(options, model),
      };

      if (!calls.length) {
        yield { type: "end", reason: reason === "tool" ? "stop" : reason };
        return;
      }

      const runnable = calls.filter((call) => !call.truncated);
      for (const call of calls) {
        if (call.truncated) {
          const refused = this.toolError(call, AI_CALL_TRUNCATED);
          messages.push(refused);
          yield { type: "message", message: refused };
        }
      }

      if (final) {
        for (const call of runnable) {
          const refused = this.toolError(call, AiAgentRunner.TURN_SPENT);
          messages.push(refused);
          yield { type: "message", message: refused };
        }
        yield { type: "end", reason: "length" };
        return;
      }

      spent += AiUsageWeight.of(usage ?? {});
      final =
        step === maxSteps - 2 ||
        (limit !== undefined &&
          spent + AiUsageWeight.next(usage ?? {}) * 2 > limit);
      if (!runnable.length) {
        continue;
      }

      const outcome = yield* this.runCalls(
        options,
        tools,
        messages,
        runnable,
        input.user,
        offered,
        signal,
        ledger,
        final ? AiAgentRunner.TURN_WRAP_UP : undefined,
      );
      if (outcome === "paused") {
        yield { type: "end", reason: "paused" };
        return;
      }
    }

    yield { type: "end", reason: "length" };
  }

  /**
   * Run one step of a turn and collect it.
   */
  public async run(
    agentName: string,
    options: AiPrimitiveOptions,
    tools: Map<string, AiTool>,
    input: AiTurnInput,
  ): Promise<AiTurnResult> {
    const result: AiTurnResult = {
      messages: [],
      text: "",
      usage: { inputTokens: 0, outputTokens: 0 },
      reason: "stop",
    };
    for await (const event of this.stream(agentName, options, tools, input)) {
      if (event.type === "message") {
        result.messages.push(event.message);
        if (event.message.role === "assistant") {
          result.text = event.message.content;
        }
        if (event.usage) {
          result.usage.inputTokens += event.usage.inputTokens;
          result.usage.outputTokens += event.usage.outputTokens;
        }
      } else if (event.type === "confirm" || event.type === "client_tool") {
        result.pending = {
          callId: event.callId,
          name: event.name,
          input: event.input,
          kind: event.type,
        };
      } else if (event.type === "end") {
        result.reason = event.reason;
      }
    }
    return result;
  }

  /**
   * The call the conversation is waiting on, read from the messages: the
   * first tool call of the last assistant message with no result yet.
   */
  public pendingOf(
    tools: Map<string, AiTool>,
    messages: AiMessage[],
  ): AiPendingCall | undefined {
    const open = this.unanswered(messages)[0];
    if (!open) {
      return undefined;
    }
    const tool = tools.get(open.name);
    return {
      callId: open.id,
      name: open.name,
      input: open.input,
      kind: tool?.kind === "client" ? "client_tool" : "confirm",
    };
  }

  // --- Tool call dispatch & resume -------------------------------------------------------------------------------

  protected async *resumeCalls(
    agentName: string,
    options: AiPrimitiveOptions,
    tools: Map<string, AiTool>,
    messages: AiMessage[],
    input: AiTurnInput,
    offered: AiToolDefinition[],
    ledger?: AiCallLedger,
  ): AsyncGenerator<AiTurnEvent, "paused" | "done"> {
    const resume = input.resume!;
    const signal = this.signalOf(options, input);
    const open = this.unanswered(messages);
    const call = open[0];
    if (!call || call.id !== resume.callId) {
      throw new AiConfigError(
        {},
        {
          message: `$ai '${agentName}': nothing waits on call '${resume.callId}'.`,
        },
      );
    }
    const tool = tools.get(call.name);
    const available = this.isOffered(call.name, offered);

    let result: AiToolMessage;
    if (!available) {
      result = this.unavailable(call);
    } else if ("decision" in resume) {
      if (tool?.kind !== "action" && tool?.kind !== "tool") {
        throw new AiConfigError(
          {},
          {
            message: `$ai '${agentName}': call '${call.id}' is a client tool, it takes a result, not a decision.`,
          },
        );
      }
      result =
        resume.decision === "approve"
          ? await this.runAction(options, tool, call, input.user, signal)
          : this.toolError(call, AiAgentRunner.CALL_DENIED);
    } else {
      if (tool?.kind !== "client") {
        throw new AiConfigError(
          {},
          {
            message: `$ai '${agentName}': call '${call.id}' runs on the server, it takes a decision, not a result.`,
          },
        );
      }
      result = {
        role: "tool",
        callId: call.id,
        name: call.name,
        content: this.serializeResult(options, resume.result),
      };
    }

    messages.push(result);
    yield {
      type: "message",
      message: result,
      ...this.summaryOf(options, call, result),
    };
    return yield* this.runCalls(
      options,
      tools,
      messages,
      open.slice(1),
      input.user,
      offered,
      signal,
      ledger,
    );
  }

  protected async *runCalls(
    options: AiPrimitiveOptions,
    tools: Map<string, AiTool>,
    messages: AiMessage[],
    calls: AiToolCall[],
    user: UserAccountToken | undefined,
    offered: AiToolDefinition[] = this.definitionsOf(tools),
    signal: AbortSignal = this.alepha.context.signal,
    ledger: AiCallLedger = { results: new Map(), counts: new Map() },
    note?: string,
  ): AsyncGenerator<AiTurnEvent, "paused" | "done"> {
    for (const [index, call] of calls.entries()) {
      if (tools.has(call.name) && !this.isOffered(call.name, offered)) {
        const refused = this.unavailable(call);
        messages.push(refused);
        yield { type: "message", message: refused };
        continue;
      }
      const tool = tools.get(call.name);
      if (tool?.kind === "client") {
        yield {
          type: "client_tool",
          callId: call.id,
          name: call.name,
          input: call.input,
        };
        return "paused";
      }
      if (tool && this.needsConfirmation(options, tool)) {
        yield {
          type: "confirm",
          callId: call.id,
          name: call.name,
          input: call.input,
        };
        return "paused";
      }

      yield {
        type: "tool_call",
        callId: call.id,
        name: call.name,
        input: call.input,
      };
      const repeat = this.repeated(options, call, ledger);
      const result =
        repeat ??
        (tool
          ? await this.runAction(options, tool, call, user, signal)
          : this.toolError(call, `Unknown tool '${call.name}'.`));
      const summary = repeat ? {} : this.summaryOf(options, call, result);
      if (note && index === calls.length - 1) {
        result.content = `${result.content}\n\n${note}`;
      }
      messages.push(result);
      yield { type: "message", message: result, ...summary };
    }
    return "done";
  }

  protected repeated(
    options: AiPrimitiveOptions,
    call: AiToolCall,
    ledger: AiCallLedger,
  ): AiToolMessage | undefined {
    const key = `${call.name}:${this.stableJson(call.input)}`;
    const earlier = ledger.results.get(key);
    if (earlier) {
      return {
        role: "tool",
        callId: call.id,
        name: call.name,
        content: `Same call, same input as call '${earlier}' earlier in this turn: not run again. Read its result above.`,
      };
    }
    const count = ledger.counts.get(call.name) ?? 0;
    const cap = options.maxCallsPerTool;
    if (cap !== undefined && count >= cap) {
      return this.toolError(
        call,
        `Not run: '${call.name}' was already called ${count} times this turn. Answer from what those calls returned.`,
      );
    }
    ledger.results.set(key, call.id);
    ledger.counts.set(call.name, count + 1);
    return undefined;
  }

  protected stableJson(value: unknown): string {
    return JSON.stringify(value ?? null, (_key, it) =>
      it && typeof it === "object" && !Array.isArray(it)
        ? Object.fromEntries(
            Object.keys(it)
              .sort()
              .map((key) => [key, it[key]]),
          )
        : it,
    );
  }

  protected turnLimit(
    options: AiPrimitiveOptions,
    input: AiTurnInput,
  ): number | undefined {
    const bounds = [options.turnTokens, input.tokenBudget].filter(
      (it): it is number => typeof it === "number",
    );
    return bounds.length ? Math.min(...bounds) : undefined;
  }

  // --- Action & MCP tool execution -------------------------------------------------------------------------------

  protected async runAction(
    options: AiPrimitiveOptions,
    tool: AiTool,
    call: AiToolCall,
    user: UserAccountToken | undefined,
    signal: AbortSignal = this.alepha.context.signal,
  ): Promise<AiToolMessage> {
    if (tool.kind === "tool") {
      return this.runMcpTool(options, tool, call, user, signal);
    }
    if (tool.kind !== "action") {
      return this.toolError(call, `Tool '${call.name}' is not an action.`);
    }
    try {
      if (!call.input || typeof call.input !== "object") {
        throw new TypeError(
          `Tool input must be an object, got ${call.input === null ? "null" : typeof call.input}.`,
        );
      }
      const input: Record<string, unknown> = {};
      for (const part of ["params", "query", "body"] as const) {
        if (tool.parts.includes(part) && call.input[part] !== undefined) {
          input[part] = call.input[part];
        }
      }
      const result = await this.asUser(user, () =>
        tool.action.run(input as any, { user }),
      );
      return {
        role: "tool",
        callId: call.id,
        name: call.name,
        content: this.serializeResult(options, result),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const name = error instanceof Error ? error.name : "Error";
      return this.toolError(call, `${name}: ${message}`);
    }
  }

  /**
   * Run `fn` in a fork whose only identity is `user`.
   */
  protected asUser<R>(user: UserAccountToken | undefined, fn: () => R): R {
    return this.alepha.fork(
      fn,
      user
        ? { "alepha.security.user": user }
        : {
            "alepha.security.user": undefined,
            "alepha.http.request": undefined,
          },
    );
  }

  protected async runMcpTool(
    options: AiPrimitiveOptions,
    tool: Extract<AiTool, { kind: "tool" }>,
    call: AiToolCall,
    user: UserAccountToken | undefined,
    signal: AbortSignal,
  ): Promise<AiToolMessage> {
    try {
      const context: McpContext = { signal };
      const result = await this.alepha.context.withSignal(signal, () =>
        this.asUser(user, () => tool.tool.execute(call.input, context)),
      );
      return {
        role: "tool",
        callId: call.id,
        name: call.name,
        content: this.serializeResult(options, result),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const name = error instanceof Error ? error.name : "Error";
      return this.toolError(call, `${name}: ${message}`);
    }
  }

  // --- Helpers ---------------------------------------------------------------------------------------------------

  protected async offeredTo(
    options: AiPrimitiveOptions,
    tools: Map<string, AiTool>,
    input: AiTurnInput,
  ): Promise<AiToolDefinition[]> {
    const definitions = this.definitionsOf(tools);
    const names =
      input.tools ??
      (options.allow
        ? await options.allow({
            user: input.user,
            context: input.context,
          })
        : undefined);
    if (!names) {
      return definitions;
    }
    const allowed = new Set(names);
    return definitions.filter((tool) => allowed.has(tool.name));
  }

  protected isOffered(name: string, offered: AiToolDefinition[]): boolean {
    return offered.some((tool) => tool.name === name);
  }

  protected unavailable(call: AiToolCall): AiToolMessage {
    return this.toolError(
      call,
      `Tool '${call.name}' is not available to this user.`,
    );
  }

  protected toolError(call: AiToolCall, message: string): AiToolMessage {
    return {
      role: "tool",
      callId: call.id,
      name: call.name,
      content: message,
      isError: true,
    };
  }

  protected serializeResult(
    options: AiPrimitiveOptions,
    result: unknown,
  ): string {
    return this.resultText.fit(
      result,
      options.maxResultLength ?? this.provider.toolResultLength,
    );
  }

  protected summaryOf(
    options: AiPrimitiveOptions,
    call: AiToolCall,
    result: AiToolMessage,
  ): { summary?: string } {
    if (!options.summarize || result.isError) {
      return {};
    }
    try {
      const summary = options.summarize({
        name: call.name,
        input:
          call.input && typeof call.input === "object"
            ? (call.input as Record<string, unknown>)
            : {},
        content: result.content,
      });
      return summary ? { summary } : {};
    } catch {
      return {};
    }
  }

  protected needsConfirmation(
    options: AiPrimitiveOptions,
    tool: AiTool,
  ): boolean {
    if (tool.kind === "client") {
      return false;
    }
    if (tool.kind === "tool") {
      const info = { name: tool.definition.name, method: "TOOL" };
      return options.confirm
        ? options.confirm(info)
        : tool.tool.options.annotations?.readOnlyHint !== true;
    }
    const info = { name: tool.definition.name, method: tool.action.method };
    return options.confirm ? options.confirm(info) : info.method !== "GET";
  }

  protected unanswered(messages: AiMessage[]): AiToolCall[] {
    let index = messages.length - 1;
    const answered = new Set<string>();
    while (index >= 0 && messages[index].role === "tool") {
      answered.add((messages[index] as AiToolMessage).callId);
      index--;
    }
    const last = messages[index];
    if (last?.role !== "assistant") {
      return [];
    }
    return (last.toolCalls ?? []).filter((call) => !answered.has(call.id));
  }

  protected signalOf(
    options: AiPrimitiveOptions,
    input: AiTurnInput,
  ): AbortSignal {
    const signals = [this.alepha.context.signal];
    if (input.signal) {
      signals.push(input.signal);
    }
    if (options.timeout !== undefined) {
      signals.push(
        AbortSignal.timeout(
          this.dateTime.duration(options.timeout).asMilliseconds(),
        ),
      );
    }
    return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  }

  protected modelName(
    options: AiPrimitiveOptions,
    model = options.model,
  ): string {
    try {
      return this.provider.resolveModel({ model });
    } catch {
      return this.provider.name;
    }
  }

  protected isMcpTool(tool: unknown): tool is ToolPrimitive<any> {
    const it = tool as Partial<ToolPrimitive<any>> | undefined;
    return (
      typeof it?.execute === "function" &&
      typeof it?.toDescriptor === "function"
    );
  }

  protected toTool(
    agentName: string,
    tool: ActionPrimitive<any> | ToolPrimitive<any> | AiClientTool,
  ): AiTool {
    if (this.isMcpTool(tool)) {
      this.toolSchema.assertName(tool.name);
      const params = tool.options.schema?.params;
      return {
        kind: "tool",
        tool,
        definition: {
          name: tool.name,
          description: tool.description,
          inputSchema: params
            ? this.actionToolSchema.toJsonSchema(params)
            : { type: "object", properties: {} },
        },
      };
    }

    if ((tool as AiClientTool).kind === "client") {
      const client = tool as AiClientTool;
      this.toolSchema.assertName(client.name);
      return {
        kind: "client",
        definition: {
          name: client.name,
          description: client.description,
          inputSchema: this.actionToolSchema.toJsonSchema(client.schema),
        },
      };
    }

    const action = tool as ActionPrimitive<any>;
    this.toolSchema.assertName(action.name);
    let built: ReturnType<ActionToolSchema["fromAction"]>;
    try {
      built = this.actionToolSchema.fromAction(action);
    } catch (error) {
      if (error instanceof AlephaError) {
        throw new AiConfigError(
          {},
          { message: `$ai '${agentName}': ${error.message}`, cause: error },
        );
      }
      throw error;
    }
    return {
      kind: "action",
      action,
      parts: built.parts,
      definition: {
        name: built.name,
        description: built.description,
        inputSchema: built.inputSchema,
      },
    };
  }
}
