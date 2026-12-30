import { JOB_PROGRESS_TYPE, jobProgressLineSchema } from "@lore/core/machine";
import {
  AgentTranscript,
  applyTracePreviewBudget,
  ChatToolPolicy,
  normalizeTraceStep,
  stripMcpLorePrefix,
  summarizeChatToolCall,
  type TraceStepKind,
  traceContentText,
  type TraceStepCard,
  TraceStepCards,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type { ChatMessage } from "../entities/chatMessages.ts";
import { ChatSessionTitle } from "./ChatSessionTitle.ts";
import type { CredentialMask } from "./CredentialMask.ts";
import {
  type JobRunPlace,
  JobRunReader,
  type UsualCheck,
} from "./JobRunReader.ts";

export interface TurnToolStep {
  id: string;
  name: string;
  rawName?: string;
  acpKind?: string;
  title?: string;
  state: "running" | "done" | "failed";
  kind?: TraceStepKind;
  target?: string;
  startedAt?: string;
  startedAtMs?: number;
  durationMs?: number;
  preview?: string;
  previewTruncated?: boolean;
  input?: Record<string, unknown>;
  summary?: string;
  /**
   * The step's typed card payload (#E245, #Q5774): Claude Code only.
   */
  card?: TraceStepCard;
  /**
   * Where the step falls in the turn's text: the length of the text written
   * before the call, its trailing blank space left out. A Job session and a
   * personal conversation draw the text and the steps in the order they came
   * from it.
   */
  at?: number;
  /**
   * The place among the answer's cards of the one this `card_show` call
   * stored, as its result says it (#Q5914).
   */
  cardIndex?: number;
  /**
   * The harness's task that runs the call (Claude Code, #Q6540).
   */
  taskId?: string;
  /**
   * The call's command runs in the background (#Q6540): its result only said
   * it started, and the step runs until its task ends.
   */
  background?: boolean;
  /**
   * No task says when it ends (#Q6543): what it runs goes on after its
   * command, and the step ends with it.
   */
  detached?: boolean;
}

/**
 * A time the agent had ended its turn and only waited on what it runs in the
 * background (#Q6540). Without `to`, it waits now.
 */
export interface TurnWait {
  from: string;
  to?: string;
}

export interface TurnStreamState {
  text: string;
  baseText: string;
  assistantFallback: string;
  sawStreamDelta: boolean;
  needsParagraphBreak?: boolean;
  /**
   * Keeps what the agent wrote between its calls once the turn ends (a Job
   * session's and a personal conversation's, read as it was written): the
   * final reply joins that text instead of replacing it. A room's answer is
   * its final reply alone.
   */
  keepNarration?: boolean;
  /**
   * The state was read back from the stored answer in the middle of a turn
   * (another replica, a restart): the last text not flushed yet is missing
   * from it, so the final reply takes the place of what follows the last
   * step instead of joining it (#Q5914).
   */
  restored?: boolean;
  tools: TurnToolStep[];
  /**
   * Hides the credentials tools answered in this room (#Q5896).
   */
  mask?: CredentialMask;
  /**
   * A personal session's answer: the title the bot ends it with is taken
   * out of the text (#Q5987).
   */
  takesTitle?: boolean;
  /**
   * The title taken out of this turn's text.
   */
  title?: string;
  lastTextFlushedAt: number;
  /**
   * How far in its job's log the turn was read (#Q5996).
   */
  logged?: { jobId: string; offset: number };
  startedAt?: string;
  finishedAt?: string;
  model?: string;
  contextTokens?: number;
  contextWindow?: number;
  /**
   * The harness's working directory, from Claude Code's `init` line: the
   * job's checkout, which card paths are made relative to (#Q5768).
   */
  cwd?: string;
  /**
   * The process lives past a turn's end while something runs in the
   * background (a Job session's, #Q6540): such a step stays running until its
   * task ends, and the next turn follows in the same log. A chat's turn is
   * over at its `result`.
   */
  keepsTasks?: boolean;
  /**
   * When the agent waited on its background tasks, oldest first.
   */
  waits?: TurnWait[];
  /**
   * The step each run named in the job's progress lines belongs to
   * (#Q6543), by the run's id.
   */
  runs?: Map<string, JobRunPlace>;
  /**
   * How long the project's checks usually take, by `JobRunReader.usualKey`.
   */
  usual?: Map<string, UsualCheck>;
  /**
   * The Lore call the agent is writing (#Q6590): its block in the message,
   * its step, and its input as far as it came.
   */
  writing?: { index: unknown; id: string; json: string };
}

export interface TurnParseResult {
  consumedBytes: number;
  textChanged: boolean;
  toolChanged: boolean;
  /**
   * Only counts or output lines moved (#Q6543): worth a write, not at once.
   */
  progressChanged: boolean;
  /**
   * Only the text of a call being written moved (#Q6590): shown at the pace
   * of the answer's own text.
   */
  writingChanged: boolean;
  finished: boolean;
  failed?: boolean;
  error?: string;
  telemetry?: {
    model?: string;
    contextTokens?: number;
    contextWindow?: number;
  };
}

/**
 * Incrementally parses raw NDJSON stdout streams emitted by Claude Code
 * (`stream-json` with `--include-partial-messages`) and ACP agents
 * (Copilot CLI, Antigravity CLI) into structured text deltas, tool trace
 * steps, and turn telemetry (#Q4894, extracted in #Q5478).
 */
export class ChatStreamParser {
  public static readonly TOOL_ID_MAX = 64;
  public static readonly TOOL_NAME_MAX = 255;
  public static readonly TOOL_SUMMARY_MAX = 500;
  public static readonly TOOL_TARGET_MAX = 200;
  public static readonly TOOL_PREVIEW_MAX = 1000;
  public static readonly FALLBACK_TOOL_NAME = "tool";
  /**
   * How much of a call being written is read for its card.
   */
  public static readonly WRITING_MAX = 256 * 1024;
  /**
   * The waits an answer keeps, the latest ones.
   */
  public static readonly WAITS_MAX = 100;

  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly titles = $inject(ChatSessionTitle);
  protected readonly jobRuns = $inject(JobRunReader);

  /**
   * The card a `card_show` call stored, read from its result: calls made
   * together may end in another order than they were written (#Q5914).
   */
  protected cardIndexOf(name: string, result: unknown): number | undefined {
    if (stripMcpLorePrefix(name) !== ChatToolPolicy.CARD_TOOL) return undefined;
    // An ACP harness may wrap the result's JSON in a string of its own.
    const found = /\\*"index\\*"\s*:\s*(\d+)/.exec(traceContentText(result));
    return found ? Number(found[1]) : undefined;
  }

  /**
   * Takes the session's title out of the turn's text, and moves each step's
   * place by what that took before it.
   */
  public takeTitle(state: TurnStreamState): void {
    if (!state.takesTitle) return;
    const { text, title } = this.titles.take(state.text);
    if (text === state.text) return;
    for (const tool of state.tools) {
      if (tool.at !== undefined) {
        tool.at = this.titles.take(state.text.slice(0, tool.at)).text.length;
      }
    }
    state.text = text;
    if (title) state.title ??= title;
  }

  /**
   * The final reply joined to a turn whose narration is kept: most often it
   * is the last text already written. The reply comes with its credentials
   * hidden and the streamed text not yet, so they are compared hidden.
   */
  protected joinReply(state: TurnStreamState, raw: string): void {
    let reply = raw;
    if (state.takesTitle) {
      this.takeTitle(state);
      const taken = this.titles.take(raw);
      reply = taken.text.trim();
      if (taken.title) state.title ??= taken.title;
    }
    const written = state.text.trimEnd();
    const hidden = state.mask?.text(written) ?? written;
    if (!reply || hidden.endsWith(reply)) return;
    const kept = state.restored
      ? written
          .slice(
            0,
            Math.max(
              state.baseText.trimEnd().length,
              ...state.tools.map((tool) => tool.at ?? 0),
            ),
          )
          .trimEnd()
      : written;
    state.text = kept ? `${kept}\n\n${reply}` : reply;
  }

  /**
   * When the harness wrote an event, by its own clock: a log read late, after
   * a restart, still says when each step ran. The time it is read without one.
   */
  protected writtenAt(event: Record<string, unknown>): number {
    const now = this.dateTime.nowMillis();
    const said =
      typeof event.timestamp === "string"
        ? event.timestamp
        : typeof event.written_at === "string"
          ? event.written_at
          : event.type === JOB_PROGRESS_TYPE && typeof event.at === "string"
            ? event.at
            : undefined;
    const ms = said === undefined ? Number.NaN : Date.parse(said);
    return Number.isFinite(ms) ? Math.min(ms, now) : now;
  }

  /**
   * Something started in the background still runs (#Q6540).
   */
  public waitsOnTasks(state: TurnStreamState): boolean {
    return state.tools.some(
      (tool) => tool.background && tool.state === "running",
    );
  }

  /**
   * Ends every step still running, and the wait on them: the job is over.
   */
  public endRunning(
    state: TurnStreamState,
    outcome: "done" | "failed",
    atMs: number,
  ): void {
    for (const tool of state.tools) {
      this.jobRuns.close(tool, atMs);
      if (tool.state !== "running") continue;
      tool.state = outcome;
      if (tool.startedAtMs !== undefined) {
        tool.durationMs ??= Math.max(0, atMs - tool.startedAtMs);
      }
    }
    this.endWait(state, atMs);
  }

  protected startWait(state: TurnStreamState, atMs: number): void {
    const waits = (state.waits ??= []);
    if (waits.length > 0 && waits.at(-1)!.to === undefined) return;
    waits.push({ from: this.dateTime.of(atMs).toISOString() });
    if (waits.length > ChatStreamParser.WAITS_MAX) waits.shift();
  }

  protected endWait(state: TurnStreamState, atMs: number): void {
    const open = state.waits?.at(-1);
    if (!open || open.to !== undefined) return;
    open.to = this.dateTime.of(atMs).toISOString();
  }

  /**
   * Reads what Claude Code says of the tasks its calls run in (#Q6540): a
   * background command's step runs until its task ends, not until the call
   * answered. Returns whether a step changed.
   */
  protected readTaskEvent(
    event: Record<string, unknown>,
    state: TurnStreamState,
    atMs: number,
  ): boolean {
    const text = (value: unknown) =>
      typeof value === "string" && value ? value : undefined;
    const taskId = text(event.task_id);
    const callId = text(event.tool_use_id);
    const stepOf = () =>
      (callId ? state.tools.find((it) => it.id === callId) : undefined) ??
      (taskId ? state.tools.find((it) => it.taskId === taskId) : undefined);
    const end = (step: TurnToolStep, outcome: "done" | "failed") => {
      step.state = outcome;
      if (step.startedAtMs !== undefined) {
        step.durationMs = Math.max(0, atMs - step.startedAtMs);
      }
      this.jobRuns.close(step, atMs);
      if (!this.waitsOnTasks(state)) this.endWait(state, atMs);
    };

    if (event.subtype === "task_started") {
      const step = stepOf();
      if (!step || !taskId) return false;
      step.taskId = taskId;
      if (event.is_backgrounded !== true || step.state !== "running") {
        return false;
      }
      step.background = true;
      return true;
    }

    if (event.subtype === "background_tasks_changed") {
      const listed = new Set(
        (Array.isArray(event.tasks) ? event.tasks : []).map(
          (task: { task_id?: unknown }) => task?.task_id,
        ),
      );
      let changed = false;
      for (const step of state.tools) {
        if (!step.taskId) continue;
        if (listed.has(step.taskId)) {
          if (step.background) continue;
          // A command moved to the background once it ran: its call answered,
          // and it goes on.
          step.background = true;
          step.state = "running";
          delete step.durationMs;
          changed = true;
        } else if (step.background && step.state === "running") {
          // Its notification comes first; one that never came ends here.
          end(step, "done");
          changed = true;
        }
      }
      return changed;
    }

    if (event.subtype === "task_notification") {
      const step = stepOf();
      if (!step?.background) return false;
      const exit = /\(exit code (-?\d+)\)/.exec(text(event.summary) ?? "");
      const exitCode = exit ? Number(exit[1]) : undefined;
      if (
        exitCode !== undefined &&
        step.card &&
        (step.card.type === "shell" ||
          step.card.type === "tests" ||
          step.card.type === "git")
      ) {
        step.card = { ...step.card, exitCode };
      }
      end(
        step,
        event.status === "failed" || (exitCode !== undefined && exitCode !== 0)
          ? "failed"
          : "done",
      );
      return true;
    }
    return false;
  }

  protected normalizeToolName(raw: string): string {
    const firstLine =
      raw
        .split(/\r?\n/)
        .map((line) => line.replace(/\s+/g, " ").trim())
        .find((line) => line.length > 0) ?? "";
    if (!firstLine) return ChatStreamParser.FALLBACK_TOOL_NAME;
    if (firstLine.length <= ChatStreamParser.TOOL_NAME_MAX) return firstLine;
    return `${firstLine.slice(0, ChatStreamParser.TOOL_NAME_MAX - 3)}...`;
  }

  /**
   * The steps as `agentRun.tools` keeps them. A Job session keeps every card
   * (`withCards`, #Q5774), a personal conversation the Lore ones (`"lore"`,
   * #Q6590), a room none.
   *
   * `textShift` keeps each step's place in the text (`at`), less the blank
   * space the stored body lost at its start: given only when the body stored
   * is the parsed text, since a place in any other body means nothing.
   */
  public toStoredTools(
    tools: TurnToolStep[],
    withCards: boolean | "lore" = false,
    textShift?: number,
  ): NonNullable<NonNullable<ChatMessage["agentRun"]>["tools"]> {
    const mapped = tools.map((tool) => {
      const id = tool.id?.trim().slice(0, ChatStreamParser.TOOL_ID_MAX);
      const summary = tool.summary?.slice(0, ChatStreamParser.TOOL_SUMMARY_MAX);
      const target = tool.target?.slice(0, ChatStreamParser.TOOL_TARGET_MAX);
      const durationMs =
        typeof tool.durationMs === "number" && Number.isFinite(tool.durationMs)
          ? Math.max(0, Math.round(tool.durationMs))
          : undefined;
      const preview =
        tool.preview !== undefined
          ? tool.preview.slice(0, ChatStreamParser.TOOL_PREVIEW_MAX)
          : undefined;
      return {
        ...(id ? { id } : {}),
        name: this.normalizeToolName(tool.name),
        state: tool.state,
        ...(summary ? { summary } : {}),
        ...(tool.kind ? { kind: tool.kind } : {}),
        ...(target ? { target } : {}),
        ...(tool.startedAt ? { startedAt: tool.startedAt } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(preview !== undefined ? { preview } : {}),
        ...(tool.previewTruncated ? { previewTruncated: true } : {}),
        ...this.storedCardOf(tool, withCards),
        ...(textShift !== undefined && tool.at !== undefined
          ? { at: Math.max(0, tool.at - textShift) }
          : {}),
        ...(tool.cardIndex !== undefined ? { cardIndex: tool.cardIndex } : {}),
        ...(tool.background ? { background: true } : {}),
      };
    });
    return TraceStepCards.applyBudget(applyTracePreviewBudget(mapped));
  }

  /**
   * The card a step keeps. What the agent was writing goes with the call: a
   * turn cut in the middle of one leaves nothing being written.
   */
  protected storedCardOf(
    tool: TurnToolStep,
    withCards: boolean | "lore",
  ): { card?: TraceStepCard } {
    const card = tool.card;
    if (!card || !withCards) return {};
    if (card.type !== "lore") return withCards === "lore" ? {} : { card };
    if (!card.writing || tool.state === "running") return { card };
    const { writing: _writing, ...rest } = card;
    return { card: rest };
  }

  /**
   * Draws the call the agent is writing on its step (#Q6590).
   */
  protected showWriting(state: TurnStreamState): void {
    const writing = state.writing;
    const step = writing && state.tools.find((it) => it.id === writing.id);
    if (!writing || !step) return;
    const card = TraceStepCards.writingCard(
      step.rawName ?? step.name,
      writing.json,
      (text) => state.mask?.partial(text) ?? text,
    );
    if (card) step.card = card;
  }

  /**
   * Reads a line Bay wrote of a command's own progress (#Q6543).
   */
  protected readProgress(
    event: Record<string, unknown>,
    state: TurnStreamState,
    atMs: number,
  ): "none" | "counts" | "shown" {
    const line = jobProgressLineSchema.safeParse(event).data;
    if (!line) return "none";
    const waited = this.waitsOnTasks(state);
    const changed = this.jobRuns.read(line, state, atMs);
    const waits = this.waitsOnTasks(state);
    // One started, or went on, after the turn ended: the agent waits on it.
    if (waits && !waited && state.finishedAt) this.startWait(state, atMs);
    if (!waits && waited) this.endWait(state, atMs);
    return changed;
  }

  /**
   * Incrementally parses newly arrived stdout JSONL lines for Claude Code
   * (`stream-json` with `--include-partial-messages`) or Copilot/ACP CLI,
   * updating `state` in place with text deltas and tool trace steps while
   * ignoring replayed/meta/synthetic user lines (#Q4894).
   */
  public parseTurnLines(
    agentCli: string,
    lines: Array<{ line: string; bytes: number }>,
    state: TurnStreamState,
  ): TurnParseResult {
    let consumedBytes = 0;
    let textChanged = false;
    let toolChanged = false;
    let progressChanged = false;
    let writingChanged = false;
    let finished = false;
    let failed = false;
    let error: string | undefined;

    state.startedAt ??= this.dateTime.nowISOString();
    // When the event being read was written.
    let clock = this.dateTime.nowMillis();
    const format: "claude" | "acp" = agentCli === "claude" ? "claude" : "acp";

    const appendText = (chunk: string) => {
      if (!chunk) return;
      if (state.needsParagraphBreak) {
        state.text = `${state.text.trimEnd()}\n\n${chunk}`;
        state.needsParagraphBreak = false;
      } else {
        state.text += chunk;
      }
      textChanged = true;
    };

    const finishStepTiming = (step: TurnToolStep) => {
      if (
        step.durationMs === undefined &&
        step.startedAtMs !== undefined &&
        Number.isFinite(step.startedAtMs)
      ) {
        step.durationMs = Math.max(0, clock - step.startedAtMs);
      }
    };

    // A turn after one that ended, in the same log: the job goes on.
    const startTurn = () => {
      if (!state.keepsTasks || state.finishedAt === undefined) return;
      state.finishedAt = undefined;
      if (state.text.trim()) state.needsParagraphBreak = true;
      this.endWait(state, clock);
      toolChanged = true;
    };

    // What each tool call's terminal printed so far (Codex, #Q6073).
    const terminals = new Map<string, string>();
    const upsertTool = (
      id: string,
      rawName: string,
      nextState: "running" | "done" | "failed",
      input?: Record<string, unknown>,
      resultContent?: unknown,
      extra?: { acpKind?: string; title?: string },
    ) => {
      const cleanName = stripMcpLorePrefix(rawName);
      const contentText =
        resultContent !== undefined
          ? traceContentText(resultContent)
          : undefined;
      const existing = id ? state.tools.find((it) => it.id === id) : undefined;
      if (existing) {
        if (cleanName) existing.name = cleanName;
        if (rawName && !existing.rawName) existing.rawName = rawName;
        if (extra?.acpKind) existing.acpKind = extra.acpKind;
        if (extra?.title) existing.title = extra.title;
        existing.state = nextState;
        if (input) existing.input = input;
        if (nextState === "done") {
          const cardIndex = this.cardIndexOf(existing.name, resultContent);
          if (cardIndex !== undefined) existing.cardIndex = cardIndex;
        }
        if (nextState !== "running") {
          finishStepTiming(existing);
          this.jobRuns.close(existing, clock);
        }
        const normalized = normalizeTraceStep({
          format,
          name: existing.rawName ?? existing.name,
          acpKind: existing.acpKind,
          title: existing.title,
          input: existing.input,
          result: resultContent,
        });
        existing.kind = normalized.kind;
        if (normalized.target) existing.target = normalized.target;
        if (normalized.preview !== undefined) {
          existing.preview = normalized.preview;
          if (normalized.previewTruncated) {
            existing.previewTruncated = true;
          } else {
            delete existing.previewTruncated;
          }
        }
        const summary = summarizeChatToolCall({
          name: existing.name,
          input: existing.input,
          content: contentText,
        });
        if (summary) existing.summary = summary;
        if (format === "claude") {
          const card = TraceStepCards.build({
            name: existing.rawName ?? existing.name,
            input: existing.input,
            result: resultContent,
            isError: nextState === "failed",
            cwd: state.cwd,
          });
          if (card) existing.card = this.jobRuns.withRun(existing, card);
        }
      } else {
        if (state.text.trim().length > 0) {
          state.needsParagraphBreak = true;
        }
        const startedAtMs = clock;
        const startedAt = this.dateTime.of(clock).toISOString();
        const normalized = normalizeTraceStep({
          format,
          name: rawName || cleanName,
          acpKind: extra?.acpKind,
          title: extra?.title,
          input,
          result: resultContent,
        });
        const summary = summarizeChatToolCall({
          name: cleanName,
          input,
          content: contentText,
        });
        const card =
          format === "claude"
            ? TraceStepCards.build({
                name: rawName || cleanName,
                input,
                result: resultContent,
                isError: nextState === "failed",
                cwd: state.cwd,
              })
            : undefined;
        const step: TurnToolStep = {
          id: id || `tool-${state.tools.length}`,
          name: cleanName,
          rawName: rawName || cleanName,
          ...(extra?.acpKind ? { acpKind: extra.acpKind } : {}),
          ...(extra?.title ? { title: extra.title } : {}),
          state: nextState,
          kind: normalized.kind,
          ...(normalized.target ? { target: normalized.target } : {}),
          startedAt,
          startedAtMs,
          ...(nextState !== "running" ? { durationMs: 0 } : {}),
          ...(normalized.preview !== undefined
            ? { preview: normalized.preview }
            : {}),
          ...(normalized.previewTruncated ? { previewTruncated: true } : {}),
          ...(input ? { input } : {}),
          ...(summary ? { summary } : {}),
          ...(card ? { card } : {}),
          at: state.text.trimEnd().length,
        };
        if (nextState === "done") {
          const cardIndex = this.cardIndexOf(cleanName, resultContent);
          if (cardIndex !== undefined) step.cardIndex = cardIndex;
        }
        state.tools.push(step);
      }
      toolChanged = true;
    };

    for (const entry of lines) {
      consumedBytes += entry.bytes;
      const raw = entry.line;
      if (raw.trim().length === 0) continue;
      let event: unknown;
      try {
        event = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!event || typeof event !== "object" || Array.isArray(event)) continue;
      const rec = event as Record<string, unknown>;
      clock = this.writtenAt(rec);

      // Written by Bay, not by the agent, whatever its format.
      if (rec.type === JOB_PROGRESS_TYPE) {
        if (!state.keepsTasks) continue;
        const changed = this.readProgress(rec, state, clock);
        if (changed === "shown") toolChanged = true;
        if (changed === "counts") progressChanged = true;
        continue;
      }

      if (agentCli === "claude") {
        if (rec.isMeta === true || rec.isSynthetic === true) continue;
        if (
          rec.type === "assistant" ||
          rec.type === "user" ||
          (rec.type === "system" && rec.subtype === "init")
        ) {
          startTurn();
        }

        if (rec.type === "system" && rec.subtype !== "init") {
          if (state.keepsTasks && this.readTaskEvent(rec, state, clock)) {
            toolChanged = true;
          }
          continue;
        }

        if (rec.type === "system") {
          if (typeof rec.model === "string" && rec.model) {
            state.model = rec.model;
          }
          if (typeof rec.cwd === "string" && rec.cwd) {
            state.cwd = rec.cwd;
          }
          continue;
        }

        if (rec.type === "stream_event") {
          const inner = rec.event as Record<string, unknown> | undefined;
          if (inner?.type === "content_block_delta") {
            const delta = inner.delta as Record<string, unknown> | undefined;
            if (
              delta?.type === "text_delta" &&
              typeof delta.text === "string" &&
              delta.text.length > 0
            ) {
              state.sawStreamDelta = true;
              appendText(delta.text);
            } else if (
              delta?.type === "input_json_delta" &&
              typeof delta.partial_json === "string" &&
              state.writing &&
              state.writing.index === inner.index &&
              state.writing.json.length < ChatStreamParser.WRITING_MAX
            ) {
              state.writing.json += delta.partial_json;
              writingChanged = true;
            }
          } else if (inner?.type === "content_block_start") {
            const block = inner.content_block as
              | Record<string, unknown>
              | undefined;
            if (
              block?.type === "tool_use" &&
              typeof block.name === "string" &&
              block.name
            ) {
              // A job's next turn may begin with a call.
              startTurn();
              const id = typeof block.id === "string" ? block.id : "";
              upsertTool(id, block.name, "running");
              state.writing =
                id && TraceStepCards.LORE_WRITTEN.test(block.name)
                  ? { index: inner.index, id, json: "" }
                  : undefined;
              if (state.writing) writingChanged = true;
            }
          }
          continue;
        }

        if (rec.type === "assistant") {
          const message = rec.message as Record<string, unknown> | undefined;
          const content = message?.content;
          if (Array.isArray(content)) {
            for (const item of content) {
              if (!item || typeof item !== "object") continue;
              const block = item as Record<string, unknown>;
              if (block.type === "text" && typeof block.text === "string") {
                state.assistantFallback += block.text;
                if (!state.sawStreamDelta && block.text.length > 0) {
                  appendText(block.text);
                }
              } else if (
                block.type === "tool_use" &&
                typeof block.name === "string" &&
                block.name
              ) {
                const input =
                  block.input &&
                  typeof block.input === "object" &&
                  !Array.isArray(block.input)
                    ? (block.input as Record<string, unknown>)
                    : undefined;
                if (state.writing?.id === block.id) state.writing = undefined;
                upsertTool(
                  typeof block.id === "string" ? block.id : "",
                  block.name,
                  "running",
                  input,
                );
              }
            }
          }
          continue;
        }

        if (rec.type === "user") {
          const message = rec.message as Record<string, unknown> | undefined;
          const content = message?.content;
          if (Array.isArray(content)) {
            for (const item of content) {
              if (!item || typeof item !== "object") continue;
              const block = item as Record<string, unknown>;
              if (block.type !== "tool_result") continue;
              const id =
                typeof block.tool_use_id === "string" ? block.tool_use_id : "";
              const target =
                (id ? state.tools.find((it) => it.id === id) : undefined) ??
                state.tools.toReversed().find((it) => it.state === "running");
              if (!target) continue;
              const isErr = block.is_error === true;
              // The command started in the background: this answer only says
              // so, and its task says when it ends (#Q6540).
              if (target.background && !isErr) continue;
              target.state = isErr ? "failed" : "done";
              finishStepTiming(target);
              const normalized = normalizeTraceStep({
                format: "claude",
                name: target.rawName ?? target.name,
                input: target.input,
                result: block.content,
              });
              target.kind = normalized.kind;
              if (normalized.target) target.target = normalized.target;
              if (normalized.preview !== undefined) {
                target.preview = normalized.preview;
                if (normalized.previewTruncated) {
                  target.previewTruncated = true;
                } else {
                  delete target.previewTruncated;
                }
              }
              const card = TraceStepCards.build({
                name: target.rawName ?? target.name,
                input: target.input,
                result: block.content,
                isError: isErr,
                cwd: state.cwd,
              });
              if (card) target.card = this.jobRuns.withRun(target, card);
              this.jobRuns.close(target, clock);
              if (!isErr) {
                const cardIndex = this.cardIndexOf(target.name, block.content);
                if (cardIndex !== undefined) target.cardIndex = cardIndex;
                const contentText = traceContentText(block.content);
                const summary = summarizeChatToolCall({
                  name: target.name,
                  input: target.input,
                  content: contentText,
                });
                if (summary) target.summary = summary;
              }
              toolChanged = true;
            }
          }
          continue;
        }

        if (rec.type === "result") {
          finished = true;
          state.finishedAt = this.dateTime.nowISOString();
          const usage = rec.usage as Record<string, unknown> | undefined;
          if (usage && typeof usage.input_tokens === "number") {
            const cacheCreate =
              typeof usage.cache_creation_input_tokens === "number"
                ? usage.cache_creation_input_tokens
                : 0;
            const cacheRead =
              typeof usage.cache_read_input_tokens === "number"
                ? usage.cache_read_input_tokens
                : 0;
            state.contextTokens = usage.input_tokens + cacheCreate + cacheRead;
          }
          const modelUsage = rec.modelUsage as
            | Record<string, Record<string, unknown>>
            | undefined;
          if (modelUsage && typeof modelUsage === "object") {
            const entry =
              (state.model ? modelUsage[state.model] : undefined) ??
              Object.values(modelUsage).find(
                (v) => v && typeof v.contextWindow === "number",
              );
            if (entry && typeof entry.contextWindow === "number") {
              state.contextWindow = entry.contextWindow;
            }
          }
          if (rec.is_error === true) {
            failed = true;
            error =
              typeof rec.result === "string" && rec.result.trim()
                ? rec.result.trim()
                : Array.isArray(rec.errors) && rec.errors.length
                  ? rec.errors.map(String).join("; ")
                  : "the agent returned an error";
          } else if (
            state.keepNarration &&
            typeof rec.result === "string" &&
            state.text.trim()
          ) {
            this.joinReply(state, rec.result.trim());
          } else if (typeof rec.result === "string" && rec.result.length > 0) {
            state.text = state.baseText.trim()
              ? `${state.baseText.trimEnd()}\n\n${rec.result}`
              : rec.result;
          } else {
            state.text = state.text || state.assistantFallback;
          }
          for (const tool of state.tools) {
            if (tool.state !== "running") continue;
            if (state.keepsTasks && tool.background) continue;
            tool.state = failed ? "failed" : "done";
            finishStepTiming(tool);
            this.jobRuns.close(tool, clock);
          }
          if (this.waitsOnTasks(state)) {
            this.startWait(state, clock);
            toolChanged = true;
          }
          break;
        }
      } else {
        if (rec.method === "session/prompt") continue;
        const chosenModel = AgentTranscript.acpModelSet(rec);
        if (chosenModel) {
          state.model = chosenModel;
          continue;
        }
        if (rec.method === "session/update") {
          const params = rec.params as Record<string, unknown> | undefined;
          const update = params?.update as Record<string, unknown> | undefined;
          const kind =
            typeof update?.sessionUpdate === "string"
              ? update.sessionUpdate
              : "";
          if (kind === "user_message_chunk") continue;
          if (kind === "agent_message_chunk") {
            const content = update?.content as
              | Record<string, unknown>
              | undefined;
            if (
              content?.type === "text" &&
              typeof content.text === "string" &&
              content.text.length > 0 &&
              !AgentTranscript.acpNotice(update)
            ) {
              appendText(content.text);
            }
          } else if (kind === "tool_call" || kind === "tool_call_update") {
            const id =
              typeof update?.toolCallId === "string" ? update.toolCallId : "";
            const existing = id
              ? state.tools.find((it) => it.id === id)
              : undefined;
            const toolName =
              typeof update?.toolName === "string" && update.toolName.trim()
                ? update.toolName.trim()
                : undefined;
            const explicitName =
              typeof update?.name === "string" && update.name.trim()
                ? update.name.trim()
                : undefined;
            const title =
              typeof update?.title === "string" ? update.title : undefined;
            const rawName =
              toolName ??
              explicitName ??
              (title && title.trim()
                ? this.normalizeToolName(title)
                : (existing?.rawName ??
                  existing?.name ??
                  ChatStreamParser.FALLBACK_TOOL_NAME));
            const acpKind =
              typeof update?.kind === "string" ? update.kind : undefined;
            const nextState: "running" | "done" | "failed" =
              update?.status === "completed"
                ? "done"
                : update?.status === "failed"
                  ? "failed"
                  : "running";
            const input =
              update?.rawInput &&
              typeof update.rawInput === "object" &&
              !Array.isArray(update.rawInput)
                ? (update.rawInput as Record<string, unknown>)
                : undefined;
            const printed = AgentTranscript.acpTerminalDelta(update);
            if (printed) {
              terminals.set(id, `${terminals.get(id) ?? ""}${printed}`);
            }
            const output = printed
              ? terminals.get(id)
              : this.extractAcpToolText(update);
            upsertTool(id, rawName, nextState, input, output, {
              acpKind,
              title,
            });
          }
          continue;
        }
        const result = rec.result as Record<string, unknown> | undefined;
        const models = result?.models as Record<string, unknown> | undefined;
        if (
          typeof models?.currentModelId === "string" &&
          models.currentModelId &&
          !state.model
        ) {
          state.model = models.currentModelId;
        }
        if (result && typeof result.stopReason === "string") {
          finished = true;
          state.finishedAt = this.dateTime.nowISOString();
          const usage = AgentTranscript.acpUsage(result.usage);
          if (usage.inputTokens !== undefined) {
            state.contextTokens = usage.inputTokens;
          }
          const rawUsage = result.usage as Record<string, unknown> | undefined;
          if (typeof rawUsage?.contextWindow === "number") {
            state.contextWindow = rawUsage.contextWindow;
          }
          if (result.stopReason === "refusal") {
            failed = true;
            error = "The model refused the prompt";
          }
          for (const tool of state.tools) {
            if (tool.state !== "running") continue;
            if (state.keepsTasks && tool.background) continue;
            tool.state = failed ? "failed" : "done";
            finishStepTiming(tool);
            this.jobRuns.close(tool, clock);
          }
          break;
        }
        const rpcError = rec.error as Record<string, unknown> | undefined;
        const rpcMessage =
          typeof rpcError?.message === "string" ? rpcError.message : "";
        if (rpcError && !rpcMessage.startsWith("bay answers no ")) {
          finished = true;
          state.finishedAt = this.dateTime.nowISOString();
          failed = true;
          error = rpcMessage || "error";
          for (const tool of state.tools) {
            if (tool.state === "running") {
              tool.state = "failed";
              finishStepTiming(tool);
              this.jobRuns.close(tool, clock);
            }
          }
          break;
        }
      }
    }

    const telemetry =
      state.model !== undefined ||
      state.contextTokens !== undefined ||
      state.contextWindow !== undefined
        ? {
            ...(state.model !== undefined ? { model: state.model } : {}),
            ...(state.contextTokens !== undefined
              ? { contextTokens: state.contextTokens }
              : {}),
            ...(state.contextWindow !== undefined
              ? { contextWindow: state.contextWindow }
              : {}),
          }
        : undefined;

    if (writingChanged) this.showWriting(state);

    return {
      consumedBytes,
      textChanged,
      toolChanged,
      progressChanged,
      writingChanged,
      finished,
      ...(failed ? { failed: true } : {}),
      ...(error ? { error } : {}),
      ...(telemetry ? { telemetry } : {}),
    };
  }

  protected extractAcpToolText(
    update: Record<string, unknown> | undefined,
  ): string | undefined {
    if (!update) return undefined;
    if (typeof update.rawOutput === "string") return update.rawOutput;
    if (update.rawOutput && typeof update.rawOutput === "object") {
      return JSON.stringify(update.rawOutput);
    }
    if (Array.isArray(update.content)) {
      const parts = update.content
        .map((item) => {
          if (!item || typeof item !== "object") return "";
          const rec = item as Record<string, unknown>;
          if (typeof rec.text === "string") return rec.text;
          const inner = rec.content as Record<string, unknown> | undefined;
          return typeof inner?.text === "string" ? inner.text : "";
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join("\n");
    }
    return undefined;
  }
}
