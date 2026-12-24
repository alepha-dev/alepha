import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { JobInputClosed } from "../errors/BayErrors.ts";
import { MCP_SERVER_NAME } from "../helpers/adapters.ts";

export { JobInputClosed };

/**
 * A run's session on an ACP agent: Lore's id names it, and the agent's own
 * id, picked in `session/new`, is kept in a file under Bay's data so a run
 * that resumes sends `session/load` with it.
 */
export class AcpSession {
  public static readonly SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

  public readonly file: string;
  public resume: boolean;

  constructor(file: string, resume: boolean) {
    this.file = file;
    this.resume = resume;
  }

  public static file(
    dataDir: string,
    project: string | undefined,
    id: string,
  ): string {
    return join(dataDir, "acp-sessions", project || "_", id);
  }

  public agentId(): string | undefined {
    try {
      const id = readFileSync(this.file, "utf8").trim();
      return AcpSession.SESSION_ID.test(id) ? id : undefined;
    } catch {
      return undefined;
    }
  }

  public record(id: string): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(this.file, `${id}\n`, { mode: 0o600 });
  }
}

export interface AcpClientOptions {
  cwd: string;
  prompt: string;
  mcpUrl?: string;
  key?: string;
  model?: string;
  /** How the agent takes `model`; `session/set_model` when absent. */
  modelMethod?: "session/set_model" | "session/set_config_option";
  version: string;
  session?: AcpSession;
  /** A chat: input stays open between turns, closed after an idle window. */
  keepOpen?: boolean;
  idleMillis?: number;
  /** Bay's own lines, as logged: the key never in them. */
  logOwn: (line: string) => void;
  note: (line: string) => void;
  onTurnEnd?: () => void;
  onTurnStart?: () => void;
}

/**
 * The client side of the Agent Client Protocol: JSON-RPC 2.0, one message
 * per line, on the agent's stdin and stdout. `initialize` declares no client
 * capability; `session/new` (or `session/load`) carries the job's directory
 * and Lore's MCP server, its key in a header, so the key is on no command
 * line, in no file and in no environment; then `session/prompt`. A
 * `job-message` is one more `session/prompt` on the same session, or, on an
 * agent that declares it (Codex, #Q6073), a `_session/steering` into the turn
 * that runs: its `session/prompt` waits for that turn to end.
 *
 * The agent's own requests are answered at once: a permission request with
 * its allow option, anything else with an error. The run ends when every
 * prompt has its response: Bay closes the agent's stdin and it exits.
 */
export class AcpClient {
  public static readonly CHAT_IDLE_MILLIS = 3 * 60_000;

  /**
   * Why a run given Lore's server cannot go on with the agent whose
   * `initialize` answered `result`, or "" when it can (#Q5197). Lore's server
   * is an `http` one, and an ACP agent takes one only when it declares
   * `agentCapabilities.mcpCapabilities.http`: one that does not drops it
   * without a word, and the job would run with no Lore tool and end green, as
   * Copilot CLI 1.0.20 did. A run given no server needs no capability.
   */
  public static mcpRefusal(mcpUrl: string | undefined, result: any): string {
    if (!mcpUrl) return "";
    if (result?.agentCapabilities?.mcpCapabilities?.http === true) return "";
    const info = result?.agentInfo ?? {};
    const agent =
      [info.name, info.version]
        .filter((part) => typeof part === "string" && part)
        .join(" ") || "the agent";
    return (
      `${agent} declares no MCP server over HTTP (agentCapabilities.mcpCapabilities.http), ` +
      "so it would run without Lore's tools: update the agent CLI for the jobs user " +
      "(copilot update for Copilot), then run the job again"
    );
  }

  protected writeLine?: (line: string) => void;
  protected endInput?: () => void;
  protected closed = false;
  protected nextId = 0;
  protected readonly calls = new Map<number, string>();
  protected sessionId = "";
  protected pendingSessionId = "";
  protected loading = "";
  protected queued: string[] = [];
  protected prompts = 0;
  /** The agent takes `_session/steering` while a turn runs. */
  protected steering = false;
  /** Messages steered and not answered yet, by call id. */
  protected readonly steers = new Map<number, string>();
  protected failed = "";
  protected idleTimer?: ReturnType<typeof setTimeout>;

  protected readonly options: AcpClientOptions;

  constructor(options: AcpClientOptions) {
    this.options = options;
  }

  public start(writeLine: (line: string) => void, endInput: () => void): void {
    this.writeLine = writeLine;
    this.endInput = endInput;
    this.call("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "bay", version: this.options.version },
    });
  }

  public get failure(): string {
    return this.failed;
  }

  public get isClosed(): boolean {
    return this.closed;
  }

  public close(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (this.closed) return;
    this.closed = true;
    this.endInput?.();
  }

  public poke(text: string): void {
    if (this.closed) throw new JobInputClosed();
    if (this.options.keepOpen && this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
      this.options.onTurnStart?.();
    }
    if (!this.sessionId) {
      this.queued.push(text);
      return;
    }
    if (this.steering && this.prompts > 0) {
      this.call("_session/steering", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text }],
        _meta: { steering: { idleBehavior: "promptRequired" } },
      });
      this.steers.set(this.nextId, text);
      return;
    }
    this.sendPrompt(text);
  }

  /** One line of the agent's stdout. */
  public line(raw: string): void {
    let message: Record<string, any>;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!message || message.id === undefined || message.id === null) return;
    if (message.method) {
      this.answer(message.id, message.method, message.params);
      return;
    }
    const method = this.calls.get(message.id);
    if (!method) return;
    this.calls.delete(message.id);
    const error: string | undefined = message.error
      ? String(message.error.message ?? "")
      : undefined;
    switch (method) {
      case "initialize":
        if (error !== undefined)
          return this.fail(`the agent refused initialize: ${error}`);
        {
          const why = AcpClient.mcpRefusal(this.options.mcpUrl, message.result);
          if (why) return this.fail(why);
        }
        this.steering = message.result?._meta?.steering?.supported === true;
        if (this.options.session?.resume) return this.loadSession();
        return this.openSession("session/new", {});
      case "session/new": {
        const id = message.result?.sessionId;
        if (error !== undefined || typeof id !== "string" || !id) {
          return this.fail(
            `the agent refused session/new: ${error ?? "no session id"}`,
          );
        }
        if (this.options.session) {
          if (!AcpSession.SESSION_ID.test(id)) {
            return this.fail(
              `the agent answered a session id Bay cannot keep: ${id}`,
            );
          }
          try {
            this.options.session.record(id);
          } catch (e) {
            return this.fail(
              `could not record the session: ${(e as Error).message}`,
            );
          }
        }
        return this.ready(id);
      }
      case "session/load":
        if (error !== undefined)
          return this.fail(`the agent could not load the session: ${error}`);
        return this.ready(this.loading);
      case "session/set_model":
      case "session/set_config_option": {
        if (error !== undefined)
          return this.fail(
            `the agent refused the model ${this.options.model} (${method}): ${error}`,
          );
        const id = this.pendingSessionId;
        this.pendingSessionId = "";
        return this.opened(id);
      }
      case "session/prompt":
        this.prompts = Math.max(0, this.prompts - 1);
        return this.settle();
      case "_session/steering": {
        const text = this.steers.get(message.id);
        this.steers.delete(message.id);
        // Its turn ended first, or would not take it: a turn of its own.
        if (text !== undefined && message.result?.outcome !== "injected") {
          return this.sendPrompt(text);
        }
        return this.settle();
      }
    }
  }

  /** Every message answered: the run ends, or a chat waits for the next. */
  protected settle(): void {
    if (this.prompts > 0 || this.queued.length > 0 || this.steers.size > 0)
      return;
    if (this.options.keepOpen) this.armIdle();
    else this.close();
  }

  protected armIdle(): void {
    if (this.closed) return;
    this.options.onTurnEnd?.();
    clearTimeout(this.idleTimer);
    const wait = this.options.idleMillis ?? AcpClient.CHAT_IDLE_MILLIS;
    this.idleTimer = setTimeout(() => {
      if (this.closed || this.prompts > 0 || this.queued.length > 0) return;
      this.close();
      this.options.note(
        `chat session idle for ${Math.round(wait / 60_000)} min: closing input`,
      );
    }, wait);
  }

  protected call(method: string, params: unknown, logged?: unknown): void {
    this.nextId++;
    this.calls.set(this.nextId, method);
    const message = { jsonrpc: "2.0", id: this.nextId, method, params };
    this.send(message, logged ? { ...message, params: logged } : undefined);
  }

  protected send(message: unknown, logged?: unknown): void {
    if (this.closed) return;
    const line = `${JSON.stringify(message)}\n`;
    this.writeLine?.(line);
    this.options.logOwn(logged ? `${JSON.stringify(logged)}\n` : line);
  }

  protected sendPrompt(text: string): void {
    this.prompts++;
    this.call("session/prompt", {
      sessionId: this.sessionId,
      prompt: [{ type: "text", text }],
    });
  }

  protected openSession(method: string, extra: Record<string, unknown>): void {
    const servers = (auth: string) =>
      this.options.mcpUrl
        ? [
            {
              type: "http",
              name: MCP_SERVER_NAME,
              url: this.options.mcpUrl,
              headers: [{ name: "Authorization", value: auth }],
            },
          ]
        : [];
    const params = (auth: string) => ({
      cwd: this.options.cwd,
      mcpServers: servers(auth),
      ...extra,
    });
    this.call(
      method,
      params(`Bearer ${this.options.key ?? ""}`),
      params("Bearer <redacted>"),
    );
  }

  protected loadSession(): void {
    const id = this.options.session?.agentId();
    // Read by Lore's `ChatSessionResume`: the wording is a contract.
    if (!id)
      return this.fail("this bay has no record of the session to resume");
    this.loading = id;
    this.openSession("session/load", { sessionId: id });
  }

  protected ready(id: string): void {
    if (this.options.model) {
      this.pendingSessionId = id;
      if (this.options.modelMethod === "session/set_config_option") {
        this.call("session/set_config_option", {
          sessionId: id,
          configId: "model",
          value: this.options.model,
        });
        return;
      }
      this.call("session/set_model", {
        sessionId: id,
        modelId: this.options.model,
      });
      return;
    }
    this.opened(id);
  }

  protected opened(id: string): void {
    this.sessionId = id;
    this.sendPrompt(this.options.prompt);
    for (const text of this.queued) this.sendPrompt(text);
    this.queued = [];
  }

  protected answer(id: unknown, method: string, params: any): void {
    if (method === "session/request_permission") {
      const options: Array<{ optionId?: string; kind?: string }> =
        params?.options ?? [];
      const chosen =
        options.find((o) => o.kind === "allow_once")?.optionId ??
        options.find((o) => o.kind === "allow_always")?.optionId;
      if (chosen) {
        this.send({
          jsonrpc: "2.0",
          id,
          result: { outcome: { outcome: "selected", optionId: chosen } },
        });
        return;
      }
    }
    this.send({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `bay answers no ${method}: a job runs with no person to ask`,
      },
    });
  }

  protected fail(why: string): void {
    if (!this.failed) this.failed = why;
    this.close();
  }
}

/**
 * An ACP agent streams its reply and its thinking a few words per
 * `session/update`: consecutive chunks of one kind, one session and one
 * message are written as one line, so a long run does not fill the log's
 * cap with thousands of tiny lines. Held chunks go out on the next other
 * line, after 2 s or 32 KiB, and at the end. A cancellation chunk is never
 * merged. A chat's log is not merged: chat streams its reply from it.
 */
export class ChunkMerger {
  public static readonly MAX_BYTES = 32 * 1024;
  public static readonly MAX_AGE_MILLIS = 2_000;

  protected group?: {
    key: string;
    first: Record<string, any>;
    text: string;
    since: number;
  };

  protected readonly write: (line: string) => void;
  protected readonly pass: boolean;
  protected readonly now: () => number;

  constructor(
    write: (line: string) => void,
    pass = false,
    now: () => number = () => performance.now(),
  ) {
    this.write = write;
    this.pass = pass;
    this.now = now;
  }

  public line(line: string): void {
    const chunk = this.pass ? undefined : ChunkMerger.chunkOf(line);
    if (!chunk) {
      this.flush();
      this.write(`${line}\n`);
      return;
    }
    if (this.group && this.group.key !== chunk.key) this.flush();
    if (!this.group) {
      this.group = {
        key: chunk.key,
        first: chunk.message,
        text: "",
        since: this.now(),
      };
    }
    this.group.text += chunk.text;
    if (
      this.group.text.length >= ChunkMerger.MAX_BYTES ||
      this.now() - this.group.since >= ChunkMerger.MAX_AGE_MILLIS
    ) {
      this.flush();
    }
  }

  public flush(): void {
    const group = this.group;
    if (!group) return;
    this.group = undefined;
    const message = structuredClone(group.first);
    message.params.update.content.text = group.text;
    this.write(`${JSON.stringify(message)}\n`);
  }

  protected static chunkOf(line: string) {
    if (!line.includes("_chunk")) return undefined;
    let message: Record<string, any>;
    try {
      message = JSON.parse(line);
    } catch {
      return undefined;
    }
    const update = message?.params?.update;
    const kind = update?.sessionUpdate;
    if (
      message.method !== "session/update" ||
      (kind !== "agent_message_chunk" && kind !== "agent_thought_chunk") ||
      update.content?.type !== "text" ||
      typeof update.content.text !== "string" ||
      update.content.text.startsWith("Info: Operation cancelled by user")
    ) {
      return undefined;
    }
    return {
      key: `${kind}\u0000${message.params.sessionId ?? ""}\u0000${update.messageId ?? ""}`,
      message,
      text: update.content.text as string,
    };
  }
}
