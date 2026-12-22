import type { Writable } from "node:stream";

import {
  IdleError,
  JobInputClosed,
  JobInputNone,
} from "../errors/BayErrors.ts";
import type { AcpClient } from "./AcpClient.ts";
import { ClaudeResult } from "./results.ts";

export { IdleError, JobInputNone };

/**
 * A running agent job's stdin: what lets a member poke it. Claude Code
 * reads user messages as stream-json lines, the prompt first; an ACP agent
 * takes one more `session/prompt`. A job nobody pokes still ends as with
 * `-p`: its input closes once a turn ended with no background task left, or
 * shortly after its last background task when no turn follows.
 */
export class JobInput {
  public static readonly MAX_JOB_MESSAGE = 32 * 1024;

  protected stdin?: Writable;
  protected acp?: AcpClient;
  protected closed = false;
  public onSend?: () => void;

  protected static userLine(text: string): string {
    return `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`;
  }

  public open(stdin: Writable, prompt: string): void {
    this.stdin = stdin;
    stdin.on("error", () => {});
    stdin.write(JobInput.userLine(prompt));
  }

  public openAcp(client: AcpClient): void {
    this.acp = client;
  }

  public get isClosed(): boolean {
    return this.closed || (this.acp?.isClosed ?? false);
  }

  public send(text: string): void {
    if (this.acp) {
      if (this.closed) throw new JobInputClosed();
      this.acp.poke(text);
      return;
    }
    if (!this.stdin) throw new JobInputNone();
    if (this.closed) throw new JobInputClosed();
    this.onSend?.();
    this.stdin.write(JobInput.userLine(text));
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.acp?.close();
    this.stdin?.end();
  }
}

/** What an {@link InputCloser} reports of the turns it reads. */
export interface TurnListener {
  /** A turn ended with nothing left to wait for. */
  onTurnEnd: () => void;
  onTurnStart: () => void;
}

/**
 * Reads Claude Code's stdout lines and says when a turn starts, and when one
 * ended (a `result`) with no background task left: a job then closes its
 * input, a chat keeps it open.
 *
 * An empty turn (#Q5957) ends nothing by itself: a resumed job opens on one,
 * before its real turn.
 *
 * Nor does the last background task (#Q6055): Claude Code reports the empty
 * list, then starts the turn that reads the task's result a moment later. The
 * end is held {@link SETTLE_MILLIS} for that turn, and given up when it starts.
 */
export class InputCloser {
  /**
   * How long the turn after the last background task has to start. The CLI
   * takes about 50 ms; the rest is for a loaded host.
   */
  public static readonly SETTLE_MILLIS = 5_000;

  protected settling?: ReturnType<typeof setTimeout>;
  protected tasks = 0;
  /** A turn is running: something started since the last `result`. */
  protected running = false;
  /** The last turn that did something has ended. */
  protected idle = false;

  protected readonly listener: TurnListener;
  protected readonly chat: boolean;
  protected readonly settleMillis: number;

  constructor(
    listener: TurnListener,
    chat = false,
    settleMillis = InputCloser.SETTLE_MILLIS,
  ) {
    this.listener = listener;
    this.chat = chat;
    this.settleMillis = settleMillis;
  }

  /** The process is gone: a held end is no longer reported. */
  public end(): void {
    clearTimeout(this.settling);
    this.settling = undefined;
  }

  /**
   * A message was written to the agent: a held end waits anew, for the turn
   * that message starts.
   */
  public sent(): void {
    if (this.settling) this.settle();
  }

  protected settle(): void {
    clearTimeout(this.settling);
    this.settling = setTimeout(() => {
      this.settling = undefined;
      this.listener.onTurnEnd();
    }, this.settleMillis);
  }

  public line(raw: string): void {
    if (!raw.includes('"type"')) return;
    const event = ClaudeResult.parse(raw);
    if (!event) return;
    if (
      event.type === "system" &&
      event.subtype === "background_tasks_changed"
    ) {
      this.tasks = Array.isArray(event.tasks) ? event.tasks.length : 0;
      this.end();
      if (this.tasks === 0 && this.idle && !this.running) this.settle();
    } else if (
      event.type === "user" ||
      (event.type === "system" && event.subtype === "init")
    ) {
      this.end();
      this.running = true;
      this.listener.onTurnStart();
    } else if (event.type === "result") {
      this.end();
      this.running = false;
      if (this.chat || !ClaudeResult.isEmptyTurn(event)) this.idle = true;
      if (this.tasks === 0 && this.idle) this.listener.onTurnEnd();
    }
  }
}

/**
 * The idle guard: an agent job that writes nothing is poked, then killed.
 * After `idleSeconds` with no byte on stdout or stderr (Bay's own lines do
 * not count), it writes one message to the agent, as a member's
 * `job-message` would; if nothing follows within the further window (as
 * long again, 10 min at most), it stops the job, which acks `timed_out`.
 * One poke per job: a second silence is killed without one.
 */
export class IdleGuard {
  public static readonly DEFAULT_IDLE_SECONDS = 20 * 60;
  public static readonly MAX_POKE_WINDOW_SECONDS = 10 * 60;

  public static span(seconds: number): string {
    return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
  }

  protected last: number;
  protected poked = false;
  protected pokedAt = 0;
  protected answered = false;
  protected paused = false;
  protected timer?: ReturnType<typeof setInterval>;
  protected readonly window: number;

  protected readonly idleSeconds: number;
  protected readonly poke: (text: string) => void;
  protected readonly note: (line: string) => void;
  protected readonly stop: (error: IdleError) => void;
  protected readonly now: () => number;

  constructor(
    idleSeconds: number,
    poke: (text: string) => void,
    note: (line: string) => void,
    stop: (error: IdleError) => void,
    now: () => number = () => performance.now(),
    tickMillis = 1_000,
  ) {
    this.idleSeconds = idleSeconds;
    this.poke = poke;
    this.note = note;
    this.stop = stop;
    this.now = now;
    this.window = Math.min(idleSeconds, IdleGuard.MAX_POKE_WINDOW_SECONDS);
    this.last = now();
    this.timer = setInterval(() => this.tick(), tickMillis);
  }

  public output(): void {
    this.last = this.now();
    if (this.poked && this.pokedAt > 0) this.answered = true;
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    this.paused = false;
    this.last = this.now();
  }

  public end(): void {
    clearInterval(this.timer);
  }

  protected tick(): void {
    if (this.paused) return;
    const silent = (this.now() - this.last) / 1000;
    if (!this.poked && silent >= this.idleSeconds) {
      this.poked = true;
      this.pokedAt = this.now();
      try {
        this.poke(
          `Bay: this job has written nothing for ${IdleGuard.span(this.idleSeconds)}. If you are waiting on a background task, check whether it is still running: its notification may never come. Then carry on, or end your turn.`,
        );
        this.note(
          `no output for ${IdleGuard.span(this.idleSeconds)}: the agent was poked`,
        );
      } catch (error) {
        this.note(
          `no output for ${IdleGuard.span(this.idleSeconds)}, and the agent could not be poked: ${(error as Error).message}`,
        );
      }
      return;
    }
    if (
      this.poked &&
      silent >=
        (this.answered ? this.idleSeconds + this.window : this.window) &&
      this.now() - this.pokedAt >= this.window * 1000
    ) {
      this.end();
      this.stop(
        new IdleError(
          this.answered
            ? `no output for ${IdleGuard.span(this.idleSeconds)} again after the agent answered Bay's poke, and none in the ${IdleGuard.span(this.window)} after; the process group was killed`
            : `no output for ${IdleGuard.span(this.idleSeconds)}, and none in the ${IdleGuard.span(this.window)} after Bay's poke; the process group was killed`,
        ),
      );
    }
  }
}
