/**
 * What a job cost with one model, as the agent reported it: Claude's
 * `modelUsage`, one per model (a Haiku subagent beside Opus is two).
 * `inputTokens` is fresh input here, the cache's apart.
 */
export interface JobModelTotals {
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
}

/**
 * What one model spent in one stretch of a job (#Q5165), from the job's own
 * transcript: `at` is when the stretch starts (a minute, wider on a long
 * job). Fresh input, the cache apart.
 */
export interface JobUsageBucket {
  at: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * What a job cost, as the agent reported it. `inputTokens` counts the
 * cache's reads and writes too, as it always has; `cacheReadTokens` and
 * `cacheWriteTokens` say how much of it they were, when the agent said
 * (#Q5135). `agent` is the adapter that ran, and `accountEnv` the variable
 * its account signed in with, which tells billed dollars from an estimate.
 */
export interface JobTotals {
  turns?: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  models?: JobModelTotals[];
  agent?: string;
  accountEnv?: string;
  /**
   * A Claude job's usage over time, from its transcript (#Q5165).
   */
  timeline?: JobUsageBucket[];
}

/**
 * Reads an agent's final reply from its stdout, line by line as it passes,
 * before the log's cap applies. An agent that ended on an error sends its
 * error as the reply with `isError`; one that printed no result sends none,
 * which is not a failure.
 */
export interface ResultReader {
  line(line: string): void;
  final(): { reply: string; isError: boolean } | undefined;
  totals(): JobTotals | undefined;
}

/**
 * Claude Code's stream-json ends on one `result` event, which is also the
 * one object `--output-format json` prints, and says what the run cost.
 */
export class ClaudeResult implements ResultReader {
  public static readonly CONTEXT_LIMIT =
    /prompt is too long|context[_ ]length[_ ]exceeded|maximum context length|context window|exceeds? (?:the )?(?:maximum |model(?:'s)? )?(?:context|token)|too many tokens|token limit|max_prompt_tokens|input length and max_tokens exceed/i;
  public static readonly RATE_LIMIT =
    /rate[_ ]limit|\b429\b|too many requests/i;
  public static readonly QUOTA = /quota|\b402\b|resource_exhausted/i;

  protected reply?: { reply: string; isError: boolean };
  protected counted?: JobTotals;
  /**
   * The session the run wrote its transcript under, from its `init` or
   * `result` event (#Q5165).
   */
  public session?: string;

  /**
   * An error that is the context window gets the `context_limit:` prefix
   * Lore shows as such; a quota or rate limit is left as it is.
   */
  public static normalizeContextLimit(message: string): string {
    const text = message.trim();
    if (!text) return "";
    if (
      text.startsWith("context_limit:") ||
      text.startsWith("quota_exceeded:")
    ) {
      return text;
    }
    if (ClaudeResult.QUOTA.test(text) || ClaudeResult.RATE_LIMIT.test(text)) {
      return text;
    }
    if (ClaudeResult.CONTEXT_LIMIT.test(text)) return `context_limit: ${text}`;
    return text;
  }

  public static parse(line: string): Record<string, any> | undefined {
    try {
      const value = JSON.parse(line);
      return value && typeof value === "object" ? value : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * A `result` for a turn that never reached the model and says nothing
   * (#Q5957). A resumed session prints one for the notification of a
   * background task the restart killed, before its real turn starts.
   */
  public static isEmptyTurn(event: Record<string, any>): boolean {
    return (
      event.type === "result" &&
      event.num_turns === 0 &&
      event.is_error !== true &&
      !(typeof event.result === "string" && event.result.trim())
    );
  }

  public line(line: string): void {
    if (!this.session && line.includes('"session_id"')) {
      const event = ClaudeResult.parse(line);
      if (typeof event?.session_id === "string") {
        this.session = event.session_id;
      }
    }
    if (!line.includes('"result"')) return;
    const event = ClaudeResult.parse(line);
    if (!event || event.type !== "result") return;
    // It never replaces the reply and the figures of a turn that worked.
    if (this.reply && ClaudeResult.isEmptyTurn(event)) return;
    const isError = event.is_error === true;
    const text = typeof event.result === "string" ? event.result : "";
    this.reply = {
      reply: isError ? ClaudeResult.normalizeContextLimit(text) : text,
      isError,
    };
    const totals: JobTotals = {};
    if (typeof event.num_turns === "number") totals.turns = event.num_turns;
    if (typeof event.total_cost_usd === "number") {
      totals.costUsd = event.total_cost_usd;
    }
    const usage = event.usage;
    if (usage && typeof usage === "object") {
      if (typeof usage.input_tokens === "number") {
        totals.inputTokens =
          usage.input_tokens +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0);
      }
      if (typeof usage.output_tokens === "number") {
        totals.outputTokens = usage.output_tokens;
      }
      if (typeof usage.cache_read_input_tokens === "number") {
        totals.cacheReadTokens = usage.cache_read_input_tokens;
      }
      if (typeof usage.cache_creation_input_tokens === "number") {
        totals.cacheWriteTokens = usage.cache_creation_input_tokens;
      }
    }
    const models = ClaudeResult.modelsOf(event.modelUsage);
    if (models.length > 0) totals.models = models;
    this.counted = Object.keys(totals).length > 0 ? totals : undefined;
  }

  /**
   * Claude Code's `modelUsage`: per model, its own tokens (camelCase,
   * fresh input apart from the cache) and its `costUSD`.
   */
  public static modelsOf(value: unknown): JobModelTotals[] {
    if (!value || typeof value !== "object") return [];
    const count = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
    const models: JobModelTotals[] = [];
    for (const [model, raw] of Object.entries(value as Record<string, any>)) {
      if (!model || !raw || typeof raw !== "object") continue;
      const entry: JobModelTotals = { model: model.slice(0, 128) };
      const input = count(raw.inputTokens);
      const output = count(raw.outputTokens);
      const read = count(raw.cacheReadInputTokens);
      const write = count(raw.cacheCreationInputTokens);
      const cost = count(raw.costUSD);
      if (input !== undefined) entry.inputTokens = input;
      if (output !== undefined) entry.outputTokens = output;
      if (read !== undefined) entry.cacheReadTokens = read;
      if (write !== undefined) entry.cacheWriteTokens = write;
      if (cost !== undefined) entry.costUsd = cost;
      models.push(entry);
    }
    return models.slice(0, 16);
  }

  public final() {
    return this.reply;
  }

  public totals() {
    return this.counted;
  }
}

interface AcpUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

/**
 * An ACP agent's reply is its last message: the `agent_message_chunk` text
 * since its last tool call. A turn ends on a `session/prompt` response with
 * its `stopReason` and, when the model ran, its `usage`.
 */
export class AcpResult implements ResultReader {
  public static readonly CANCELLED = "Info: Operation cancelled by user";

  /**
   * Notices an ACP agent's CLI prints as a message chunk of its own, with no
   * `messageId`, though the model never said them. Copilot loads the account's
   * GitHub-hosted Connectors at start and, when the token reaches none, says
   * so this way; the local MCP servers, Lore's included, still work. They stay
   * in the job's log and never become the reply.
   *
   * Lore keeps the same list for its chat and transcript
   * (`AgentTranscript.ACP_NOTICES` in `@lore/core`): a notice added here is
   * added there.
   */
  public static readonly NOTICES: RegExp[] = [
    /^Warning: Connected Connectors could not be loaded\b/,
    // Codex's own (#Q6073): a model it does not know, its transport, and a
    // subscription's usage running low.
    /^Warning: (?:Model metadata for `|Falling back from WebSockets\b|Heads up, you have less than\b)/,
  ];

  /** ACP's code for a spent quota, which its message need not name. */
  public static readonly QUOTA_CODE = -32003;

  /**
   * Error banner an ACP agent CLI prints when a model call fails
   * (`⚠ NOT_FOUND (code 404): Requested entity was not found.`,
   * `⚠ RESOURCE_EXHAUSTED (code 429): ...`; #Q5439). Matches either the whole
   * final message or its final standalone line, whether or not earlier steps
   * in the same turn reported token usage.
   */
  public static readonly ERROR_BANNER =
    /^⚠\uFE0F?\s+[A-Z][A-Z0-9_]*\s+\(code\s+\d+\)(?::\s*.*)?$/;

  protected text = "";
  protected reply?: { reply: string; isError: boolean };
  protected counted?: JobTotals;

  /** Whether an `agent_message_chunk` update is a CLI notice, not the reply. */
  public static notice(update: Record<string, any>): boolean {
    if (update?.messageId) return false;
    const text = update?.content?.text;
    if (typeof text !== "string") return false;
    const trimmed = text.trimStart();
    return AcpResult.NOTICES.some((notice) => notice.test(trimmed));
  }

  public static formatError(message: string): string {
    const text = message.trim();
    if (ClaudeResult.QUOTA.test(text) && !text.startsWith("quota_exceeded:")) {
      return `quota_exceeded: ${text}`;
    }
    return ClaudeResult.normalizeContextLimit(text);
  }

  /**
   * A JSON-RPC error as the job's reason. Codex answers a failed turn with a
   * bare `Internal error` and says why in the message before it (#Q6073).
   */
  public static errorReply(error: Record<string, any>, said: string): string {
    const message = String(error.message ?? "").trim();
    if (
      error.code === AcpResult.QUOTA_CODE &&
      !message.startsWith("quota_exceeded:")
    ) {
      return `quota_exceeded: ${message || "the agent's quota is spent"}`;
    }
    const why =
      message === "Internal error"
        ? said.trim() || String(error.data?.message ?? "") || message
        : message;
    return AcpResult.formatError(why);
  }

  /**
   * Tokens in and out of an ACP turn. When `totalTokens` shows the cached or
   * thought tokens are not already counted, they are added to their side.
   */
  public static usageTotals(usage?: AcpUsage): JobTotals | undefined {
    if (!usage || typeof usage !== "object") return undefined;
    const has = (v: unknown) => typeof v === "number";
    if (
      !has(usage.inputTokens) &&
      !has(usage.outputTokens) &&
      !has(usage.cachedReadTokens) &&
      !has(usage.cachedWriteTokens) &&
      !has(usage.thoughtTokens)
    ) {
      return undefined;
    }
    let input = usage.inputTokens ?? 0;
    let output = usage.outputTokens ?? 0;
    const cached =
      (usage.cachedReadTokens ?? 0) + (usage.cachedWriteTokens ?? 0);
    const thought = usage.thoughtTokens ?? 0;
    const total = usage.totalTokens ?? 0;
    if (total > 0 && input + output !== total) {
      if (cached > 0 && input + cached + output === total) input += cached;
      else if (thought > 0 && input + output + thought === total)
        output += thought;
      else if (
        cached > 0 &&
        thought > 0 &&
        input + cached + output + thought === total
      ) {
        input += cached;
        output += thought;
      }
    }
    const totals: JobTotals = {};
    if (
      has(usage.inputTokens) ||
      (input > 0 &&
        (has(usage.cachedReadTokens) || has(usage.cachedWriteTokens)))
    ) {
      totals.inputTokens = input;
    }
    if (has(usage.outputTokens) || (output > 0 && has(usage.thoughtTokens))) {
      totals.outputTokens = output;
    }
    // The cache apart (#Q5135), as the agent reported it: `inputTokens` above
    // already counts it.
    if (has(usage.cachedReadTokens)) {
      totals.cacheReadTokens = usage.cachedReadTokens;
    }
    if (has(usage.cachedWriteTokens)) {
      totals.cacheWriteTokens = usage.cachedWriteTokens;
    }
    return Object.keys(totals).length > 0 ? totals : undefined;
  }

  /**
   * Extract an ACP CLI error banner from a turn's text, or undefined when the
   * text is a normal reply (#Q5439).
   */
  public static errorBanner(text: string): string | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    if (AcpResult.ERROR_BANNER.test(trimmed)) return trimmed;
    const lines = trimmed
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const last = lines.at(-1);
    if (last && AcpResult.ERROR_BANNER.test(last)) return last;
    return undefined;
  }

  /**
   * Whether a turn's text is an ACP CLI's own error rather than a reply.
   */
  public static failed(text: string, usage: boolean): boolean {
    if (AcpResult.errorBanner(text) !== undefined) return true;
    if (!text.startsWith("Error: ")) return false;
    const rest = text.slice("Error: ".length);
    return (
      !usage ||
      rest.startsWith("Execution failed:") ||
      ((ClaudeResult.QUOTA.test(rest) ||
        ClaudeResult.CONTEXT_LIMIT.test(rest)) &&
        !rest.includes("\n"))
    );
  }

  public line(line: string): void {
    const message = ClaudeResult.parse(line);
    if (!message) return;
    if (message.method === "session/update") {
      const update = message.params?.update;
      if (!update) return;
      switch (update.sessionUpdate) {
        case "agent_message_chunk": {
          if (update.content?.type !== "text") return;
          if (AcpResult.notice(update)) return;
          const text = String(update.content.text ?? "");
          if (text.startsWith(AcpResult.CANCELLED)) {
            this.text = "";
            return;
          }
          this.text += text;
          return;
        }
        case "tool_call":
        case "tool_call_update":
        case "user_message_chunk":
          this.text = "";
          return;
      }
      return;
    }
    if (message.method || message.id === undefined) return;
    if (message.error) {
      this.reply = {
        reply: AcpResult.errorReply(message.error, this.text),
        isError: true,
      };
      return;
    }
    const result = message.result;
    // A steering's answer (`injected`) ends no turn: the reply goes on.
    if (typeof result?.outcome === "string") return;
    const resultError =
      typeof result?.error === "string"
        ? result.error
        : typeof result?.error?.message === "string"
          ? result.error.message
          : undefined;
    const stopReason = result?.stopReason;
    if (typeof stopReason !== "string" || !stopReason) {
      if (result?.isError === true || resultError) {
        const text = this.text.trim();
        this.reply = {
          reply: AcpResult.formatError(
            resultError || text || "the agent turn failed",
          ),
          isError: true,
        };
      }
      this.text = "";
      return;
    }
    const text = this.text.trim();
    const usage = result.usage;
    const banner = AcpResult.errorBanner(text);
    if (banner) {
      this.reply = {
        reply: AcpResult.formatError(banner),
        isError: true,
      };
    } else if (AcpResult.failed(text, usage !== undefined)) {
      this.reply = {
        reply: AcpResult.formatError(text.replace(/^Error: /, "")),
        isError: true,
      };
    } else if (
      result.isError === true ||
      resultError ||
      stopReason === "error"
    ) {
      this.reply = {
        reply: AcpResult.formatError(
          resultError || text || "the agent turn failed",
        ),
        isError: true,
      };
    } else if (stopReason === "refusal") {
      this.reply = {
        reply: `refusal: ${text || "the model refused the prompt"}`,
        isError: true,
      };
    } else if (stopReason === "max_tokens") {
      this.reply = {
        reply: `context_limit: ${text || "the model reached its token limit"}`,
        isError: true,
      };
    } else {
      this.reply = { reply: text, isError: false };
    }
    if (stopReason !== "cancelled") this.text = "";
    const totals = AcpResult.usageTotals(usage);
    if (totals) this.counted = totals;
  }

  public final() {
    return this.reply;
  }

  public totals() {
    return this.counted;
  }
}

/**
 * Splits text into lines for a reader, a line past `max` skipped whole.
 */
export class LineSplitter {
  /** The longest line read for a result. */
  public static readonly MAX_RESULT_LINE = 4 * 1024 * 1024;

  protected partial = "";
  protected skipping = false;

  protected readonly onLine: (line: string) => void;
  protected readonly max: number;

  constructor(
    onLine: (line: string) => void,
    max = LineSplitter.MAX_RESULT_LINE,
  ) {
    this.onLine = onLine;
    this.max = max;
  }

  public write(text: string): void {
    let rest = text;
    while (rest.length > 0) {
      const i = rest.indexOf("\n");
      if (i < 0) {
        this.hold(rest);
        return;
      }
      this.hold(rest.slice(0, i));
      if (!this.skipping) this.onLine(this.partial.replace(/\r$/, ""));
      this.partial = "";
      this.skipping = false;
      rest = rest.slice(i + 1);
    }
  }

  public end(): void {
    if (this.partial && !this.skipping) this.onLine(this.partial);
    this.partial = "";
    this.skipping = false;
  }

  protected hold(text: string): void {
    if (this.skipping) return;
    if (this.partial.length + text.length > this.max) {
      this.partial = "";
      this.skipping = true;
      return;
    }
    this.partial += text;
  }
}
