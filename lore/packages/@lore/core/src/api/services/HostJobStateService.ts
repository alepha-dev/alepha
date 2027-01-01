import { $inject, Alepha, z } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DatabaseProvider,
  type PgQueryWhere,
  sql,
} from "alepha/orm";
import { NotFoundError } from "alepha/server";

import { chunkList } from "../chunkList.ts";
import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import { machineCommands } from "../entities/machineCommands.ts";
import { machineInventories } from "../entities/machineInventories.ts";
import { type Machine, machines } from "../entities/machines.ts";
import type { AgentJobStepsValue } from "../schemas/agentJobStepsSchema.ts";
import { HOST_COMMAND_STEP_WITHDRAWN } from "../schemas/hostCommandValues.ts";
import type { HostJobTool } from "../schemas/hostInventoryJobsSchema.ts";
import {
  type HostJobInputRow,
  hostJobInputSchema,
} from "../schemas/hostJobInputSchema.ts";
import type { HostJobUsual } from "../schemas/hostJobUsualSchema.ts";
import {
  HOST_JOB_CHANGED,
  type HostJobKind,
  type HostJobStatus,
} from "../schemas/hostJobValues.ts";
import { AgentJobSteps, type AgentJobStepsJob } from "./AgentJobSteps.ts";
import { BestEffort } from "./BestEffort.ts";
import { HostJobs, type HostJobSummary } from "./HostJobs.ts";
import { MemberFeed } from "./MemberFeed.ts";
import { ProjectAudience } from "./ProjectAudience.ts";

/**
 * The runners part of a machine's inventory (`bay/src/runners/Runners.ts`):
 * who its jobs run as, each lane's width, and the tools its jobs user has.
 * `error` when the machine could not tell who runs its jobs.
 */
export interface MachineRunners {
  user?: string;
  asSelf?: boolean;
  running?: string[];
  lanes?: { write?: number; read?: number; chat?: number };
  tools?: HostJobTool[];
  /** When the host deletes a kept worktree, `7d`; `0d` never (#Q6478). */
  workspaceTtl?: string;
  /** Whether it has Docker, and whether its jobs can use it (#Q6725). */
  docker?: { installed?: boolean; jobs?: boolean };
  /**
   * Whether its Bay takes an exclusive CI job (#Q6816): an older one says
   * nothing.
   */
  exclusive?: boolean;
  error?: string;
}

/**
 * What the `job.changed` frames of one unit of work share (#Q5937): who may
 * see each project's jobs, and the project each machine is home to.
 */
export interface HostJobAnnounceReads {
  holders: Map<number, Promise<string[]>>;
  homes: Map<string, Promise<number | undefined>>;
  readers: Map<string, Promise<Set<string>>>;
}

/**
 * Leaf state, query, transition, and projection service for host jobs
 * (#Q5470): owns conditional status transitions, member-feed announcements,
 * job queries, chain checks, step snapshots, usual duration calculation,
 * prompt pruning, and runner inventory lookups.
 */
export class HostJobStateService {
  /**
   * How far the chain guard walks `startedByJobId`.
   */
  public static readonly MAX_CHAIN = 20;

  /**
   * How many of a subject's jobs `ofSubject` answers, the newest first.
   */
  public static readonly SUBJECT_JOBS = 20;

  /**
   * How long a finished job keeps its rendered prompt in `input.prompt`.
   */
  public static readonly PROMPT_KEEP_DAYS = 90;

  /**
   * Jobs one prune statement clears.
   */
  public static readonly PROMPT_PRUNE_BATCH = 50;

  /**
   * Jobs one daily pass clears at most; the rest waits for the next day.
   */
  public static readonly PROMPT_PRUNE_MAX = 500;

  /**
   * How many of a prompt's last runs its usual duration is read from.
   */
  public static readonly USUAL_RUNS = 20;

  /**
   * Under this many runs, a job shows its elapsed time only.
   */
  public static readonly USUAL_MIN_RUNS = 5;

  protected static readonly ANNOUNCE_KEY = "lore.hostJobs.announce";

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly jobs = $repository(hostJobs);
  protected readonly machines = $repository(machines);
  protected readonly commandRows = $repository(machineCommands);
  protected readonly inventories = $repository(machineInventories);
  protected readonly port = $inject(HostJobs);
  protected readonly stepsPort = $inject(AgentJobSteps);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly databaseProvider = $inject(DatabaseProvider);
  protected readonly feed = $inject(MemberFeed);
  protected readonly audience = $inject(ProjectAudience);
  protected readonly background = $inject(BackgroundTaskProvider);

  /**
   * The lane a job runs in (#Q4525, #Q4892): `write` for an agent job that
   * changes code, `chat` for a persistent chat session, and `read` for every
   * other one. Bay sorts a job the same way, from the spec it pulls.
   */
  public lane(job: Pick<HostJob, "kind" | "input">): "read" | "write" | "chat" {
    return HostJobStateService.laneOf(job);
  }

  /**
   * {@link lane}, for a reader with no queue at hand.
   */
  public static laneOf(
    job: Pick<HostJob, "kind" | "input">,
  ): "read" | "write" | "chat" {
    if (job.kind === "ci") return "write";
    if (job.kind !== "agent") return "read";
    if (job.input.lane) return job.input.lane;
    return job.input.source?.mode === "write" ? "write" : "read";
  }

  /**
   * Whether a job was sent and no machine has picked it up yet (#Q6536): its
   * row says `running` from its dispatch, and `startedAt` is stamped by the
   * machine's pickup.
   */
  public static awaitsMachine(
    job: Pick<HostJob, "status" | "startedAt">,
  ): boolean {
    return job.status === "running" && !job.startedAt;
  }

  /**
   * The runners part of a machine's last inventory (#Q4968): who its jobs
   * run as, its lanes and the tools its jobs user has. Undefined while the
   * machine runs no job (`runners:enabled` off) or never reported.
   */
  public async runnersOf(
    machineId: string,
  ): Promise<MachineRunners | undefined> {
    const row = await this.inventories.findOne({
      where: { machineId: { eq: machineId } },
    });
    const part = row?.data?.runners;
    if (!part || typeof part !== "object") return undefined;
    return part as MachineRunners;
  }

  /**
   * Batched {@link runnersOf} for multiple machines in one query (#Q5677).
   */
  public async runnersOfMany(
    machineIds: string[],
  ): Promise<Map<string, MachineRunners>> {
    const out = new Map<string, MachineRunners>();
    const unique = [...new Set(machineIds.filter(Boolean))];
    if (unique.length === 0) return out;
    const rows = await this.inventories.findMany({
      where: { machineId: { inArray: unique } },
    });
    for (const row of rows) {
      const part = row.data?.runners;
      if (part && typeof part === "object") {
        out.set(row.machineId, part as MachineRunners);
      }
    }
    return out;
  }

  /**
   * The machine a job runs on.
   */
  public async machineOf(job: Pick<HostJob, "machineId">): Promise<Machine> {
    const machine = job.machineId
      ? await this.machines.findOne({ where: { id: { eq: job.machineId } } })
      : undefined;
    if (!machine) {
      throw new NotFoundError("No such machine");
    }
    return machine;
  }

  /**
   * A project's jobs, newest first. With `brief`, neither the prompt's text
   * nor the reply is read from the database (#Q6318).
   */
  public async listFor(
    projectId: number,
    limit = 100,
    kind?: HostJobKind,
    endedSince?: string,
    options?: {
      excludeChat?: boolean;
      machineId?: string;
      status?: HostJobStatus;
      ids?: string[];
      brief?: boolean;
    },
  ): Promise<HostJob[]> {
    if (options?.ids?.length === 0) return [];
    const excludeChat = options?.excludeChat === true;
    const conditions: PgQueryWhere<typeof hostJobs.schema>[] = [
      { projectId: { eq: projectId } },
    ];
    if (options?.machineId) {
      conditions.push({ machineId: { eq: options.machineId } });
    }
    if (kind) {
      conditions.push({ kind: { eq: kind } });
    }
    if (options?.status) {
      conditions.push({ status: { eq: options.status } });
    }
    if (options?.ids) {
      conditions.push({ id: { inArray: options.ids } });
    }
    if (endedSince) {
      conditions.push({
        or: [
          { status: { inArray: ["queued", "running"] } },
          { endedAt: { gte: endedSince } },
        ],
      });
    }
    if (excludeChat) {
      conditions.push({
        or: [
          { subjectType: { isNull: true } },
          { subjectType: { ne: "chat_session" } },
        ],
      });
    }
    const query = {
      where: { and: conditions },
      orderBy: [{ column: "queuedAt" as const, direction: "desc" as const }],
      limit,
    };
    const rows = options?.brief
      ? await this.findBrief(query)
      : await this.jobs.findMany(query);
    if (!excludeChat) return rows;
    return rows.filter(
      (row) => row.subjectType !== "chat_session" && row.input.lane !== "chat",
    );
  }

  /**
   * Jobs without the two texts a list never shows (#Q6318): `result`, a
   * column left out, and `input.prompt`, a key of the `input` JSON the
   * database drops before it answers. Up to 32 and 128 KB a row, decoded in
   * the server's process, they held the loop past 200 ms.
   */
  protected async findBrief(
    query: Pick<
      NonNullable<Parameters<typeof this.jobs.findMany>[0]>,
      "where" | "orderBy" | "limit"
    >,
  ): Promise<HostJob[]> {
    const columns = (
      Object.keys(z.schema.shape(hostJobs.schema)) as (keyof HostJob)[]
    ).filter((column) => column !== "input" && column !== "result");
    const rows = await this.jobs.findMany({ ...query, columns });
    const inputs = await this.inputsWithoutPrompt(rows.map((row) => row.id));
    return rows.flatMap((row) => {
      const input = inputs.get(row.id);
      // Deleted between the two reads.
      return input ? [{ ...row, input }] : [];
    });
  }

  /**
   * What these jobs run, by job id, without the prompt's text.
   *
   * On Postgres a row may hold its `input` as a JSON string of the object,
   * as rows copied from another database did (#Q5127): the ORM reads it, and
   * taking a key off it is an error, so it is unwrapped first.
   */
  public async inputsWithoutPrompt(
    ids: string[],
  ): Promise<Map<string, HostJobInputRow>> {
    const inputs = new Map<string, HostJobInputRow>();
    const { id, input } = this.jobs.table;
    const rest =
      this.databaseProvider.dialect === "postgresql"
        ? sql`(CASE WHEN jsonb_typeof(${input}) = 'string'
            THEN (${input} #>> '{}')::jsonb ELSE ${input} END) - 'prompt'`
        : sql`json_remove(${input}, '$.prompt')`;
    for (const batch of chunkList(ids)) {
      const rows = await this.jobs.query(
        // As text on both dialects: a raw read decodes no JSON column.
        sql`SELECT ${id} AS id, CAST(${rest} AS TEXT) AS rest
            FROM ${this.jobs.table}
            WHERE ${id} IN (${sql.join(
              batch.map((it) => sql`${it}`),
              sql`, `,
            )})`,
        z.object({ id: z.string(), rest: z.string() }),
      );
      for (const row of rows) {
        inputs.set(
          row.id,
          this.alepha.codec.decode(hostJobInputSchema, row.rest),
        );
      }
    }
    return inputs;
  }

  /**
   * A machine's jobs, newest first, whatever their project (#Q4524): what
   * its console lists. Neither the prompt's text nor the reply is read from
   * the database (#Q6320).
   */
  public async listOn(machineId: string, limit = 100): Promise<HostJob[]> {
    return this.findBrief({
      where: { machineId: { eq: machineId } },
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit,
    });
  }

  public async getRow(jobId: string): Promise<HostJob> {
    const job = await this.jobs.findOne({ where: { id: { eq: jobId } } });
    if (!job) {
      throw new NotFoundError("No such job");
    }
    return job;
  }

  /**
   * Whether the chain of jobs that started this one already holds a job
   * of this kind: an agent's output never starts its own successor.
   */
  public async chainHolds(jobId: string, kind: HostJobKind): Promise<boolean> {
    let id: string | undefined = jobId;
    for (let hop = 0; id && hop < HostJobStateService.MAX_CHAIN; hop += 1) {
      const job: HostJob | undefined = await this.jobs.findOne({
        where: { id: { eq: id } },
      });
      if (!job) return false;
      if (job.kind === kind) return true;
      id = job.startedByJobId;
    }
    return id !== undefined;
  }

  /**
   * Clears the rendered prompt (`input.prompt`, 11 to 17 KB an agent job)
   * from every job that ended more than {@link PROMPT_KEEP_DAYS} ago (#Q4930).
   */
  public async prunePrompts(): Promise<number> {
    const cutoff = new Date(
      this.dateTime.nowMillis() -
        HostJobStateService.PROMPT_KEEP_DAYS * 86_400_000,
    ).toISOString();
    const pg = this.databaseProvider.dialect === "postgresql";
    let cleared = 0;
    while (cleared < HostJobStateService.PROMPT_PRUNE_MAX) {
      const batch = Math.min(
        HostJobStateService.PROMPT_PRUNE_BATCH,
        HostJobStateService.PROMPT_PRUNE_MAX - cleared,
      );
      const rows = await this.jobs.query(
        pg
          ? sql`UPDATE host_jobs SET input = input - 'prompt'
              WHERE id IN (
                SELECT id FROM host_jobs
                WHERE status IN ('succeeded', 'failed', 'cancelled', 'timed_out')
                  AND ended_at IS NOT NULL
                  AND ended_at < ${cutoff}
                  AND input ? 'prompt'
                LIMIT ${batch}
              )
              RETURNING id`
          : sql`UPDATE host_jobs SET input = json_remove(input, '$.prompt')
              WHERE id IN (
                SELECT id FROM host_jobs
                WHERE status IN ('succeeded', 'failed', 'cancelled', 'timed_out')
                  AND ended_at IS NOT NULL
                  AND ended_at < ${cutoff}
                  AND json_type(input, '$.prompt') IS NOT NULL
                LIMIT ${batch}
              )
              RETURNING id`,
        z.object({ id: z.string() }),
      );
      cleared += rows.length;
      if (rows.length < batch) break;
    }
    return cleared;
  }

  /**
   * Writes a job's row and tells who reads it (#Q4760): every write of a
   * job's `status` (and of its `startedAt`) goes through here, so none can
   * forget the `job.changed` frame.
   */
  public async transition(
    job: Pick<
      HostJob,
      | "id"
      | "projectId"
      | "machineId"
      | "status"
      | "kind"
      | "input"
      | "startedBy"
      | "subjectType"
      | "subjectId"
      | "commandId"
    >,
    values: { [K in keyof HostJob]?: HostJob[K] | null },
    from?: HostJob["status"][],
    on?: {
      machineId?: string;
      commandId?: string;
      unbound?: boolean;
      /**
       * One more condition of the write, in SQL.
       */
      where?: ReturnType<typeof sql>;
    },
  ): Promise<boolean> {
    const written = await this.jobs.updateMany(
      {
        ...(on?.where ? { and: [on.where] } : {}),
        id: { eq: job.id },
        ...(from ? { status: { inArray: from } } : {}),
        ...(on?.machineId ? { machineId: { eq: on.machineId } } : {}),
        // A job of the shared queue is bound in the write that starts it
        // (#E274): two machines freed at once cannot both take it.
        ...(on?.unbound ? { machineId: { isNull: true as const } } : {}),
        ...(on?.commandId ? { commandId: { eq: on.commandId } } : {}),
      },
      values as Parameters<typeof this.jobs.updateMany>[1],
    );
    if (Array.isArray(written) ? written.length === 0 : !written) {
      return false;
    }
    if (values.status && values.status !== job.status) {
      this.log.info("Host job transition", {
        jobId: job.id,
        machineId: job.machineId,
        from: job.status,
        to: values.status,
        commandId: values.commandId ?? job.commandId ?? undefined,
        ...(typeof values.reason === "string"
          ? { reason: values.reason.slice(0, 400) }
          : {}),
      });
    }
    this.announce(job, values.status ?? job.status);
    return true;
  }

  /**
   * The `job.changed` frame (#Q4760), on the member feed of everyone who
   * lists the job. One unit of work can move many jobs: who may hear of them
   * is read once in it (#Q5937).
   *
   * @param home the project the job's machine is home to, from a caller that
   *   holds the machine's row.
   */
  public announce(
    job: Pick<
      HostJob,
      | "id"
      | "projectId"
      | "machineId"
      | "kind"
      | "input"
      | "startedBy"
      | "subjectType"
      | "subjectId"
    >,
    status: HostJob["status"],
    home?: number,
  ): void {
    const reads = this.announceReads();
    if (
      home !== undefined &&
      job.machineId &&
      !reads.homes.has(job.machineId)
    ) {
      reads.homes.set(job.machineId, Promise.resolve(home));
    }
    this.background.defer(async () => {
      try {
        const recipients = new Set(await this.holdersIn(reads, job.projectId));
        const home = job.machineId
          ? await this.homeOf(reads, job.machineId)
          : undefined;
        if (home !== undefined && home !== job.projectId) {
          for (const id of await this.holdersIn(reads, home)) {
            recipients.add(id);
          }
        }
        const isChat = job.kind === "agent" && job.input.lane === "chat";
        const allowed = isChat
          ? [...(await this.readersIn(reads, job, home, recipients))]
          : [...recipients];
        if (allowed.length === 0) return;
        await this.feed.emit(allowed, {
          kind: HOST_JOB_CHANGED,
          data: {
            projectId: job.projectId,
            machineId: job.machineId,
            jobId: job.id,
            status,
          },
        });
      } catch (error) {
        this.log.warn("A job.changed frame was not sent", {
          jobId: job.id,
          error,
        });
      }
    });
  }

  /**
   * What the announcements of the current unit of work share: a request, a
   * machine's message or a job run, each with a context of its own. Gone with
   * it, so a member who loses `machine:read` hears of nothing after it.
   * Outside a context, nothing is shared.
   */
  protected announceReads(): HostJobAnnounceReads {
    const held = this.alepha.context.get<HostJobAnnounceReads>(
      HostJobStateService.ANNOUNCE_KEY,
    );
    if (held) return held;
    const reads: HostJobAnnounceReads = {
      holders: new Map(),
      homes: new Map(),
      readers: new Map(),
    };
    this.alepha.context.set(HostJobStateService.ANNOUNCE_KEY, reads);
    return reads;
  }

  /**
   * The members who may see a project's jobs. The promise is kept, not its
   * result: the announcements run side by side.
   */
  protected holdersIn(
    reads: HostJobAnnounceReads,
    projectId: number,
  ): Promise<string[]> {
    let read = reads.holders.get(projectId);
    if (!read) {
      read = this.audience.holders(projectId, "machine:read");
      reads.holders.set(projectId, read);
      // A read that failed is not the next frame's answer.
      read.catch(() => reads.holders.delete(projectId));
    }
    return read;
  }

  /**
   * The project a machine is home to, undefined for a machine deleted since.
   */
  protected homeOf(
    reads: HostJobAnnounceReads,
    machineId: string,
  ): Promise<number | undefined> {
    let read = reads.homes.get(machineId);
    if (!read) {
      read = this.machines
        .findOne({ where: { id: { eq: machineId } } })
        .then((machine) => machine?.projectId);
      reads.homes.set(machineId, read);
      read.catch(() => reads.homes.delete(machineId));
    }
    return read;
  }

  /**
   * Which of `recipients` may read a chat's job: one job queued and started
   * in a unit of work is announced twice (#Q5995).
   */
  protected readersIn(
    reads: HostJobAnnounceReads,
    job: Parameters<HostJobStateService["announce"]>[0],
    home: number | undefined,
    recipients: Set<string>,
  ): Promise<Set<string>> {
    // The project's holders and the home's, both shared above, are all that
    // `recipients` can hold.
    const key = `${job.id}:${home ?? ""}`;
    let read = reads.readers.get(key);
    if (!read) {
      read = this.port.canReadJobForUsers(job, recipients);
      reads.readers.set(key, read);
      read.catch(() => reads.readers.delete(key));
    }
    return read;
  }

  /**
   * How long a running job's prompt usually takes (#Q4435, epic #E181),
   * for a job with no steps.
   */
  public async usualOf(job: HostJob): Promise<HostJobUsual | undefined> {
    if (job.status !== "running" || !job.prompt || !job.promptHash) {
      return undefined;
    }
    const rows = await this.jobs.findMany({
      where: {
        projectId: { eq: job.projectId },
        prompt: { eq: job.prompt },
        promptHash: { eq: job.promptHash },
        status: { eq: "succeeded" },
        startedAt: { isNotNull: true },
        endedAt: { isNotNull: true },
      },
      columns: ["startedAt", "endedAt", "input"],
      orderBy: [{ column: "endedAt", direction: "desc" }],
      limit: HostJobStateService.USUAL_RUNS * 5,
    });
    const model = job.input.model ?? undefined;
    const seconds = rows
      .filter((row) => (row.input.model ?? undefined) === model)
      .slice(0, HostJobStateService.USUAL_RUNS)
      .map(
        (row) =>
          (Date.parse(row.endedAt ?? "") - Date.parse(row.startedAt ?? "")) /
          1000,
      )
      .filter((it) => Number.isFinite(it) && it >= 0)
      .sort((a, b) => a - b);
    if (seconds.length < HostJobStateService.USUAL_MIN_RUNS) return undefined;
    const rank = (share: number) =>
      Math.round(
        seconds[
          Math.min(
            seconds.length - 1,
            Math.max(0, Math.ceil(share * seconds.length) - 1),
          )
        ] ?? 0,
      );
    return {
      runs: seconds.length,
      low: rank(0.25),
      high: rank(0.75),
      p90: rank(0.9),
    };
  }

  /**
   * The steps an agent job ends with (#Q4433), read once here and kept on
   * the row, so its count stays what it was when it ended.
   */
  public async finalSteps(
    job: HostJob,
    startedAt: string | undefined,
    endedAt: string,
  ): Promise<AgentJobStepsValue | undefined> {
    if (job.kind !== "agent" || !this.stepsPort.available) return undefined;
    const read = await this.bestEffort.run("read an ended job's steps", () =>
      this.stepsPort.read([
        {
          ...this.stepsJobOf(job),
          ...(startedAt ? { startedAt } : {}),
          endedAt,
        },
      ]),
    );
    return read?.get(job.id);
  }

  /**
   * What the steps port is told of a job.
   */
  public stepsJobOf(job: HostJob): AgentJobStepsJob {
    return {
      id: job.id,
      projectId: job.projectId,
      queuedAt: job.queuedAt,
      ...(job.prompt ? { prompt: job.prompt } : {}),
      ...(job.args ? { args: job.args } : {}),
      ...(job.startedAt ? { startedAt: job.startedAt } : {}),
      ...(job.endedAt ? { endedAt: job.endedAt } : {}),
    };
  }

  /**
   * The steps of a list of jobs, by id (#Q4433): an ended job's from its
   * row, a running one's read live through the port, in bounded batches.
   */
  public async stepsOf(
    rows: HostJob[],
  ): Promise<Map<string, AgentJobStepsValue>> {
    const out = new Map<string, AgentJobStepsValue>();
    const live: HostJob[] = [];
    for (const row of rows) {
      if (row.kind !== "agent") continue;
      if (row.steps) out.set(row.id, row.steps);
      else if (row.status === "running") live.push(row);
    }
    for (const batch of chunkList(live)) {
      const read = await this.stepsPort.read(
        batch.map((row) => this.stepsJobOf(row)),
      );
      for (const [id, steps] of read) out.set(id, steps);
    }
    return out;
  }

  /**
   * When a job that ends with no `startedAt` started (#Q4432).
   */
  public async startOf(
    job: HostJob,
    status: "succeeded" | "failed" | "cancelled" | "timed_out",
  ): Promise<string | undefined> {
    if (job.status === "queued") return undefined;
    const command = job.commandId
      ? await this.commandRows.findOne({
          where: { id: { eq: job.commandId } },
        })
      : undefined;
    // Withdrawn before a machine picked it up (#Q6536): it never started.
    if (command?.step === HOST_COMMAND_STEP_WITHDRAWN) {
      return undefined;
    }
    const ran = status === "succeeded" || status === "timed_out";
    return (
      command?.runningAt ?? command?.sentAt ?? (ran ? job.queuedAt : undefined)
    );
  }

  public summary(job: HostJob): HostJobSummary {
    return {
      id: job.id,
      projectId: job.projectId,
      machineId: job.machineId,
      ...(job.shared ? { shared: true } : {}),
      kind: job.kind,
      status: job.status,
      startedBy: job.startedBy,
      startedByJobId: job.startedByJobId,
      ...(job.parentJobId ? { parentJobId: job.parentJobId } : {}),
      subjectType: job.subjectType,
      subjectId: job.subjectId,
      reason: job.reason,
      exitCode: job.exitCode,
      commit: job.commit,
      warning: job.warning,
      queuedAt: job.queuedAt,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      input: job.input,
      ...(job.prompt ? { prompt: job.prompt } : {}),
      ...(job.bot ? { bot: job.bot } : {}),
      ...(job.args ? { args: job.args } : {}),
      ...(job.cause ? { cause: job.cause } : {}),
      ...(job.result === undefined || job.result === null
        ? {}
        : { result: job.result }),
      ...(job.resultTruncated ? { resultTruncated: true } : {}),
    };
  }

  public now(): string {
    return new Date(this.dateTime.nowMillis()).toISOString();
  }
}
