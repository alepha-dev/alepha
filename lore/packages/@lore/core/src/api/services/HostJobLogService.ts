import { $inject, Alepha, z } from "alepha";
import { FileService } from "alepha/api/files";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider, sql } from "alepha/orm";

import { hostJobLogs } from "../entities/hostJobLogs.ts";
import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import type { Machine } from "../entities/machines.ts";
import { DEFAULT_AGENT } from "../schemas/agentRegistry.ts";
import { AgentTranscript } from "../schemas/AgentTranscript.ts";
import { HOST_JOB_TERMINAL } from "../schemas/hostJobValues.ts";
import type { HostLogFrame } from "../schemas/hostLogFrameSchema.ts";
import { CoreBuckets } from "./CoreBuckets.ts";
import { HostJobStateService } from "./HostJobStateService.ts";

/**
 * A job a host socket already resolved from a frame's command id
 * ({@link HostJobLogService.appendLog}): its id, and when its stream last spoke.
 */
export interface HostLogJob {
  jobId: string;
  lastEventAt?: string;
  idlePokedAt?: string;
}

/**
 * An archived log as its pages are cut from it: UTF-8 bytes, since a page is
 * a range of bytes.
 */
interface StoredHostLog {
  stdout: Uint8Array;
  stderr: Uint8Array;
}

/**
 * Log ingestion, trimming, chunked stream assembly, gzip archiving, and
 * stored-log decompression for host jobs (#Q5470).
 */
export class HostJobLogService {
  /**
   * How long a job's log is kept in the bucket.
   */
  public static readonly LOG_TTL_DAYS = 30;

  /**
   * How often a running job's `lastEventAt` is written (#Q4718).
   */
  public static readonly LAST_EVENT_EVERY_MS = 15_000;

  /**
   * What Bay writes when it pokes a silent job, or tries to (#Q6544).
   */
  protected static readonly IDLE_POKED =
    /^bay: no output for [^:]*(?:: the agent was poked|, and the agent could not be poked)/m;

  /**
   * How much of a stream's tail, past Bay's cap, Lore keeps (#Q4910).
   */
  public static readonly TAIL_KEEP_BYTES = 2 * 1024 * 1024;

  /**
   * How far a tail moves between two trims.
   */
  public static readonly TAIL_TRIM_EVERY = 256 * 1024;

  /**
   * How many jobs one socket remembers (`appendLog`'s `known`).
   */
  public static readonly KNOWN_JOBS = 32;

  /**
   * Rows per page when reading a job's `host_job_logs` (#Q5371).
   */
  public static readonly LOG_PAGE_SIZE = 1000;

  /**
   * How many of a running job's last log frames a tail read loads (#Q4514).
   */
  public static readonly TAIL_FRAMES = 64;

  /**
   * Upper bound on one log frame's UTF-8 byte length (#Q5371).
   */
  protected static readonly MAX_FRAME_OVERLAP_BYTES = 65_536 * 3;

  /**
   * Approximate byte budget per synchronous turn while archiving a large log
   * (#Q5373).
   */
  protected static readonly YIELD_BUDGET_BYTES = 256 * 1024;

  /**
   * How much of a log's start is searched for the model it ran on (#Q5901).
   */
  protected static readonly MODEL_HEAD_CHARS = 256 * 1024;

  /**
   * How long an archived log stays in memory after its last read, so that
   * the pages of one read share it (#Q5925).
   */
  public static readonly STORED_KEEP_MS = 30_000;

  /**
   * How many bytes of archived logs stay in memory at most, whatever is
   * being read.
   */
  public static readonly STORED_KEEP_BYTES = 32 * 1024 * 1024;

  protected static readonly ENCODER = new TextEncoder();
  protected static readonly DECODER = new TextDecoder();

  protected readonly log = $logger();
  protected readonly jobs = $repository(hostJobs);
  protected readonly logs = $repository(hostJobLogs);
  protected readonly files = $inject(FileService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly alepha = $inject(Alepha);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly databaseProvider = $inject(DatabaseProvider);
  protected readonly state = $inject(HostJobStateService);

  /**
   * The archived logs read lately, by file id, the last read one last. A
   * stored log is one JSON document, so a page cannot be cut without reading
   * all of it: without this, each page read the whole file again.
   */
  protected readonly recentLogs = new Map<
    string,
    { log: Promise<StoredHostLog>; bytes: number; readAt: number }
  >();

  /**
   * Keeps a `log` frame of a job this host runs, one row per offset
   * ({@link keepFrame}), so a replay after a reconnect is harmless.
   */
  public async appendLog(
    machine: Pick<Machine, "id">,
    frame: HostLogFrame,
    known?: Map<string, HostLogJob>,
  ): Promise<void> {
    let job = known?.get(frame.id);
    if (!job) {
      const row = await this.jobs.findOne({
        where: { commandId: { eq: frame.id }, machineId: { eq: machine.id } },
      });
      if (!row || HOST_JOB_TERMINAL.includes(row.status)) {
        return;
      }
      job = {
        jobId: row.id,
        lastEventAt: row.lastEventAt ?? undefined,
        idlePokedAt: row.idlePokedAt ?? undefined,
      };
      if (known) {
        if (known.size >= HostJobLogService.KNOWN_JOBS) {
          const oldest = known.keys().next().value;
          if (oldest !== undefined) known.delete(oldest);
        }
        known.set(frame.id, job);
      }
    }
    if (!(await this.keepFrame(job.jobId, frame))) {
      return;
    }
    await this.trimTail(job.jobId, frame);
    if (frame.data) {
      try {
        await this.alepha.events.emit("host:job:log", {
          jobId: job.jobId,
          stream: frame.stream,
          offset: frame.offset,
          chunk: frame.data,
        });
      } catch (error) {
        this.log.warn("host:job:log handler failed", {
          jobId: job.jobId,
          error,
        });
      }
    }
    const now = this.dateTime.nowMillis();
    // What Bay says of a job is not the job moving (#Q6544): its idle guard
    // does not count it either.
    const own = HostJobLogService.isMachineNote(frame);
    const poked =
      own && !job.idlePokedAt && HostJobLogService.IDLE_POKED.test(frame.data);
    const stale =
      !own &&
      (!job.lastEventAt ||
        now - Date.parse(job.lastEventAt) >=
          HostJobLogService.LAST_EVENT_EVERY_MS);
    if (frame.truncated || stale || poked) {
      const lastEventAt = new Date(now).toISOString();
      await this.jobs.updateMany(
        { id: { eq: job.jobId }, status: { inArray: ["queued", "running"] } },
        {
          ...(frame.truncated ? { logTruncated: true } : {}),
          ...(stale ? { lastEventAt } : {}),
          ...(poked ? { idlePokedAt: lastEventAt } : {}),
        },
      );
      if (stale) job.lastEventAt = lastEventAt;
      if (poked) job.idlePokedAt = lastEventAt;
    }
  }

  /**
   * The frame holds only lines Bay wrote itself, and not the job.
   */
  protected static isMachineNote(frame: HostLogFrame): boolean {
    if (frame.stream !== "stderr") return false;
    const lines = frame.data.split("\n").filter((line) => line.trim());
    return lines.length > 0 && lines.every((line) => line.startsWith("bay: "));
  }

  /**
   * Drops a stream's tail rows older than {@link TAIL_KEEP_BYTES} behind a
   * tail frame (#Q4910).
   */
  protected async trimTail(jobId: string, frame: HostLogFrame): Promise<void> {
    if (frame.head === undefined || frame.offset < frame.head) return;
    const end = frame.offset + this.bytes(frame.data);
    const every = HostJobLogService.TAIL_TRIM_EVERY;
    if (Math.floor(end / every) === Math.floor(frame.offset / every)) return;
    const below = end - HostJobLogService.TAIL_KEEP_BYTES;
    if (below <= frame.head) return;
    await this.logs.deleteMany({
      jobId: { eq: jobId },
      stream: { eq: frame.stream },
      offset: { gte: frame.head, lt: below },
    });
  }

  /**
   * The model a job ran on (#Q4304): the one its input named, or, for an
   * agent job that ended without naming one, the one its agent CLI reported
   * at its start.
   *
   * The second is recorded on the job as it ends ({@link archive}). A job
   * that ended before the column existed has its log read once here, and the
   * answer kept, "none" included (#Q5901): a stored log is one JSON document
   * of several MB, and parsing it on every read blocked the event loop.
   */
  public async modelOf(job: HostJob): Promise<string | undefined> {
    const input = job.input as { model?: string; agent?: string } | undefined;
    if (input?.model) return input.model;
    if (job.kind !== "agent" || !HOST_JOB_TERMINAL.includes(job.status)) {
      return undefined;
    }
    if (typeof job.model === "string") return job.model || undefined;
    let stdout: string;
    if (job.logFileId) {
      try {
        const { stdout: whole } = await this.recentLog(job);
        stdout = HostJobLogService.DECODER.decode(
          whole.subarray(0, HostJobLogService.MODEL_HEAD_CHARS),
        );
      } catch {
        // The bucket did not answer, or the log expired: nothing was read,
        // so nothing is recorded.
        return undefined;
      }
    } else {
      stdout = (await this.readLog(job.id)).stdout;
      // Nothing written, or the log being archived this very moment: its
      // rows are gone and its file is not known yet.
      if (!stdout) return undefined;
    }
    const model = this.sessionModel(job, stdout) ?? "";
    // Never over what `archive` recorded meanwhile.
    await this.jobs.updateMany(
      { id: { eq: job.id }, model: { isNull: true } },
      { model },
    );
    return model || undefined;
  }

  /**
   * The model an agent job's stdout names, read from its start only: the CLI
   * names it before its first turn.
   */
  protected sessionModel(job: HostJob, stdout: string): string | undefined {
    const agent = (job.input as { agent?: string } | undefined)?.agent;
    return AgentTranscript.sessionModel(
      stdout.slice(0, HostJobLogService.MODEL_HEAD_CHARS),
      agent,
    )?.slice(0, 200);
  }

  /**
   * Maximum raw UTF-8 bytes returned by one HTTP `getJobLog` response
   * (#Q5494): keeps JSON-encoded payloads comfortably under the 5 MB
   * `response.too-large` runtime rule even for heavily escaped transcripts.
   */
  public static readonly READ_LOG_MAX_BYTES = 1024 * 1024;

  /**
   * A job's log, or the part of one stream past `after` bytes, for its page.
   */
  public async readLog(
    jobId: string,
    after: { stdout?: number; stderr?: number } = {},
    options: { maxBytes?: number } = {},
  ): Promise<{
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
    more: boolean;
  }> {
    const job = await this.state.getRow(jobId);
    const afterStdout = after.stdout ?? 0;
    const afterStderr = after.stderr ?? 0;
    const maxBytes = options.maxBytes;

    if (job.logFileId) {
      const whole = await this.stored(job);
      const out = this.sliceUtf8(whole.stdout, afterStdout, maxBytes);
      if (out.more) {
        return {
          stdout: out.text,
          stderr: "",
          next: { stdout: out.next, stderr: afterStderr },
          more: true,
        };
      }
      const remaining =
        maxBytes === undefined ? undefined : maxBytes - out.bytes;
      if (remaining !== undefined && remaining <= 0) {
        return {
          stdout: out.text,
          stderr: "",
          next: { stdout: out.next, stderr: afterStderr },
          more: whole.stderr.byteLength > afterStderr,
        };
      }
      const err = this.sliceUtf8(whole.stderr, afterStderr, remaining);
      return {
        stdout: out.text,
        stderr: err.text,
        next: { stdout: out.next, stderr: err.next },
        more: err.more,
      };
    }

    const gaps = this.saysGaps(job);
    const out = await this.readStream(jobId, "stdout", afterStdout, {
      gaps,
      maxBytes,
    });
    if (out.more) {
      return {
        stdout: out.text,
        stderr: "",
        next: { stdout: out.next, stderr: afterStderr },
        more: true,
      };
    }
    const remaining = maxBytes === undefined ? undefined : maxBytes - out.bytes;
    if (remaining !== undefined && remaining <= 0) {
      return {
        stdout: out.text,
        stderr: "",
        next: { stdout: out.next, stderr: afterStderr },
        more: await this.hasStreamBytesAfter(jobId, "stderr", afterStderr),
      };
    }
    const err = await this.readStream(jobId, "stderr", afterStderr, {
      gaps,
      maxBytes: remaining,
    });
    return {
      stdout: out.text,
      stderr: err.text,
      next: { stdout: out.next, stderr: err.next },
      more: err.more,
    };
  }

  /**
   * The last `bytes` of a job's stdout (#Q4514), and where they start.
   */
  public async readTail(
    jobId: string,
    bytes: number,
  ): Promise<{
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
    start: number;
  }> {
    const job = await this.state.getRow(jobId);
    if (job.logFileId) {
      const whole = await this.stored(job);
      const size = whole.stdout.byteLength;
      const start = Math.max(0, size - bytes);
      return {
        stdout: HostJobLogService.DECODER.decode(whole.stdout.subarray(start)),
        stderr: "",
        next: { stdout: size, stderr: whole.stderr.byteLength },
        start,
      };
    }
    const rows = await this.logs.findMany({
      where: { jobId: { eq: jobId }, stream: { eq: "stdout" } },
      orderBy: [{ column: "offset", direction: "desc" }],
      limit: HostJobLogService.TAIL_FRAMES,
    });
    const size = rows.reduce(
      (end, row) => Math.max(end, row.offset + this.bytes(row.data)),
      0,
    );
    const start = Math.max(0, size - bytes);
    const out = this.assemble(
      rows.filter((row) => row.offset + this.bytes(row.data) > start),
      "stdout",
      start,
    );
    return {
      stdout: out.text,
      stderr: "",
      next: { stdout: out.next, stderr: 0 },
      start,
    };
  }

  /**
   * One frame's row, keyed by its offset (unique per job and stream), in ONE
   * statement (#Q4757).
   */
  public async keepFrame(jobId: string, frame: HostLogFrame): Promise<boolean> {
    if (this.bytes(frame.data) === 0) return false;
    const pg = this.databaseProvider.dialect === "postgresql";
    const typed = (value: unknown, type: string) =>
      pg ? sql`CAST(${value} AS ${sql.raw(type)})` : sql`${value}`;
    const id = this.crypto.randomUUID();
    const now = pg ? this.dateTime.nowISOString() : this.dateTime.nowMillis();
    const rows = await this.logs.query(
      sql`INSERT INTO host_job_logs (id, created_at, job_id, stream, "offset", data)
          SELECT ${typed(id, "uuid")}, ${typed(now, pg ? "timestamptz" : "integer")},
                 ${typed(jobId, "uuid")}, ${frame.stream},
                 ${typed(frame.offset, "integer")}, ${typed(frame.data, "text")}
          WHERE EXISTS (
            SELECT 1 FROM host_jobs
            WHERE host_jobs.id = ${typed(jobId, "uuid")}
              AND host_jobs.status IN ('queued', 'running')
          )
          ON CONFLICT (job_id, stream, "offset") DO UPDATE SET data = excluded.data
          WHERE length(excluded.data) > length(host_job_logs.data)
          RETURNING id`,
      z.object({ id: z.string() }),
    );
    return rows.length > 0;
  }

  /**
   * Reads one stream of a job's unarchived `host_job_logs` past `from` bytes
   * in bounded pages ordered by `offset` (#Q5371).
   */
  protected async readStream(
    jobId: string,
    stream: "stdout" | "stderr",
    from: number,
    options: { gaps?: boolean; yield?: boolean; maxBytes?: number } = {},
  ): Promise<{ text: string; next: number; bytes: number; more: boolean }> {
    const state = this.createStreamState(from);
    const minOffset = Math.max(
      0,
      from - HostJobLogService.MAX_FRAME_OVERLAP_BYTES,
    );
    let cursor: number | undefined;
    let sinceYield = 0;
    while (true) {
      const page = await this.logs.findMany({
        where: {
          jobId: { eq: jobId },
          stream: { eq: stream },
          offset: cursor === undefined ? { gte: minOffset } : { gt: cursor },
        },
        orderBy: [{ column: "offset", direction: "asc" }],
        limit: HostJobLogService.LOG_PAGE_SIZE,
      });
      for (const row of page) {
        if (options.maxBytes !== undefined) {
          const encoded = HostJobLogService.ENCODER.encode(row.data);
          const end = row.offset + encoded.byteLength;
          if (end <= state.next) {
            sinceYield += encoded.byteLength;
            continue;
          }
          const skip = Math.max(state.next - row.offset, 0);
          const newBytes = encoded.byteLength - skip;
          if (state.bytes > 0 && state.bytes + newBytes > options.maxBytes) {
            return {
              text: state.chunks.join(""),
              next: state.next,
              bytes: state.bytes,
              more: true,
            };
          }
          if (state.bytes === 0 && newBytes > options.maxBytes) {
            if (options.gaps && row.offset > state.next && state.next > 0) {
              const gap = `${state.endsWithNewline ? "" : "\n"}${HostJobLogService.gapLine(row.offset - state.next)}\n`;
              state.chunks.push(gap);
              state.bytes += this.bytes(gap);
              state.endsWithNewline = true;
            }
            const budget = Math.max(1, options.maxBytes - state.bytes);
            const cut = this.cutUtf8Boundary(
              encoded,
              skip,
              skip + budget,
              encoded.byteLength,
            );
            const piece = HostJobLogService.DECODER.decode(
              encoded.subarray(skip, cut),
            );
            state.chunks.push(piece);
            state.bytes += cut - skip;
            state.next = row.offset + cut;
            return {
              text: state.chunks.join(""),
              next: state.next,
              bytes: state.bytes,
              more: true,
            };
          }
        }
        sinceYield += this.appendLogRow(state, row, options);
        if (
          options.yield &&
          sinceYield >= HostJobLogService.YIELD_BUDGET_BYTES
        ) {
          sinceYield = 0;
          await this.yieldLoop();
        }
      }
      if (page.length < HostJobLogService.LOG_PAGE_SIZE) {
        break;
      }
      cursor = page[page.length - 1]!.offset;
    }
    return {
      text: state.chunks.join(""),
      next: state.next,
      bytes: state.bytes,
      more: false,
    };
  }

  /**
   * Whether `host_job_logs` holds any unread bytes for `stream` past `from`.
   */
  protected async hasStreamBytesAfter(
    jobId: string,
    stream: "stdout" | "stderr",
    from: number,
  ): Promise<boolean> {
    const minOffset = Math.max(
      0,
      from - HostJobLogService.MAX_FRAME_OVERLAP_BYTES,
    );
    const rows = await this.logs.findMany({
      where: {
        jobId: { eq: jobId },
        stream: { eq: stream },
        offset: { gte: minOffset },
      },
      orderBy: [{ column: "offset", direction: "desc" }],
      limit: 1,
    });
    const last = rows[0];
    return last !== undefined && last.offset + this.bytes(last.data) > from;
  }

  /**
   * One stream of the log rows, past `from` bytes, in offset order.
   */
  protected assemble(
    rows: Array<{ stream: string; offset: number; data: string }>,
    stream: "stdout" | "stderr",
    from: number,
    options: { gaps?: boolean } = {},
  ): { text: string; next: number; bytes: number } {
    const filtered = rows.filter((row) => row.stream === stream);
    if (!this.isOffsetOrdered(filtered)) {
      filtered.sort((a, b) => a.offset - b.offset);
    }
    const state = this.createStreamState(from);
    for (const row of filtered) {
      this.appendLogRow(state, row, options);
    }
    return {
      text: state.chunks.join(""),
      next: state.next,
      bytes: state.bytes,
    };
  }

  protected isOffsetOrdered(rows: Array<{ offset: number }>): boolean {
    for (let i = 1; i < rows.length; i += 1) {
      if (rows[i]!.offset < rows[i - 1]!.offset) return false;
    }
    return true;
  }

  protected createStreamState(from: number): {
    chunks: string[];
    next: number;
    bytes: number;
    endsWithNewline: boolean;
  } {
    return { chunks: [], next: from, bytes: 0, endsWithNewline: true };
  }

  protected appendLogRow(
    state: {
      chunks: string[];
      next: number;
      bytes: number;
      endsWithNewline: boolean;
    },
    row: { offset: number; data: string },
    options: { gaps?: boolean } = {},
  ): number {
    const encoded = HostJobLogService.ENCODER.encode(row.data);
    const end = row.offset + encoded.byteLength;
    if (end <= state.next) return encoded.byteLength;
    if (options.gaps && row.offset > state.next && state.next > 0) {
      const gap = `${state.endsWithNewline ? "" : "\n"}${HostJobLogService.gapLine(row.offset - state.next)}\n`;
      state.chunks.push(gap);
      state.bytes += this.bytes(gap);
      state.endsWithNewline = true;
    }
    const skip = Math.max(state.next - row.offset, 0);
    if (skip === 0) {
      state.chunks.push(row.data);
      state.bytes += encoded.byteLength;
      if (row.data.length > 0) {
        state.endsWithNewline = row.data.endsWith("\n");
      }
    } else {
      const piece = HostJobLogService.DECODER.decode(encoded.subarray(skip));
      state.chunks.push(piece);
      state.bytes += this.bytes(piece);
      if (piece.length > 0) {
        state.endsWithNewline = piece.endsWith("\n");
      }
    }
    state.next = end;
    return encoded.byteLength;
  }

  /**
   * Whether a job's log reads says where its middle was left out.
   */
  protected saysGaps(job: HostJob): boolean {
    return !!job.logTruncated && this.state.lane(job) !== "chat";
  }

  /**
   * The line a log reads where Bay's cap left out the middle of a run.
   */
  public static gapLine(bytes: number): string {
    const mb = (bytes / (1024 * 1024)).toFixed(1);
    return `[lore] ${mb} MB left out: past its cap, the log keeps a run's start and its latest part`;
  }

  /**
   * One stream of a job's log, whole.
   */
  public async text(
    jobId: string,
    stream: "stdout" | "stderr",
  ): Promise<string> {
    const log = await this.readLog(jobId);
    return log[stream];
  }

  /**
   * Writes the whole log to the bucket, gzipped (#Q4559), and drops its
   * rows. `logBytes` stays the size of the text, not of the stored file.
   */
  public async archive(job: HostJob): Promise<void> {
    const jobId = job.id;
    const gaps = this.saysGaps(job);
    const out = await this.readStream(jobId, "stdout", 0, {
      gaps,
      yield: true,
    });
    const err = await this.readStream(jobId, "stderr", 0, {
      gaps,
      yield: true,
    });
    await this.reportTranscript(job, out.text);
    if (job.kind === "agent" && !(job.input as { model?: string }).model) {
      await this.jobs.updateMany(
        { id: { eq: jobId } },
        { model: this.sessionModel(job, out.text) ?? "" },
      );
    }
    try {
      const bytes = await this.gzipArchive({
        stdout: out.text,
        stderr: err.text,
      });
      const stored = await this.files.uploadFile(
        new File([bytes], `job-${jobId}.json.gz`, { type: "application/gzip" }),
        {
          bucket: CoreBuckets.JOB_LOG_BUCKET,
          expirationDate: new Date(
            this.dateTime.nowMillis() +
              HostJobLogService.LOG_TTL_DAYS * 86_400_000,
          ).toISOString(),
        },
      );
      await this.jobs.updateById(jobId, {
        logFileId: stored.id,
        logBytes: out.bytes + err.bytes,
      });
      await this.logs.deleteMany({ jobId: { eq: jobId } });
    } catch (error) {
      this.log.warn("A job's log could not be stored in the bucket", {
        jobId,
        error,
      });
    }
  }

  /**
   * The lines of an ended agent job's log its transcript does not read
   * (#Q4296), logged at error level so the sigil files them in Errors.
   */
  protected async reportTranscript(
    job: HostJob,
    stdout: string,
  ): Promise<void> {
    if (job.kind !== "agent") return;
    const agent = (job.input as { agent?: string } | undefined)?.agent;
    const unknown = await AgentTranscript.unknownIn(stdout, agent, {
      yieldEveryBytes: HostJobLogService.YIELD_BUDGET_BYTES,
      yield: () => this.yieldLoop(),
    });
    for (const miss of unknown) {
      this.log.error(`Agent transcript row not supported: ${miss.kind}`, {
        jobId: job.id,
        agent: agent ?? DEFAULT_AGENT,
        kind: miss.kind,
        count: miss.count,
        sample: miss.sample,
      });
    }
  }

  protected async stored(job: HostJob): Promise<StoredHostLog> {
    try {
      return await this.recentLog(job);
    } catch {
      return { stdout: new Uint8Array(), stderr: new Uint8Array() };
    }
  }

  /**
   * A job's archived log, read from the bucket once for the reads that follow
   * each other, two at once included. One that could not be read is not kept.
   */
  protected recentLog(job: HostJob): Promise<StoredHostLog> {
    const fileId = job.logFileId as string;
    const known = this.recentLogs.get(fileId);
    if (known) {
      this.recentLogs.delete(fileId);
      this.recentLogs.set(fileId, known);
      known.readAt = this.dateTime.nowMillis();
      return known.log;
    }
    const entry = {
      bytes: 0,
      readAt: this.dateTime.nowMillis(),
      log: this.readStored(job).then((whole) => ({
        stdout: HostJobLogService.ENCODER.encode(whole.stdout),
        stderr: HostJobLogService.ENCODER.encode(whole.stderr),
      })),
    };
    this.recentLogs.set(fileId, entry);
    entry.log.then(
      (log) => {
        entry.bytes = log.stdout.byteLength + log.stderr.byteLength;
        this.forgetLogs();
        this.forgetLater(fileId, HostJobLogService.STORED_KEEP_MS);
      },
      () => this.recentLogs.delete(fileId),
    );
    return entry.log;
  }

  /**
   * Drops the archived logs read longest ago until the others fit
   * {@link STORED_KEEP_BYTES}. The last one read stays, however large.
   */
  protected forgetLogs(): void {
    let bytes = 0;
    for (const entry of this.recentLogs.values()) bytes += entry.bytes;
    for (const [fileId, entry] of this.recentLogs) {
      if (bytes <= HostJobLogService.STORED_KEEP_BYTES) return;
      if (this.recentLogs.size === 1) return;
      this.recentLogs.delete(fileId);
      bytes -= entry.bytes;
    }
  }

  /**
   * Drops an archived log once nothing read it for {@link STORED_KEEP_MS}.
   */
  protected forgetLater(fileId: string, waitMs: number): void {
    this.dateTime.createTimeout(
      () => {
        const entry = this.recentLogs.get(fileId);
        if (!entry) return;
        const left =
          entry.readAt +
          HostJobLogService.STORED_KEEP_MS -
          this.dateTime.nowMillis();
        if (left > 0) this.forgetLater(fileId, left);
        else this.recentLogs.delete(fileId);
      },
      waitMs,
      undefined,
      { unref: true },
    );
  }

  /**
   * A job's log from the bucket, whole; throws when it cannot be read.
   */
  protected async readStored(
    job: HostJob,
  ): Promise<{ stdout: string; stderr: string }> {
    const file = await this.files.streamFile(job.logFileId as string, {
      bucket: CoreBuckets.JOB_LOG_BUCKET,
    });
    const parsed = JSON.parse(await this.unzip(await file.arrayBuffer())) as {
      stdout?: string;
      stderr?: string;
    };
    return { stdout: parsed.stdout ?? "", stderr: parsed.stderr ?? "" };
  }

  /**
   * Serializes `{ stdout, stderr }` in chunks so escaping a multi-MB log does
   * not block the event loop (#Q5373), then gzips the chunks directly.
   */
  protected async gzipArchive(whole: {
    stdout: string;
    stderr: string;
  }): Promise<ArrayBuffer> {
    const parts: string[] = ['{"stdout":"'];
    await this.appendJsonString(parts, whole.stdout);
    parts.push('","stderr":"');
    await this.appendJsonString(parts, whole.stderr);
    parts.push('"}');
    return await this.gzip(parts);
  }

  protected async appendJsonString(
    parts: string[],
    text: string,
  ): Promise<void> {
    const chunkSize = HostJobLogService.YIELD_BUDGET_BYTES;
    let pos = 0;
    while (pos < text.length) {
      let end = Math.min(pos + chunkSize, text.length);
      while (end < text.length) {
        const last = text.charCodeAt(end - 1);
        if (last >= 0xd800 && last <= 0xdbff) {
          end += 1;
        } else {
          break;
        }
      }
      parts.push(JSON.stringify(text.slice(pos, end)).slice(1, -1));
      pos = end;
      if (pos < text.length) {
        await this.yieldLoop();
      }
    }
  }

  protected yieldLoop(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  /**
   * Gzips a log for the bucket, through the web `CompressionStream` so it
   * runs the same on Node and on Workers.
   */
  protected async gzip(text: string | string[]): Promise<ArrayBuffer> {
    const stream = new Blob(Array.isArray(text) ? text : [text])
      .stream()
      .pipeThrough(new CompressionStream("gzip"));
    return await new Response(stream).arrayBuffer();
  }

  /**
   * The text of a stored log: gunzipped when it starts with gzip's magic
   * bytes, and read as it is when it does not.
   */
  protected async unzip(bytes: ArrayBuffer): Promise<string> {
    const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
    if (head[0] !== 0x1f || head[1] !== 0x8b) {
      return HostJobLogService.DECODER.decode(bytes);
    }
    const stream = new Blob([bytes as BlobPart])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  }

  /**
   * Slices a text's UTF-8 bytes from byte offset `after`, capped at
   * `maxBytes` along a clean UTF-8 (and preferably newline) boundary
   * (#Q5494).
   */
  protected sliceUtf8(
    encoded: Uint8Array,
    after: number,
    maxBytes?: number,
  ): { text: string; next: number; bytes: number; more: boolean } {
    const total = encoded.byteLength;
    const start = Math.min(Math.max(0, after), total);
    if (start >= total) {
      return { text: "", next: total, bytes: 0, more: false };
    }
    if (maxBytes === undefined || total - start <= maxBytes) {
      const sub = encoded.subarray(start);
      return {
        text: HostJobLogService.DECODER.decode(sub),
        next: total,
        bytes: sub.byteLength,
        more: false,
      };
    }
    const end = this.cutUtf8Boundary(encoded, start, start + maxBytes, total);
    const sub = encoded.subarray(start, end);
    return {
      text: HostJobLogService.DECODER.decode(sub),
      next: end,
      bytes: sub.byteLength,
      more: end < total,
    };
  }

  /**
   * Picks a cut offset in `(start, total]` at or before `target` that never
   * splits a multi-byte UTF-8 sequence, preferring a newline boundary when
   * one exists within `[start, end)`. Always advances at least one full code
   * point past `start` so callers cannot stall.
   */
  protected cutUtf8Boundary(
    encoded: Uint8Array,
    start: number,
    target: number,
    total: number,
  ): number {
    let end = Math.min(target, total);
    while (end > start && (encoded[end]! & 0xc0) === 0x80) {
      end -= 1;
    }
    if (end === start && start < total) {
      end = start + 1;
      while (end < total && (encoded[end]! & 0xc0) === 0x80) {
        end += 1;
      }
      return end;
    }
    for (let i = end - 1; i >= start; i -= 1) {
      if (encoded[i] === 0x0a) {
        return i + 1;
      }
    }
    return end;
  }

  protected bytes(text: string): number {
    return HostJobLogService.ENCODER.encode(text).byteLength;
  }
}
