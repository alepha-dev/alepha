import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

import {
  JOB_PROGRESS_TYPE,
  type JobProgressLine,
  jobProgressLineSchema,
} from "@lore/core/machine";

export interface ProgressFeedOptions {
  /** Takes one whole line, its newline included, between the agent's own. */
  write: (line: string) => void;
  /** A command of the job said something: the job is not idle. */
  onProgress?: () => void;
  now?: () => number;
}

/**
 * Follows the progress file of a job: the commands its agent starts append
 * lines there (`alepha verify`, Vitest), and the ones that say something new
 * reach the job's log as they come, a detached command's included, which
 * prints nothing the agent CLI would show.
 *
 * Whatever runs in the job writes that file, and a Bay running as root reads
 * it: only a plain file with one name is opened, never a link, and only a line
 * the schema accepts goes on, rebuilt from its known fields. What a run may
 * add to the log is bounded, since the log itself is.
 */
export class ProgressFeed {
  public static readonly ENV = "ALEPHA_PROGRESS_FILE";
  public static readonly FILE = "alepha-progress.ndjson";
  public static readonly TICK_MILLIS = 1_000;
  /** Counts and output tails, each replacing the last, wait this long. */
  public static readonly COALESCE_MILLIS = 3_000;
  public static readonly READ_BYTES = 256 * 1024;
  public static readonly LINE_BYTES = 16 * 1024;
  public static readonly TOTAL_BYTES = 1024 * 1024;

  public static path(tempDir: string): string {
    return join(tempDir, ProgressFeed.FILE);
  }

  protected readonly path: string;
  protected readonly options: ProgressFeedOptions;
  protected readonly now: () => number;

  protected offset = 0;
  protected inode?: number;
  protected decoder = new StringDecoder("utf8");
  protected partial = "";
  /** The rest of a line longer than allowed is being skipped. */
  protected skipping = false;
  protected total = 0;
  protected readonly waiting = new Map<string, JobProgressLine>();
  protected flushedAt = Number.NEGATIVE_INFINITY;
  protected timer?: ReturnType<typeof setInterval>;

  constructor(path: string, options: ProgressFeedOptions) {
    this.path = path;
    this.options = options;
    this.now = options.now ?? (() => performance.now());
  }

  public start(tickMillis = ProgressFeed.TICK_MILLIS): void {
    this.timer = setInterval(() => this.tick(), tickMillis);
  }

  /** Read what is left and write everything held. */
  public end(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.read();
    this.flush();
  }

  public tick(): void {
    this.read();
    if (this.now() - this.flushedAt >= ProgressFeed.COALESCE_MILLIS) {
      this.flush();
    }
  }

  protected read(): void {
    const fd = this.open();
    if (fd === undefined) return;
    try {
      const stats = fstatSync(fd);
      if (!ProgressFeed.isPlain(stats)) return;
      if (this.inode !== stats.ino || stats.size < this.offset) {
        // Another file took the name, or this one was emptied.
        this.inode = stats.ino;
        this.offset = 0;
        this.decoder = new StringDecoder("utf8");
        this.partial = "";
        this.skipping = false;
      }
      const buffer = Buffer.alloc(
        Math.min(stats.size - this.offset, ProgressFeed.READ_BYTES),
      );
      if (buffer.length === 0) return;
      const read = readSync(fd, buffer, 0, buffer.length, this.offset);
      this.offset += read;
      this.take(this.decoder.write(buffer.subarray(0, read)));
    } catch {
      // The file went between the open and the read.
    } finally {
      closeSync(fd);
    }
  }

  protected open(): number | undefined {
    try {
      // A pipe opened without O_NONBLOCK would hold Bay until its writer
      // comes.
      return openSync(
        this.path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch {
      return undefined;
    }
  }

  /**
   * A second name for the file is a hard link to one the job may not read
   * itself.
   */
  protected static isPlain(stats: Stats): boolean {
    return stats.isFile() && stats.nlink === 1;
  }

  protected take(text: string): void {
    const lines = (this.partial + text).split("\n");
    this.partial = lines.pop() ?? "";
    for (const line of lines) {
      if (this.skipping) {
        this.skipping = false;
        continue;
      }
      this.line(line);
    }
    if (this.partial.length > ProgressFeed.LINE_BYTES) {
      this.partial = "";
      this.skipping = true;
    }
  }

  protected line(text: string): void {
    const line = ProgressFeed.parse(text);
    if (!line) return;
    this.options.onProgress?.();
    if (
      line.kind === "output" ||
      (line.kind === "tests" && line.state === "running")
    ) {
      const key =
        line.kind === "output" ? `${line.run}:${line.step}` : line.run;
      this.waiting.set(key, line);
      return;
    }
    // A run's last counts replace the ones held.
    if (line.kind === "tests") this.waiting.delete(line.run);
    // A step that starts or ends comes after what it printed until then.
    if (line.kind === "steps") this.flush();
    this.write(line);
  }

  protected static parse(text: string): JobProgressLine | undefined {
    if (!text || text.length > ProgressFeed.LINE_BYTES) return undefined;
    try {
      return jobProgressLineSchema.safeParse(JSON.parse(text)).data;
    } catch {
      return undefined;
    }
  }

  protected flush(): void {
    if (this.waiting.size === 0) return;
    this.flushedAt = this.now();
    const lines = [...this.waiting.values()];
    this.waiting.clear();
    for (const line of lines) this.write(line);
  }

  protected write(line: JobProgressLine): void {
    const text = `${JSON.stringify({
      type: JOB_PROGRESS_TYPE,
      at: new Date(
        Math.round(performance.timeOrigin + performance.now()),
      ).toISOString(),
      ...line,
    })}\n`;
    this.total += Buffer.byteLength(text);
    if (this.total <= ProgressFeed.TOTAL_BYTES) this.options.write(text);
  }
}
