/**
 * One model call an agent's local session log recorded: when, with which
 * model, and its tokens, fresh input apart from the cache.
 */
export interface SessionUsageRecord {
  /**
   * The call's own id in the log (a message id, an event id, a step), used
   * as the high-water mark: never counted twice.
   */
  id: string;
  /**
   * When, as an ISO timestamp. Absent when the log does not say.
   */
  at?: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * The usage of one model over a stretch of a session.
 */
export interface SessionUsageTotal {
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /**
   * How many calls it sums.
   */
  calls: number;
}

/**
 * The agents whose local session log this reads.
 */
export type SessionUsageAgent =
  | "claude"
  | "copilot"
  | "gemini-cli"
  | "antigravity";

/**
 * Reads what an agent's own local session log says each model call cost
 * (#E212): the CLI's `lore quest usage add` measures an interactive session
 * with it, and Bay the transcript of a Claude job. It reads text and answers
 * numbers: it opens no file and sends nothing anywhere, so a transcript's
 * content never leaves the machine, only the sums.
 *
 * - **Claude Code** (`~/.claude/projects/<cwd>/<session>.jsonl`): every
 *   `assistant` line carries `message.usage` and `message.model`; one
 *   message is written over several lines with the same usage, so a message
 *   id counts once. `input_tokens` is fresh, the cache apart.
 * - **Copilot CLI** (`~/.copilot/session-state/<session>/events.jsonl`):
 *   `session.usage_record` events, whose `inputTokens` counts the cache.
 * - **Gemini CLI** (`~/.gemini/tmp/<project hash>/chats/session-*.json`):
 *   one JSON file whose `gemini` messages carry `tokens`; `input` counts the
 *   cached part, and thoughts are billed as output.
 * - **Antigravity** (`brain/<conversation>/.system_generated/logs/
 *   transcript_full.jsonl`): steps with `input_tokens` (fresh),
 *   `cache_read_tokens` and `output_tokens`.
 *
 * A line that does not parse, or carries no usage, is skipped.
 */
export class SessionUsageReader {
  /**
   * The records of a log, in its order.
   */
  public read(agent: SessionUsageAgent, text: string): SessionUsageRecord[] {
    switch (agent) {
      case "claude":
        return this.claude(text);
      case "copilot":
        return this.copilot(text);
      case "gemini-cli":
        return this.gemini(text);
      case "antigravity":
        return this.antigravity(text);
    }
  }

  public claude(text: string): SessionUsageRecord[] {
    const byId = new Map<string, SessionUsageRecord>();
    for (const event of this.lines(text)) {
      if (event.type !== "assistant") continue;
      const message = event.message;
      const usage = message?.usage;
      if (!usage || typeof usage !== "object") continue;
      // Claude Code's own placeholder for a turn no model ran.
      if (message.model === "<synthetic>") continue;
      const id = String(
        message.id ?? event.requestId ?? event.uuid ?? byId.size,
      );
      byId.set(id, {
        id,
        ...(typeof event.timestamp === "string" ? { at: event.timestamp } : {}),
        ...(typeof message.model === "string" ? { model: message.model } : {}),
        inputTokens: this.count(usage.input_tokens),
        outputTokens: this.count(usage.output_tokens),
        cacheReadTokens: this.count(usage.cache_read_input_tokens),
        cacheWriteTokens: this.count(usage.cache_creation_input_tokens),
      });
    }
    return [...byId.values()];
  }

  public copilot(text: string): SessionUsageRecord[] {
    const records: SessionUsageRecord[] = [];
    for (const event of this.lines(text)) {
      if (event.type !== "session.usage_record") continue;
      const usage = event.data?.usage;
      if (!usage || typeof usage !== "object") continue;
      const read = this.count(usage.cacheReadTokens);
      const write = this.count(usage.cacheWriteTokens);
      records.push({
        id: String(event.id ?? usage.serviceRequestId ?? records.length),
        ...(typeof event.timestamp === "string" ? { at: event.timestamp } : {}),
        ...(typeof usage.model === "string" ? { model: usage.model } : {}),
        inputTokens: Math.max(0, this.count(usage.inputTokens) - read - write),
        outputTokens: this.count(usage.outputTokens),
        cacheReadTokens: read,
        cacheWriteTokens: write,
      });
    }
    return records;
  }

  public gemini(text: string): SessionUsageRecord[] {
    let session: any;
    try {
      session = JSON.parse(text);
    } catch {
      return [];
    }
    const messages: any[] = Array.isArray(session?.messages)
      ? session.messages
      : [];
    const records: SessionUsageRecord[] = [];
    for (const [index, message] of messages.entries()) {
      const tokens = message?.tokens;
      if (message?.type !== "gemini" || !tokens || typeof tokens !== "object") {
        continue;
      }
      const cached = this.count(tokens.cached);
      records.push({
        id: String(message.id ?? index),
        ...(typeof message.timestamp === "string"
          ? { at: message.timestamp }
          : {}),
        ...(typeof message.model === "string" ? { model: message.model } : {}),
        inputTokens: Math.max(0, this.count(tokens.input) - cached),
        outputTokens: this.count(tokens.output) + this.count(tokens.thoughts),
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      });
    }
    return records;
  }

  public antigravity(text: string): SessionUsageRecord[] {
    const records: SessionUsageRecord[] = [];
    for (const step of this.lines(text)) {
      if (
        typeof step.input_tokens !== "number" &&
        typeof step.output_tokens !== "number"
      ) {
        continue;
      }
      records.push({
        id: String(step.step_index ?? records.length),
        ...(typeof step.created_at === "string" ? { at: step.created_at } : {}),
        ...(typeof step.model === "string" ? { model: step.model } : {}),
        inputTokens: this.count(step.input_tokens),
        outputTokens: this.count(step.output_tokens),
        cacheReadTokens: this.count(step.cache_read_tokens),
        cacheWriteTokens: this.count(step.cache_write_tokens),
      });
    }
    return records;
  }

  /**
   * The records after a high-water mark and at or after `since`. The mark
   * is the id of the last record counted before: everything up to it is
   * skipped. A mark not found in the log (another log, or rewritten)
   * counts nothing twice either: the records at or before its time are
   * skipped.
   */
  public window(
    records: SessionUsageRecord[],
    options: { after?: { id: string; at?: string }; since?: string } = {},
  ): SessionUsageRecord[] {
    let rest = records;
    if (options.after) {
      const index = records.findIndex((it) => it.id === options.after!.id);
      if (index >= 0) {
        rest = records.slice(index + 1);
      } else if (options.after.at) {
        const mark = Date.parse(options.after.at);
        rest = records.filter((it) => !it.at || Date.parse(it.at) > mark);
      }
    }
    if (options.since) {
      const since = Date.parse(options.since);
      if (Number.isFinite(since)) {
        rest = rest.filter((it) => !it.at || Date.parse(it.at) >= since);
      }
    }
    return rest;
  }

  /**
   * Sums per model, in the order each model first appears.
   */
  public sum(records: SessionUsageRecord[]): SessionUsageTotal[] {
    const byModel = new Map<string, SessionUsageTotal>();
    for (const record of records) {
      const key = record.model ?? "";
      const total = byModel.get(key) ?? {
        ...(record.model ? { model: record.model } : {}),
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        calls: 0,
      };
      total.inputTokens += record.inputTokens;
      total.outputTokens += record.outputTokens;
      total.cacheReadTokens += record.cacheReadTokens;
      total.cacheWriteTokens += record.cacheWriteTokens;
      total.calls++;
      byModel.set(key, total);
    }
    return [...byModel.values()];
  }

  protected *lines(text: string): Generator<any> {
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      try {
        const value = JSON.parse(trimmed);
        if (value && typeof value === "object") yield value;
      } catch {
        // A line cut short, or not JSON: skipped.
      }
    }
  }

  protected count(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) && value > 0
      ? Math.floor(value)
      : 0;
  }
}
