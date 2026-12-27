import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import type { MachineLogFrame } from "@lore/core/machine";

import { StreamRedactor } from "./redact.ts";

export type JobStream = "stdout" | "stderr";

/**
 * A job's output on its way to Lore: spooled to disk first, then sent as
 * `log` frames.
 *
 * The disk lets a job outlive its link: the process writes into the spool
 * whatever the link does, and the streamer sends from where it last did.
 * After a reconnect it goes back a few frames, since a frame written into a
 * dying socket may never have been read, and Lore keeps only the bytes past
 * what it holds (each frame says its offset). `sent.json` records how far
 * each stream went, so a Bay restarted after the job ended replays the rest
 * before it acks again.
 *
 * Bounded: the spool stops at {@link JobLog.CAP}, both streams together, and
 * the first frame past it says so. What comes after is kept in memory, each
 * stream's latest {@link JobLog.TAIL} bytes, and sent at its true offsets
 * with `head` naming where the spooled part ends, so Lore holds a run's
 * start and its latest part. A stretch trimmed before it was sent is
 * skipped. The tail is memory only.
 */
export class JobLog {
  public static readonly STREAMS: JobStream[] = ["stdout", "stderr"];
  public static readonly CAP = 8 * 1024 * 1024;
  public static readonly TAIL = 1024 * 1024;
  public static readonly FRAME_BYTES = 16 * 1024;
  public static readonly FLUSH_MILLIS = 500;
  public static readonly REWIND_FRAMES = 8;
  public static readonly FRAMES_PER_FLUSH = 64;

  protected readonly written: Record<JobStream, number> = {
    stdout: 0,
    stderr: 0,
  };
  protected readonly head: Record<JobStream, number> = { stdout: 0, stderr: 0 };
  protected readonly tails: Partial<
    Record<JobStream, { start: number; buf: Buffer }>
  > = {};
  protected sent: Record<JobStream, number> = { stdout: 0, stderr: 0 };
  protected recent: Partial<Record<JobStream, number[]>> = {};
  protected sentGeneration = -1;
  protected tailStart = 0;
  protected truncated = false;
  protected noted = false;
  protected redactors?: Record<JobStream, StreamRedactor>;

  public static dir(root: string, id: string): string {
    return join(root, "jobs", id);
  }

  public readonly id: string;

  public readonly dir: string;
  protected readonly nowISOString: () => string;

  constructor(
    id: string,
    dir: string,
    nowISOString: () => string = () =>
      new Date(
        Math.round(performance.timeOrigin + performance.now()),
      ).toISOString(),
  ) {
    this.id = id;
    this.dir = dir;
    this.nowISOString = nowISOString;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const stream of JobLog.STREAMS) {
      if (existsSync(this.path(stream))) {
        const size = statSync(this.path(stream)).size;
        this.written[stream] = size;
        this.head[stream] = size;
      }
    }
    try {
      const sent = JSON.parse(readFileSync(join(dir, "sent.json"), "utf8"));
      for (const stream of JobLog.STREAMS) {
        if (typeof sent[stream] === "number") this.sent[stream] = sent[stream];
      }
    } catch {
      // nothing sent yet
    }
  }

  public path(stream: JobStream): string {
    return join(this.dir, `${stream}.log`);
  }

  /** Redact `secret` (one or many) from everything written from now on. */
  public redact(secret?: string | string[]): void {
    const list = Array.isArray(secret)
      ? secret.filter((s) => s.length > 0)
      : secret
        ? [secret]
        : [];
    if (list.length === 0) return;
    this.redactors = {
      stdout: new StreamRedactor(list),
      stderr: new StreamRedactor(list),
    };
  }

  public endRedaction(): void {
    if (!this.redactors) return;
    for (const stream of JobLog.STREAMS) {
      this.spool(stream, Buffer.from(this.redactors[stream].flush()));
    }
  }

  public write(stream: JobStream, text: string): void {
    const redacted = this.redactors ? this.redactors[stream].write(text) : text;
    this.spool(stream, Buffer.from(redacted));
  }

  /** A line of Bay's own, on stderr. */
  public note(line: string): void {
    this.write("stderr", `bay: ${line}\n`);
  }

  public step(what: string): void {
    this.note(`${this.nowISOString().slice(11, 23)} ${what}`);
  }

  /**
   * What stderr holds so far is no part of a later failure's reason: it is a
   * `setup`'s output, not the agent's (#Q6442).
   */
  public startTail(): void {
    this.tailStart = this.head.stderr;
  }

  /**
   * The last `n` characters of stderr's spool, for a failure's reason, from
   * {@link startTail} on.
   */
  public stderrTail(n: number): string {
    try {
      const spooled = readFileSync(this.path("stderr"));
      return spooled.subarray(this.tailStart).toString("utf8").slice(-n);
    } catch {
      return "";
    }
  }

  protected spool(stream: JobStream, bytes: Buffer): void {
    if (bytes.length === 0) return;
    const total = this.head.stdout + this.head.stderr;
    let head: Buffer = bytes;
    let past: Buffer = Buffer.alloc(0);
    const room = JobLog.CAP - total;
    if (bytes.length > room) {
      const cut = JobLog.completeRunes(
        bytes.subarray(0, Math.max(room, 0)),
      ).length;
      head = bytes.subarray(0, cut);
      past = bytes.subarray(cut);
      this.truncated = true;
    }
    if (head.length > 0 && !this.tails[stream]) {
      appendFileSync(this.path(stream), head, { mode: 0o600 });
      this.written[stream] += head.length;
      this.head[stream] += head.length;
    } else if (head.length > 0) {
      past = Buffer.concat([head, past]);
    }
    if (past.length === 0) return;
    let tail = this.tails[stream];
    if (!tail) {
      tail = { start: this.written[stream], buf: Buffer.alloc(0) };
      this.tails[stream] = tail;
    }
    tail.buf = Buffer.concat([tail.buf, past]);
    this.written[stream] += past.length;
    if (tail.buf.length > 2 * JobLog.TAIL) {
      let cut = tail.buf.length - JobLog.TAIL;
      const newline = tail.buf.indexOf(10, cut);
      if (newline >= 0 && newline - cut < JobLog.TAIL - 1) cut = newline + 1;
      else
        while (cut < tail.buf.length && (tail.buf[cut]! & 0xc0) === 0x80) cut++;
      tail.buf = Buffer.from(tail.buf.subarray(cut));
      tail.start += cut;
    }
  }

  /**
   * Send what is pending, up to {@link JobLog.FRAMES_PER_FLUSH} frames, and
   * say whether anything is still pending. `generation` is the link's
   * current one: a new one rewinds. `final` sends a trailing partial
   * character too, since nothing will complete it.
   */
  public flush(
    send: (frame: MachineLogFrame) => boolean,
    generation: number,
    final = false,
  ): boolean {
    if (generation !== this.sentGeneration) {
      for (const stream of JobLog.STREAMS) {
        const recent = this.recent[stream];
        if (recent && recent.length > 0) this.sent[stream] = recent[0]!;
      }
      this.recent = {};
      this.sentGeneration = generation;
    }
    let frames = 0;
    for (const stream of JobLog.STREAMS) {
      while (
        this.sent[stream] < this.written[stream] &&
        frames < JobLog.FRAMES_PER_FLUSH
      ) {
        const tail = this.tails[stream];
        if (
          tail &&
          this.sent[stream] >= this.head[stream] &&
          this.sent[stream] < tail.start
        ) {
          this.sent[stream] = tail.start;
        }
        let chunk = this.read(stream, this.sent[stream], JobLog.FRAME_BYTES);
        if (chunk.length === 0) break;
        const headEnd =
          tail !== undefined &&
          this.sent[stream] + chunk.length === this.head[stream];
        if (
          !headEnd &&
          (!final || chunk.length < this.written[stream] - this.sent[stream])
        ) {
          chunk = JobLog.completeRunes(chunk);
          if (chunk.length === 0) break;
        }
        const frame: MachineLogFrame = {
          type: "log",
          id: this.id,
          stream,
          offset: this.sent[stream],
          data: chunk.toString("utf8"),
        };
        if (this.truncated && !this.noted) frame.truncated = true;
        if (tail && this.sent[stream] >= this.head[stream]) {
          frame.head = this.head[stream];
        }
        if (!send(frame)) {
          this.persist();
          return true;
        }
        if (frame.truncated) this.noted = true;
        const recent = (this.recent[stream] ??= []);
        recent.push(this.sent[stream]);
        if (recent.length > JobLog.REWIND_FRAMES) recent.shift();
        this.sent[stream] += chunk.length;
        frames++;
      }
    }
    this.persist();
    return JobLog.STREAMS.some((s) => this.sent[s] < this.written[s]);
  }

  public remove(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }

  protected read(stream: JobStream, at: number, n: number): Buffer {
    const head = this.head[stream];
    if (at >= head) {
      const tail = this.tails[stream];
      if (!tail || at < tail.start || at >= tail.start + tail.buf.length) {
        return Buffer.alloc(0);
      }
      const from = at - tail.start;
      return Buffer.from(
        tail.buf.subarray(from, Math.min(from + n, tail.buf.length)),
      );
    }
    const length = Math.min(n, head - at);
    const out = Buffer.alloc(length);
    const fd = openSync(this.path(stream), "r");
    try {
      const read = readSync(fd, out, 0, length, at);
      return out.subarray(0, read);
    } finally {
      closeSync(fd);
    }
  }

  protected persist(): void {
    try {
      writeFileSync(join(this.dir, "sent.json"), JSON.stringify(this.sent), {
        mode: 0o600,
      });
    } catch {
      // the spool was removed under it
    }
  }

  /** `bytes` without a trailing partial UTF-8 character. */
  public static completeRunes(bytes: Buffer): Buffer {
    let i = bytes.length - 1;
    let continuation = 0;
    while (i >= 0 && (bytes[i]! & 0xc0) === 0x80 && continuation < 3) {
      i--;
      continuation++;
    }
    if (i < 0) return bytes.subarray(0, 0);
    const lead = bytes[i]!;
    const need = lead >= 0xf0 ? 3 : lead >= 0xe0 ? 2 : lead >= 0xc0 ? 1 : 0;
    return need > continuation ? bytes.subarray(0, i) : bytes;
  }
}
