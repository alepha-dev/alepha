/*
 * Browser-loadable: the job page parses a job's log with it (#Q4286). Pure,
 * no I/O, so its spec feeds it recorded logs of real jobs.
 */

import { JOB_PROGRESS_TYPE } from "../../machine/schemas/jobProgressLineSchema.ts";
import {
  type AgentTranscriptParser,
  agentSpecOf,
  DEFAULT_AGENT,
} from "./agentRegistry.ts";
import {
  classifyTraceStep,
  type TraceStepKind,
  traceContentText,
} from "./traceStepNormalizer.ts";

/**
 * One tool call of a run, as the job page and the chat traces draw it: its
 * name, the short of its input, the input in full and its result.
 */
export interface AgentTranscriptTool {
  id: string;
  name: string;
  /**
   * Normalized step kind (`read`, `shell`, `mcp`, `edit`, `other`), shared
   * with `ChatHostSessions` (#E223, #F1611).
   */
  kind?: TraceStepKind;
  /**
   * The command, the file path, or the Lore tool's main argument.
   */
  detail?: string;
  input: string;
  result?: string;
  state: "running" | "done" | "failed";
}

export type AgentTranscriptEntry =
  | { kind: "session"; model?: string; cwd?: string }
  | { kind: "text"; text: string }
  /**
   * A message a member sent the running job (#Q4456), as the agent CLI
   * replayed it when it read it. The job's page names who sent it.
   */
  | { kind: "message"; text: string }
  | { kind: "tools"; tools: AgentTranscriptTool[] }
  | { kind: "limit"; text: string }
  | { kind: "raw"; line: string };

/**
 * What the run reported at its end: turns, tokens and cost, and its error.
 */
export interface AgentTranscriptTotals {
  turns?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  error?: string;
}

export interface AgentTranscriptResult {
  entries: AgentTranscriptEntry[];
  /**
   * Bookkeeping events left out, by type. Counted, never shown (#Q4529):
   * the downloaded log keeps them all.
   */
  hidden: number;
  totals?: AgentTranscriptTotals;
  /**
   * Whether the agent CLI has a parser: without one, every line is raw.
   */
  parsed: boolean;
  /**
   * The lines a parser could not read (#Q4296), one entry per kind: an
   * event `type` it does not know, `unparsable` for a line that is not
   * JSON, `not-an-object` for JSON that is not an event. Never drawn: the
   * server logs them once, at the job's end. `sample` is the first line's
   * start, never the whole line.
   */
  unknown?: Array<{ kind: string; count: number; sample: string }>;
}

/**
 * A job's log as a conversation (#Q4286): what the agent said, each tool
 * call on one line with its folded result, the session's start, and the
 * run's totals. One parser per agent CLI, keyed by the job's agent (Claude
 * Code's stream-json, Copilot's ACP stream since #Q4648); a CLI with none
 * shows its lines as text.
 *
 * - **Hidden**: bookkeeping events, from {@link HIDDEN}, counted. A rate
 *   limit that stopped the run is shown.
 * - **Never raw JSON** (#Q4296): a line that is not JSON, or an event type
 *   the parser does not know, is left out of the view and counted in
 *   `unknown`, which the server logs as an error at the job's end. The
 *   log's last line, while it has no newline, is an event still arriving
 *   on a running job (its log is read by byte offsets): it is neither shown
 *   nor counted until it ends (#Q4323).
 * - **Never binary**: an image or any other non-text block in a tool
 *   result reads as `[image]`, never as its base64.
 */
export class AgentTranscript {
  /**
   * Claude Code's bookkeeping events, left out of the transcript.
   */
  public static readonly HIDDEN = new Set([
    "rate_limit_event",
    "thinking_tokens",
    "stream_event",
    "keep_alive",
    // A long tool call's heartbeat, every 30 s: the call already shows as
    // running (#Q4296).
    "tool_progress",
    // A queued input's delivery (#Q4548): Claude Code reports each message
    // sent on its stdin (a member's message to a running job, #Q4456) as
    // `command_lifecycle` frames, `{ command_uuid, state }` with a state of
    // queued, started, completed, cancelled, discarded or refused. The
    // message itself shows from its replay, so the frames say nothing more.
    "command_lifecycle",
    // What a command says of itself while it runs (#Q6543), written by Bay
    // between the agent's own lines: its card shows it.
    JOB_PROGRESS_TYPE,
  ]);

  /**
   * Claude Code event types handled by {@link claude}, apart from
   * {@link HIDDEN}.
   */
  protected static readonly CLAUDE_KNOWN = new Set([
    "rate_limit_event",
    "system",
    "assistant",
    "user",
    "result",
  ]);

  /**
   * ACP `session/update` kinds handled by {@link acp}, apart from
   * {@link ACP_HIDDEN}.
   */
  protected static readonly ACP_KNOWN_UPDATES = new Set([
    "agent_message_chunk",
    "tool_call",
    "tool_call_update",
  ]);

  /**
   * The gap marker `HostJobService.gapLine` inserts where Bay's byte cap
   * dropped the middle of a log (#Q4910, #Q5428).
   */
  public static readonly GAP_LINE =
    /^\[lore\] \d+(?:\.\d+)? MB left out: past its cap, the log keeps a run's start and its latest part$/;

  /**
   * Whether `line` is Lore's log-truncation gap marker
   * (`HostJobService.gapLine`, #Q5428).
   */
  public static isGapLine(line: string): boolean {
    return AgentTranscript.GAP_LINE.test(line.trim());
  }

  /**
   * Whether the next non-blank line starting at `pos` in `log` is a gap marker
   * (#Q5428): O(1) lookahead used by {@link unknownIn} without splitting the
   * log.
   */
  protected static nextNonBlankIsGap(log: string, pos: number): boolean {
    const len = log.length;
    let cursor = pos;
    while (cursor < len) {
      const nl = log.indexOf("\n", cursor);
      const end = nl === -1 ? len : nl;
      const line = log.slice(cursor, end);
      if (line.trim() !== "") {
        return AgentTranscript.isGapLine(line);
      }
      cursor = nl === -1 ? len : nl + 1;
    }
    return false;
  }

  /**
   * One parser per transcript format declared in `AGENT_SPECS`.
   */
  protected static readonly PARSERS: Record<
    AgentTranscriptParser,
    (log: string) => AgentTranscriptResult
  > = {
    claude: (log) => AgentTranscript.claude(log),
    acp: (log) => AgentTranscript.acp(log),
  };

  public static parse(log: string, agent?: string): AgentTranscriptResult {
    const spec = agentSpecOf(agent || DEFAULT_AGENT);
    if (!spec) {
      return {
        entries: AgentTranscript.lines(log).map((line) => ({
          kind: "raw" as const,
          line,
        })),
        hidden: 0,
        parsed: false,
      };
    }
    return AgentTranscript.PARSERS[spec.transcript](log);
  }

  /**
   * Scans an agent log for lines the transcript parser does not recognize
   * (#Q5373), returning the same `unknown` entries as {@link parse} without
   * building `entries` or tool-call payloads, and yielding between chunks so
   * multi-megabyte logs do not block the event loop.
   */
  public static async unknownIn(
    log: string,
    agent?: string,
    options: {
      yieldEveryBytes?: number;
      yield?: () => Promise<void>;
    } = {},
  ): Promise<Array<{ kind: string; count: number; sample: string }>> {
    const spec = agentSpecOf(agent || DEFAULT_AGENT);
    if (!spec) return [];
    const yieldBudget = options.yieldEveryBytes ?? 256 * 1024;
    const yieldLoop =
      options.yield ??
      (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    const unknown = new Map<
      string,
      { kind: string; count: number; sample: string }
    >();
    const miss = (kind: string, line: string) => {
      const seen = unknown.get(kind);
      if (seen) {
        seen.count++;
        return;
      }
      unknown.set(kind, { kind, count: 1, sample: line.slice(0, 200) });
    };
    const arriving = !log.endsWith("\n");
    // Locate the last non-whitespace char once so checking whether an
    // unparsable line is the trailing arriving fragment stays O(1) (#Q5373).
    let lastNonBlank = -1;
    if (arriving) {
      for (let i = log.length - 1; i >= 0; i -= 1) {
        if (!/\s/.test(log[i]!)) {
          lastNonBlank = i;
          break;
        }
      }
    }
    const isClaude = spec.transcript === "claude";
    let replaying: unknown;
    let afterGap = false;
    let pos = 0;
    let sinceYield = 0;
    const len = log.length;
    while (pos < len) {
      const nl = log.indexOf("\n", pos);
      const end = nl === -1 ? len : nl;
      const raw = log.slice(pos, end);
      pos = nl === -1 ? len : nl + 1;
      sinceYield += raw.length + 1;
      if (raw.trim() !== "") {
        if (AgentTranscript.isGapLine(raw)) {
          replaying = undefined;
          afterGap = true;
        } else {
          const wasAfterGap = afterGap;
          afterGap = false;
          let parsed = true;
          let event: unknown;
          try {
            event = JSON.parse(raw);
          } catch {
            parsed = false;
            if (
              !(arriving && pos > lastNonBlank) &&
              !wasAfterGap &&
              !AgentTranscript.nextNonBlankIsGap(log, pos)
            ) {
              miss("unparsable", raw);
            }
          }
          if (parsed) {
            if (!event || typeof event !== "object" || Array.isArray(event)) {
              miss("not-an-object", raw);
            } else if (isClaude) {
              const record = event as Record<string, any>;
              const type = String(record.type ?? "");
              if (
                !AgentTranscript.CLAUDE_KNOWN.has(type) &&
                !AgentTranscript.HIDDEN.has(type)
              ) {
                miss(type || "untyped", raw);
              }
            } else {
              const message = event as Record<string, any>;
              const method =
                typeof message.method === "string" ? message.method : undefined;
              if (replaying !== undefined) {
                if (method === undefined && message.id === replaying) {
                  replaying = undefined;
                } else if (method === "session/load") {
                  replaying = message.id;
                }
              } else if (method === "session/load") {
                replaying = message.id;
              } else if (method === "session/update") {
                const update = message.params?.update ?? {};
                const kind = String(update.sessionUpdate ?? "");
                if (
                  !AgentTranscript.ACP_KNOWN_UPDATES.has(kind) &&
                  !AgentTranscript.ACP_HIDDEN.has(kind)
                ) {
                  miss(kind || "untyped-update", raw);
                }
              }
            }
          }
        }
      }
      if (sinceYield >= yieldBudget && pos < len) {
        sinceYield = 0;
        await yieldLoop();
      }
    }
    return [...unknown.values()];
  }

  /**
   * The model the agent CLI reported at its start (#Q4304, #Q4878): Claude
   * Code's `system` / `init` event, or an ACP agent's `session/set_model`
   * (`params.modelId`) falling back to `session/new` / `session/load`'s
   * `result.models.currentModelId`. Stops once the first turn begins so a long
   * log costs only a few lines.
   */
  public static sessionModel(log: string, agent?: string): string | undefined {
    const spec = agentSpecOf(agent || DEFAULT_AGENT);
    if (spec?.transcript === "claude") {
      for (const line of AgentTranscript.lines(log)) {
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (!event || typeof event !== "object" || Array.isArray(event)) {
          continue;
        }
        const record = event as Record<string, unknown>;
        if (record.type === "system" && record.subtype === "init") {
          return typeof record.model === "string" && record.model
            ? record.model
            : undefined;
        }
      }
      return undefined;
    }
    if (spec?.transcript === "acp") {
      let currentModel: string | undefined;
      for (const line of AgentTranscript.lines(log)) {
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }
        if (!event || typeof event !== "object" || Array.isArray(event)) {
          continue;
        }
        const record = event as Record<string, any>;
        const chosen = AgentTranscript.acpModelSet(record);
        if (chosen) return chosen;
        if (record.method === "session/prompt") {
          return currentModel;
        }
        const reported = record.result?.models?.currentModelId;
        if (typeof reported === "string" && reported) {
          currentModel = reported;
        }
      }
      return currentModel;
    }
    return undefined;
  }

  protected static lines(log: string): string[] {
    return log.split("\n").filter((line) => line.trim() !== "");
  }

  /**
   * Claude Code's `--output-format stream-json`: one event per line.
   */
  protected static claude(log: string): AgentTranscriptResult {
    const entries: AgentTranscriptEntry[] = [];
    const byId = new Map<string, AgentTranscriptTool>();
    let hidden = 0;
    let totals: AgentTranscriptTotals | undefined;
    const unknown = new Map<
      string,
      { kind: string; count: number; sample: string }
    >();
    const miss = (kind: string, line: string) => {
      const seen = unknown.get(kind);
      if (seen) {
        seen.count++;
        return;
      }
      unknown.set(kind, { kind, count: 1, sample: line.slice(0, 200) });
    };
    const tools = (): AgentTranscriptTool[] => {
      const last = entries.at(-1);
      if (last?.kind === "tools") return last.tools;
      const fresh: AgentTranscriptEntry = { kind: "tools", tools: [] };
      entries.push(fresh);
      return fresh.tools;
    };

    // A run that takes messages replays every user message it reads
    // (#Q4456): its prompt first, which the Prompt tab already shows.
    let prompted = false;
    let afterGap = false;
    const lines = AgentTranscript.lines(log);
    const arriving = !log.endsWith("\n");
    for (const [index, line] of lines.entries()) {
      if (AgentTranscript.isGapLine(line)) {
        entries.push({ kind: "limit", text: line.trim() });
        afterGap = true;
        continue;
      }
      const wasAfterGap = afterGap;
      afterGap = false;
      let event: Record<string, any>;
      try {
        event = JSON.parse(line);
      } catch {
        // The last line, cut where the read stopped: the next read ends it.
        if (arriving && index === lines.length - 1) continue;
        // A JSON line split across Bay's byte-cap truncation gap (#Q5428).
        if (
          wasAfterGap ||
          (index + 1 < lines.length &&
            AgentTranscript.isGapLine(lines[index + 1]!))
        ) {
          hidden++;
          continue;
        }
        miss("unparsable", line);
        continue;
      }
      if (!event || typeof event !== "object" || Array.isArray(event)) {
        miss("not-an-object", line);
        continue;
      }
      const type = String(event.type ?? "");
      if (type === "rate_limit_event") {
        const status = event.rate_limit_info?.status;
        if (status && status !== "allowed") {
          entries.push({
            kind: "limit",
            text: `Rate limit: ${status}`,
          });
        } else {
          hidden++;
        }
        continue;
      }
      if (AgentTranscript.HIDDEN.has(type)) {
        hidden++;
        continue;
      }
      if (type === "system") {
        if (event.subtype === "init") {
          entries.push({
            kind: "session",
            ...(event.model ? { model: String(event.model) } : {}),
            ...(event.cwd ? { cwd: String(event.cwd) } : {}),
          });
        } else {
          hidden++;
        }
        continue;
      }
      if (type === "assistant") {
        const content = Array.isArray(event.message?.content)
          ? event.message.content
          : [];
        for (const part of content) {
          if (part?.type === "text" && String(part.text ?? "").trim()) {
            entries.push({ kind: "text", text: String(part.text) });
          } else if (part?.type === "tool_use") {
            const name = String(part.name ?? "tool");
            const tool: AgentTranscriptTool = {
              id: String(part.id ?? ""),
              name,
              kind: classifyTraceStep({ format: "claude", name }),
              input: JSON.stringify(part.input ?? {}, null, 2),
              state: "running",
            };
            const detail = AgentTranscript.detailOf(part.input);
            if (detail) tool.detail = detail;
            tools().push(tool);
            if (tool.id) byId.set(tool.id, tool);
          }
          // A thinking block carries no readable text: nothing to show.
        }
        continue;
      }
      if (type === "user") {
        // Claude Code's own user lines (a skill's text, a compaction
        // summary) are no member's message.
        const own =
          event.isMeta === true ||
          event.isSynthetic === true ||
          event.isCompactSummary === true;
        const said = own
          ? undefined
          : AgentTranscript.userText(event.message?.content);
        if (own && !Array.isArray(event.message?.content)) continue;
        if (said !== undefined) {
          if (prompted) entries.push({ kind: "message", text: said });
          prompted = true;
          continue;
        }
        const content = Array.isArray(event.message?.content)
          ? event.message.content
          : [];
        for (const part of content) {
          if (part?.type !== "tool_result") continue;
          const tool = byId.get(String(part.tool_use_id ?? ""));
          if (!tool) continue;
          tool.result = AgentTranscript.textOf(part.content);
          tool.state = part.is_error ? "failed" : "done";
        }
        continue;
      }
      if (type === "result") {
        totals = {
          ...(typeof event.num_turns === "number"
            ? { turns: event.num_turns }
            : {}),
          ...(typeof event.usage?.input_tokens === "number"
            ? {
                inputTokens:
                  event.usage.input_tokens +
                  (event.usage.cache_creation_input_tokens ?? 0) +
                  (event.usage.cache_read_input_tokens ?? 0),
              }
            : {}),
          ...(typeof event.usage?.output_tokens === "number"
            ? { outputTokens: event.usage.output_tokens }
            : {}),
          ...(typeof event.total_cost_usd === "number"
            ? { costUsd: event.total_cost_usd }
            : {}),
          ...(event.is_error
            ? { error: String(event.result ?? event.subtype ?? "error") }
            : {}),
        };
        continue;
      }
      miss(type || "untyped", line);
    }
    return {
      entries,
      hidden,
      ...(totals ? { totals } : {}),
      parsed: true,
      ...(unknown.size ? { unknown: [...unknown.values()] } : {}),
    };
  }

  /**
   * Notices an ACP agent's CLI sends as a message chunk of its own, with no
   * `messageId`, though the model never said them: Copilot's warning that
   * the account's GitHub-hosted Connectors could not be loaded is one. The
   * transcript shows them as their own line; a chat reply leaves them out.
   *
   * Bay keeps the same list for the job's reply (`bay/src/runners/results.ts`,
   * `ACP_NOTICES`): a notice added here is added there.
   */
  public static readonly ACP_NOTICES: RegExp[] = [
    /^Warning: Connected Connectors could not be loaded\b/,
    /^Warning: (?:Model metadata for `|Falling back from WebSockets\b|Heads up, you have less than\b)/,
  ];

  /**
   * The model Bay set on an ACP session, when this line sets one:
   * `session/set_model`, or Codex's `model` config option (#Q6073).
   */
  public static acpModelSet(record: Record<string, any>): string | undefined {
    const params = record.params;
    const id =
      record.method === "session/set_model"
        ? params?.modelId
        : record.method === "session/set_config_option" &&
            params?.configId === "model"
          ? params.value
          : undefined;
    return typeof id === "string" && id ? id : undefined;
  }

  /**
   * What a terminal printed since the last update of its tool call: Codex
   * streams a command's output there and nowhere else (#Q6073).
   */
  public static acpTerminalDelta(update: unknown): string | undefined {
    const data = (update as Record<string, any> | undefined)?._meta
      ?.terminal_output_delta?.data;
    return typeof data === "string" && data ? data : undefined;
  }

  /**
   * Whether an ACP `agent_message_chunk` update is a CLI notice.
   */
  public static acpNotice(update: unknown): boolean {
    if (!update || typeof update !== "object") return false;
    const record = update as Record<string, any>;
    if (record.messageId) return false;
    const text = record.content?.text;
    if (typeof text !== "string") return false;
    const trimmed = text.trimStart();
    return AgentTranscript.ACP_NOTICES.some((notice) => notice.test(trimmed));
  }

  /**
   * Error banner an ACP agent CLI prints when a model call fails
   * (`⚠ NOT_FOUND (code 404): Requested entity was not found.`; #Q5439).
   * Mirrors `ACP_ERROR_BANNER` in `bay/src/runners/results.ts`.
   */
  public static readonly ACP_ERROR_BANNER =
    /^⚠\uFE0F?\s+[A-Z][A-Z0-9_]*\s+\(code\s+\d+\)(?::\s*.*)?$/;

  /**
   * Extract an ACP CLI error banner from a turn's text, or undefined when
   * the text is a normal reply (#Q5439).
   */
  public static acpErrorBanner(text: string): string | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    if (AgentTranscript.ACP_ERROR_BANNER.test(trimmed)) return trimmed;
    const lines = trimmed
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const last = lines.at(-1);
    if (last && AgentTranscript.ACP_ERROR_BANNER.test(last)) return last;
    return undefined;
  }

  /**
   * ACP `session/update` kinds left out of the transcript: the session's
   * bookkeeping, its reasoning (no readable text) and a resumed session's
   * replay of what it already drew.
   */
  public static readonly ACP_HIDDEN = new Set([
    "agent_thought_chunk",
    "usage_update",
    "available_commands_update",
    "config_option_update",
    "current_mode_update",
    "session_info_update",
    "plan",
    "user_message_chunk",
  ]);

  /**
   * An agent driven over ACP (Copilot CLI, Antigravity CLI, Codex; #Q4648,
   * #Q4878, #Q6073):
   * the JSON-RPC stream Bay logs both ways, one message per line
   * (`bay/src/runners/AcpClient.ts`). Bay's `session/new` is the session, or its
   * `session/load` when the run resumes one (#Q4649), whose replay of the
   * earlier turns is left out up to its answer; `session/set_model` records
   * the chosen model on the session entry; its first `session/prompt` is the
   * prompt (the Prompt tab shows it) and every later one a member's poke. The
   * agent's `agent_message_chunk`s join into one text until a tool call;
   * `tool_call` and `tool_call_update` are a tool and its result; a
   * `session/prompt` response carries the turn's usage. A turn the agent could
   * not run answers one chunk `Error: <message>` and no usage (or a JSON-RPC
   * error): that is the run's error. Responses to the handshake and the
   * agent's own requests (a permission Bay granted) are bookkeeping.
   */
  protected static acp(log: string): AgentTranscriptResult {
    const entries: AgentTranscriptEntry[] = [];
    const byId = new Map<string, AgentTranscriptTool>();
    let hidden = 0;
    let totals: AgentTranscriptTotals | undefined;
    const unknown = new Map<
      string,
      { kind: string; count: number; sample: string }
    >();
    const miss = (kind: string, line: string) => {
      const seen = unknown.get(kind);
      if (seen) {
        seen.count++;
        return;
      }
      unknown.set(kind, { kind, count: 1, sample: line.slice(0, 200) });
    };
    const tools = (): AgentTranscriptTool[] => {
      const last = entries.at(-1);
      if (last?.kind === "tools") return last.tools;
      const fresh: AgentTranscriptEntry = { kind: "tools", tools: [] };
      entries.push(fresh);
      return fresh.tools;
    };
    // The text the agent is writing now: chunks join until a tool call.
    let writing: { kind: "text"; text: string } | undefined;
    let sessionEntry:
      | { kind: "session"; model?: string; cwd?: string }
      | undefined;
    let prompted = false;
    const steered = new Map<unknown, string>();
    // The id of a `session/load` whose replay is still arriving.
    let replaying: unknown;
    let afterGap = false;
    const lines = AgentTranscript.lines(log);
    const arriving = !log.endsWith("\n");
    for (const [index, line] of lines.entries()) {
      if (AgentTranscript.isGapLine(line)) {
        entries.push({ kind: "limit", text: line.trim() });
        writing = undefined;
        replaying = undefined;
        afterGap = true;
        continue;
      }
      const wasAfterGap = afterGap;
      afterGap = false;
      let message: Record<string, any>;
      try {
        message = JSON.parse(line);
      } catch {
        if (arriving && index === lines.length - 1) continue;
        // A JSON line split across Bay's byte-cap truncation gap (#Q5428).
        if (
          wasAfterGap ||
          (index + 1 < lines.length &&
            AgentTranscript.isGapLine(lines[index + 1]!))
        ) {
          hidden++;
          continue;
        }
        miss("unparsable", line);
        continue;
      }
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        miss("not-an-object", line);
        continue;
      }
      const method =
        typeof message.method === "string" ? message.method : undefined;
      if (replaying !== undefined) {
        // A resumed session's replay (#Q4649): the conversation an earlier
        // job drew already, up to `session/load`'s answer.
        if (method === undefined && message.id === replaying) {
          replaying = undefined;
          const reported = message.result?.models?.currentModelId;
          if (
            sessionEntry &&
            !sessionEntry.model &&
            typeof reported === "string" &&
            reported
          ) {
            sessionEntry.model = reported;
          }
          continue;
        }
        if (method === "session/update") {
          hidden++;
          continue;
        }
      }
      if (method === "session/new" || method === "session/load") {
        if (method === "session/load") replaying = message.id;
        const cwd = message.params?.cwd;
        sessionEntry = {
          kind: "session",
          ...(typeof cwd === "string" && cwd ? { cwd } : {}),
        };
        entries.push(sessionEntry);
        writing = undefined;
        continue;
      }
      const chosenModel = AgentTranscript.acpModelSet(message);
      if (chosenModel) {
        if (sessionEntry) sessionEntry.model = chosenModel;
        hidden++;
        continue;
      }
      if (method === "_session/steering") {
        // A poke into the running turn (Codex). Shown once the agent took
        // it: one it did not take is prompted again, and shown there.
        const said = AgentTranscript.acpPrompt(message.params?.prompt);
        if (said !== undefined) steered.set(message.id, said);
        hidden++;
        continue;
      }
      if (method === "session/prompt") {
        const said = AgentTranscript.acpPrompt(message.params?.prompt);
        if (prompted && said !== undefined) {
          entries.push({ kind: "message", text: said });
        }
        prompted = true;
        writing = undefined;
        continue;
      }
      if (method === "session/update") {
        const update = message.params?.update ?? {};
        const kind = String(update.sessionUpdate ?? "");
        if (kind === "agent_message_chunk") {
          const text =
            update.content?.type === "text" ? String(update.content.text) : "";
          if (!text) {
            hidden++;
            continue;
          }
          if (
            text.startsWith("Info: Operation cancelled by user") ||
            AgentTranscript.acpNotice(update)
          ) {
            // A poke cancelled the turn, or the CLI said something of its
            // own: its own line, never part of the reply around it.
            entries.push({ kind: "text", text });
            writing = undefined;
            continue;
          }
          if (writing) {
            writing.text += text;
          } else {
            writing = { kind: "text", text };
            entries.push(writing);
          }
          continue;
        }
        if (kind === "tool_call") {
          writing = undefined;
          const id = String(update.toolCallId ?? "");
          const raw = update.rawInput ?? {};
          const name = String(update.title ?? update.kind ?? "tool");
          const toolName =
            typeof update.name === "string" && update.name
              ? update.name
              : typeof update.toolName === "string" && update.toolName
                ? update.toolName
                : name;
          const acpKind =
            typeof update.kind === "string" ? update.kind : undefined;
          const tool: AgentTranscriptTool = {
            id,
            name,
            kind: classifyTraceStep({
              format: "acp",
              name: toolName,
              acpKind,
            }),
            input: JSON.stringify(raw, null, 2),
            state: AgentTranscript.acpState(update.status),
          };
          const detail = AgentTranscript.detailOf(raw);
          if (detail && detail !== tool.name) tool.detail = detail;
          const known = id ? byId.get(id) : undefined;
          if (known) {
            Object.assign(known, tool);
          } else {
            tools().push(tool);
            if (id) byId.set(id, tool);
          }
          continue;
        }
        if (kind === "tool_call_update") {
          const tool = byId.get(String(update.toolCallId ?? ""));
          if (!tool) {
            hidden++;
            continue;
          }
          let updatedResult = false;
          const printed = AgentTranscript.acpTerminalDelta(update);
          if (printed) {
            tool.result = `${tool.result ?? ""}${printed}`;
            updatedResult = true;
          }
          if (Array.isArray(update.content)) {
            const result = update.content
              .map((it: any) =>
                AgentTranscript.textOf(it?.content ? [it.content] : it),
              )
              .join("\n");
            if (result) {
              tool.result = result;
              updatedResult = true;
            }
          }
          if (update.status) {
            tool.state = AgentTranscript.acpState(update.status);
            if (
              !updatedResult &&
              tool.state === "done" &&
              tool.result === "Interrupted"
            ) {
              delete tool.result;
            }
          }
          continue;
        }
        if (AgentTranscript.ACP_HIDDEN.has(kind)) {
          hidden++;
          continue;
        }
        miss(kind || "untyped-update", line);
        continue;
      }
      if (method) {
        // The agent's own request (a permission), or a notification Bay
        // sent: bookkeeping.
        hidden++;
        continue;
      }
      if (steered.has(message.id)) {
        if (message.result?.outcome === "injected") {
          entries.push({ kind: "message", text: steered.get(message.id)! });
          writing = undefined;
        }
        steered.delete(message.id);
        hidden++;
        continue;
      }
      const result = message.result;
      const resultError =
        result && typeof result.error === "string"
          ? result.error
          : result && typeof result.error?.message === "string"
            ? result.error.message
            : undefined;
      if (
        result &&
        (typeof result.stopReason === "string" ||
          result.isError === true ||
          resultError)
      ) {
        // A turn's end ends its tool calls: one still running was
        // interrupted (a poke cancels the running turn).
        for (const tool of byId.values()) {
          if (tool.state === "running") {
            tool.state = "failed";
            tool.result ??= "Interrupted";
          }
        }
        const last = entries.at(-1);
        const said = last?.kind === "text" ? last.text.trim() : "";
        const usage = result.usage;
        const banner = AgentTranscript.acpErrorBanner(said);
        const turnError = banner
          ? banner
          : said.startsWith("Error: ") &&
              (!usage ||
                /^Error: (Execution failed:|.*(quota|\b402\b|resource_exhausted))/i.test(
                  said,
                ))
            ? said.slice("Error: ".length)
            : result.isError === true ||
                resultError ||
                result.stopReason === "error"
              ? resultError || said || "The agent turn failed"
              : result.stopReason === "refusal"
                ? "The model refused the prompt"
                : undefined;
        totals = {
          ...AgentTranscript.acpUsage(usage),
          ...(turnError ? { error: turnError } : {}),
        };
        writing = undefined;
        continue;
      }
      const reported = result?.models?.currentModelId;
      if (
        sessionEntry &&
        !sessionEntry.model &&
        typeof reported === "string" &&
        reported
      ) {
        sessionEntry.model = reported;
      }
      if (
        message.error &&
        !String(message.error.message ?? "").startsWith("bay answers no ")
      ) {
        totals = {
          ...totals,
          error: String(message.error.message ?? "error"),
        };
        continue;
      }
      // The handshake's responses, and Bay's answers to the agent.
      hidden++;
    }
    return {
      entries,
      hidden,
      ...(totals ? { totals } : {}),
      parsed: true,
      ...(unknown.size ? { unknown: [...unknown.values()] } : {}),
    };
  }

  /**
   * Maps ACP `usage` into `{ inputTokens, outputTokens }`, mirroring Bay's
   * `acpUsageTotals` (`bay/src/runners/AcpClient.ts`): folds `cachedReadTokens` /
   * `cachedWriteTokens` into `inputTokens` and `thoughtTokens` into
   * `outputTokens` only when `totalTokens` shows they are not already included.
   */
  public static acpUsage(usage: unknown): {
    inputTokens?: number;
    outputTokens?: number;
  } {
    if (!usage || typeof usage !== "object") return {};
    const u = usage as Record<string, unknown>;
    const num = (key: string) =>
      typeof u[key] === "number" ? (u[key] as number) : undefined;
    const rawIn = num("inputTokens");
    const rawOut = num("outputTokens");
    const cachedRead = num("cachedReadTokens");
    const cachedWrite = num("cachedWriteTokens");
    const thought = num("thoughtTokens");
    const total = num("totalTokens");
    if (
      rawIn === undefined &&
      rawOut === undefined &&
      cachedRead === undefined &&
      cachedWrite === undefined &&
      thought === undefined
    ) {
      return {};
    }
    let inputTokens = rawIn ?? 0;
    let outputTokens = rawOut ?? 0;
    const cached = (cachedRead ?? 0) + (cachedWrite ?? 0);
    const thoughtVal = thought ?? 0;
    if (total !== undefined && total > 0) {
      if (inputTokens + outputTokens === total) {
        // Already folded into inputTokens / outputTokens (Copilot).
      } else if (cached > 0 && inputTokens + cached + outputTokens === total) {
        // Cached separate from inputTokens; thoughtTokens already in outputTokens (Antigravity).
        inputTokens += cached;
      } else if (
        thoughtVal > 0 &&
        inputTokens + outputTokens + thoughtVal === total
      ) {
        outputTokens += thoughtVal;
      } else if (
        cached > 0 &&
        thoughtVal > 0 &&
        inputTokens + cached + outputTokens + thoughtVal === total
      ) {
        inputTokens += cached;
        outputTokens += thoughtVal;
      }
    }
    return {
      ...(rawIn !== undefined ||
      (inputTokens > 0 &&
        (cachedRead !== undefined || cachedWrite !== undefined))
        ? { inputTokens }
        : {}),
      ...(rawOut !== undefined || (outputTokens > 0 && thought !== undefined)
        ? { outputTokens }
        : {}),
    };
  }

  /**
   * A `session/prompt`'s words: its text blocks.
   */
  protected static acpPrompt(prompt: unknown): string | undefined {
    if (!Array.isArray(prompt)) return undefined;
    const text = prompt
      .filter((it) => it?.type === "text")
      .map((it) => String(it.text ?? ""))
      .join("\n");
    return text || undefined;
  }

  /**
   * An ACP tool call's status as the transcript draws it.
   */
  protected static acpState(status: unknown): AgentTranscriptTool["state"] {
    if (status === "completed") return "done";
    if (status === "failed") return "failed";
    return "running";
  }

  /**
   * A user line's words, when it is a message rather than tool results:
   * a string, or text blocks only.
   */
  protected static userText(content: unknown): string | undefined {
    if (typeof content === "string") return content;
    if (!Array.isArray(content) || content.length === 0) return undefined;
    if (!content.every((it) => it?.type === "text")) return undefined;
    return content.map((it) => String(it.text ?? "")).join("\n");
  }

  /**
   * The short of a tool's input: its command, its path, or its first short
   * string argument.
   */
  public static detailOf(input: unknown): string | undefined {
    if (!input || typeof input !== "object") return undefined;
    const record = input as Record<string, unknown>;
    for (const key of [
      "command",
      "file_path",
      "path",
      "pattern",
      "url",
      "query",
      "description",
    ]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        return AgentTranscript.shorten(value);
      }
    }
    const first = Object.entries(record).find(
      ([, value]) => typeof value === "string" || typeof value === "number",
    );
    return first
      ? AgentTranscript.shorten(`${first[0]}: ${String(first[1])}`)
      : undefined;
  }

  protected static shorten(text: string): string {
    const line = text.replace(/\s+/g, " ").trim();
    return line.length > 120 ? `${line.slice(0, 117)}...` : line;
  }

  /**
   * A tool result's text: a string, or a list of text blocks. A block with
   * no text (an image, a document) is named by its type, never printed:
   * its base64 is not something a person reads (#Q4323).
   */
  protected static textOf(content: unknown): string {
    return traceContentText(content);
  }
}
