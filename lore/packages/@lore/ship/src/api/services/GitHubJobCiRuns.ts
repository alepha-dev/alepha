import {
  GitHubClient,
  GitHubText,
  JobCiRunRegistry,
  type JobCiRunQuery,
  ProjectRepositoryService,
} from "@lore/core/api";
import {
  type JobCiJob,
  type JobCiRun,
  JobCiRuns,
  type JobCiState,
  type JobCiStep,
  type ProjectRepository,
} from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import {
  type WorkflowDispatchRow,
  workflowDispatches,
} from "../entities/workflowDispatches.ts";
import { WorkflowService } from "./WorkflowService.ts";

/**
 * A run as GitHub tells it.
 */
interface ReadRun {
  name?: string;
  title?: string;
  url?: string;
  event?: string;
  status: JobCiRun["status"];
  startedAt?: string;
  endedAt?: string;
  jobs: JobCiJob[];
}

/**
 * Something read from GitHub, shared by whoever asks meanwhile.
 */
interface Kept<T> {
  value?: T;
  readAt: number;
  reading?: Promise<T | undefined>;
}

/**
 * GitHub's side of the runs agent jobs start (#E266): the workflows started
 * with `workflow_run`, with the jobs and steps of their runs.
 *
 * ## What it costs GitHub
 *
 * An installation has 5000 requests an hour. A live run takes two, at most
 * every {@link FRESH_MS} whatever the number of readers, and one that ended is
 * read once. The last run that passed, which says what usually takes how
 * long, is read once in {@link USUAL_MS}.
 */
export class GitHubJobCiRuns {
  public static readonly MAX_RUNS = 30;
  public static readonly FRESH_MS = 4_000;
  public static readonly USUAL_MS = 10 * 60_000;
  /**
   * How many runs are remembered, the last ones read.
   */
  public static readonly KEEP = 100;
  /**
   * How long after its request a run nobody heard the end of still counts as
   * moving.
   */
  public static readonly MOVING_MS = 24 * 3_600_000;
  /**
   * How much earlier than its request GitHub may say a run was created: its
   * clock is not Lore's, and it counts in seconds.
   */
  public static readonly CLOCK_MS = 5_000;

  protected readonly log = $logger();
  protected readonly registry = $inject(JobCiRunRegistry);
  protected readonly client = $inject(GitHubClient);
  protected readonly text = $inject(GitHubText);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly workflows = $inject(WorkflowService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly dispatches = $repository(workflowDispatches);

  protected readonly runs = new Map<string, Kept<ReadRun>>();
  protected readonly usuals = new Map<string, Kept<ReadRun>>();
  protected readonly lookups = new Map<string, Kept<true>>();

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.registry.register({
        ci: "github",
        requires: "app:read",
        list: (projectId, query) => this.list(projectId, query),
      });
    },
  });

  public async list(
    projectId: number,
    query: JobCiRunQuery,
  ): Promise<JobCiRun[]> {
    const nowMs = this.dateTime.nowMillis();
    const rows = await this.dispatches.findMany({
      where: query.jobIds
        ? {
            projectId: { eq: projectId },
            startedByJobId: { inArray: query.jobIds },
          }
        : {
            projectId: { eq: projectId },
            startedByJobId: { isNotNull: true },
            requestedAt: {
              gte: new Date(nowMs - GitHubJobCiRuns.MOVING_MS).toISOString(),
            },
            or: [
              { runStatus: { isNull: true } },
              { runStatus: { ne: "completed" } },
            ],
          },
      orderBy: [{ column: "requestedAt", direction: "desc" }],
      limit: GitHubJobCiRuns.MAX_RUNS,
    });
    if (rows.length === 0) return [];
    const connection = await this.repositories.connectionOf(projectId);
    const read = await Promise.all(
      rows.map((row) => this.toRun(row, connection, nowMs)),
    );
    return read.filter(
      (it): it is JobCiRun =>
        it !== undefined && (!!query.jobIds || JobCiRuns.moving(it)),
    );
  }

  // ---- internals ---------------------------------------------------------

  /**
   * One dispatch with its run. GitHub not answering leaves what Lore knows;
   * a request that never got a run is not one.
   */
  protected async toRun(
    asked: WorkflowDispatchRow,
    connection: ProjectRepository | undefined,
    nowMs: number,
  ): Promise<JobCiRun | undefined> {
    if (
      asked.runId === undefined &&
      nowMs - Date.parse(asked.requestedAt) > WorkflowService.MATCH_WINDOW_MS
    ) {
      return undefined;
    }
    const row =
      asked.runId === undefined && connection
        ? await this.findRun(asked, connection)
        : asked;
    const run =
      row.runId !== undefined && connection
        ? await this.readRun(row, connection)
        : undefined;
    const usual =
      run && connection ? await this.usual(row, run, connection) : undefined;
    const inputs = JobCiRuns.inputs(row.inputs);
    const status =
      run?.status ??
      (row.runId === undefined
        ? "starting"
        : this.runStatus(row.runStatus, row.runConclusion));
    const usualMs = this.between(usual?.startedAt, usual?.endedAt);
    const url = run?.url ?? row.runUrl;
    return {
      ci: "github",
      id: row.id,
      jobId: row.startedByJobId!,
      name: run?.title ?? row.workflowName,
      ref: row.ref.replace(/^refs\/(heads|tags)\//, ""),
      ...(inputs.length ? { inputs } : {}),
      status,
      ...(url ? { url } : {}),
      requestedAt: row.requestedAt,
      ...(run?.startedAt ? { startedAt: run.startedAt } : {}),
      ...(run?.endedAt ? { endedAt: run.endedAt } : {}),
      ...(usualMs ? { usualMs } : {}),
      jobs: this.withUsual(run?.jobs ?? [], usual, status),
    };
  }

  /**
   * The run of a dispatch whose `workflow_run` delivery has not come: GitHub
   * is asked for it, by the rule that delivery is matched with.
   */
  protected async findRun(
    row: WorkflowDispatchRow,
    connection: ProjectRepository,
  ): Promise<WorkflowDispatchRow> {
    await this.keep(
      this.lookups,
      row.id,
      GitHubJobCiRuns.FRESH_MS,
      async () => {
        const listed = await this.client.listWorkflowRuns(
          await this.repositories.readToken(connection),
          connection,
          { workflowId: row.workflowId, event: "workflow_dispatch" },
        );
        const asked = Date.parse(row.requestedAt) - GitHubJobCiRuns.CLOCK_MS;
        const candidates = listed
          .map((it) => ({
            id: this.text.integer(it.id),
            branch: this.text.text(it.head_branch, 255) ?? "",
            at: Date.parse(this.text.text(it.created_at, 40) ?? ""),
            url: this.text.text(it.html_url, 500),
            status: this.text.text(it.status, 20),
          }))
          .filter(
            (it) =>
              it.id !== undefined &&
              it.at >= asked &&
              this.workflows.sameRef(row.ref, it.branch),
          )
          .sort((a, b) => a.at - b.at);
        if (candidates.length === 0) return true;
        const held = await this.dispatches.findMany({
          where: {
            projectId: { eq: row.projectId },
            runId: { inArray: candidates.map((it) => it.id!) },
          },
        });
        const match = candidates.find(
          (it) => !held.some((other) => other.runId === it.id),
        );
        if (match) {
          await this.dispatches.updateMany(
            { id: { eq: row.id }, runId: { isNull: true } },
            {
              runId: match.id!,
              ...(match.url ? { runUrl: match.url } : {}),
              ...(match.status ? { runStatus: match.status } : {}),
            },
          );
        }
        return true;
      },
    );
    return (await this.dispatches.findById(row.id)) ?? row;
  }

  protected async readRun(
    row: WorkflowDispatchRow,
    connection: ProjectRepository,
  ): Promise<ReadRun | undefined> {
    const runId = row.runId!;
    const key = `${connection.repositoryId}:${runId}`;
    const known = this.runs.get(key)?.value;
    // A run that ended is read again only once GitHub says it runs again.
    const settled =
      !!known?.endedAt && (!row.runStatus || row.runStatus === "completed");
    const run = await this.keep(
      this.runs,
      key,
      settled ? Number.POSITIVE_INFINITY : GitHubJobCiRuns.FRESH_MS,
      () => this.fetchRun(connection, runId),
    );
    // The delivery that says it ended may be late, or lost.
    if (run?.endedAt && row.runStatus !== "completed") {
      await this.dispatches.updateById(row.id, {
        runStatus: "completed",
        runConclusion: GitHubJobCiRuns.CONCLUSIONS[run.status] ?? "failure",
      });
    }
    return run;
  }

  protected static readonly CONCLUSIONS: Partial<
    Record<JobCiRun["status"], string>
  > = { passed: "success", cancelled: "cancelled", timed_out: "timed_out" };

  protected async fetchRun(
    connection: ProjectRepository,
    runId: number,
    listed?: unknown,
  ): Promise<ReadRun> {
    const token = await this.repositories.readToken(connection);
    const [raw, jobs] = await Promise.all([
      listed === undefined
        ? this.client.getWorkflowRun(token, connection, runId)
        : Promise.resolve(listed),
      this.client.listWorkflowRunJobs(token, connection, runId),
    ]);
    const run = this.text.object(raw) ?? {};
    const read = jobs.flatMap((it) => this.toJob(it) ?? []);
    const said = this.runStatus(
      this.text.text(run.status, 20),
      this.text.text(run.conclusion, 20),
    );
    // GitHub says a run is queued again between two of its jobs.
    const status =
      said === "queued" && read.some((it) => it.state !== "pending")
        ? "running"
        : said;
    const ends = read.flatMap((it) => (it.endedAt ? [it.endedAt] : []));
    const endedAt =
      ends.toSorted().at(-1) ?? this.text.text(run.updated_at, 40);
    const startedAt = this.text.text(run.run_started_at, 40);
    const url = this.text.text(run.html_url, 500);
    const title = this.text.text(run.display_title, 200);
    const event = this.text.text(run.event, 50);
    return {
      status,
      ...(title ? { title } : {}),
      ...(event ? { event } : {}),
      ...(url ? { url } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(endedAt &&
      (status === "passed" ||
        status === "failed" ||
        status === "timed_out" ||
        status === "cancelled")
        ? { endedAt }
        : {}),
      jobs: read,
    };
  }

  /**
   * The last run of the workflow that passed, the one of the same title when
   * there is one: a dry run does not take what a real one does.
   */
  protected async usual(
    row: WorkflowDispatchRow,
    run: ReadRun,
    connection: ProjectRepository,
  ): Promise<ReadRun | undefined> {
    return await this.keep(
      this.usuals,
      `${connection.repositoryId}:${row.workflowId}:${run.title ?? ""}`,
      GitHubJobCiRuns.USUAL_MS,
      async () => {
        const listed = (
          await this.client.listWorkflowRuns(
            await this.repositories.readToken(connection),
            connection,
            { workflowId: row.workflowId, status: "success" },
          )
        ).filter((it) => this.text.integer(it.id) !== row.runId);
        const found =
          listed.find((it) => it.display_title === run.title) ??
          listed.find((it) => it.event === run.event) ??
          listed[0];
        const id = this.text.integer(found?.id);
        if (id === undefined) return undefined;
        return await this.fetchRun(connection, id, found);
      },
    );
  }

  protected toJob(raw: unknown): JobCiJob | undefined {
    const job = this.text.object(raw);
    const id = this.text.integer(job?.id);
    const name = this.text.text(job?.name, 200);
    if (!job || id === undefined || !name) return undefined;
    const state = this.state(job);
    const startedAt = this.text.text(job.started_at, 40);
    const endedAt = this.text.text(job.completed_at, 40);
    const url = this.text.text(job.html_url, 500);
    const steps = Array.isArray(job.steps) ? job.steps : [];
    return {
      id: String(id),
      name,
      state,
      ...(startedAt && state !== "pending" ? { startedAt } : {}),
      ...(endedAt ? { endedAt } : {}),
      ...(url ? { url } : {}),
      steps: steps.flatMap((it) => this.toStep(it) ?? []),
    };
  }

  protected toStep(raw: unknown): JobCiStep | undefined {
    const step = this.text.object(raw);
    const name = this.text.text(step?.name, 200);
    if (!step || !name) return undefined;
    const state = this.state(step);
    const startedAt = this.text.text(step.started_at, 40);
    const endedAt = this.text.text(step.completed_at, 40);
    const ms =
      startedAt && endedAt && state !== "skipped"
        ? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt))
        : undefined;
    return {
      name,
      state,
      ...(startedAt && state !== "pending" ? { startedAt } : {}),
      ...(ms !== undefined ? { ms } : {}),
    };
  }

  protected state(item: Record<string, unknown>): JobCiState {
    if (item.status === "in_progress") return "running";
    if (item.status !== "completed") return "pending";
    switch (item.conclusion) {
      case "success":
      case "neutral":
        return "passed";
      case "failure":
      case "timed_out":
      case "startup_failure":
      case "action_required":
        return "failed";
      default:
        return "skipped";
    }
  }

  protected runStatus(
    status: string | undefined,
    conclusion: string | undefined,
  ): JobCiRun["status"] {
    if (status === "in_progress") return "running";
    if (status !== "completed") return "queued";
    switch (conclusion) {
      case "success":
      case "neutral":
        return "passed";
      case "cancelled":
      case "skipped":
      case "stale":
        return "cancelled";
      case "timed_out":
        return "timed_out";
      default:
        return "failed";
    }
  }

  /**
   * The jobs with what each usually takes, then those the last passed run
   * says are to come.
   */
  protected withUsual(
    jobs: JobCiJob[],
    usual: ReadRun | undefined,
    status: JobCiRun["status"],
  ): JobCiJob[] {
    if (!usual) return jobs;
    const known = jobs.map((job): JobCiJob => {
      const past = usual.jobs.find((it) => it.name === job.name);
      if (!past) return job;
      const usualMs = this.between(past.startedAt, past.endedAt);
      const named = (name: string) =>
        past.steps.find((it) => it.name === name)?.ms;
      const steps = job.steps.map((step, index): JobCiStep => {
        const same = past.steps[index];
        const ms = same?.name === step.name ? same.ms : named(step.name);
        return ms === undefined ? step : { ...step, usualMs: ms };
      });
      const names = new Set(job.steps.map((it) => it.name));
      const next =
        job.state === "running" || job.state === "pending"
          ? past.steps.filter((it) => !names.has(it.name))
          : [];
      return {
        ...job,
        ...(usualMs ? { usualMs } : {}),
        steps: [...steps, ...next.map((it) => this.toCome(it))],
      };
    });
    if (status !== "running" && status !== "queued") return known;
    const names = new Set(jobs.map((it) => it.name));
    return [
      ...known,
      ...usual.jobs
        .filter((it) => it.state === "passed" && !names.has(it.name))
        .map((it): JobCiJob => {
          const usualMs = this.between(it.startedAt, it.endedAt);
          return {
            id: `next:${it.name}`,
            name: it.name,
            state: "pending",
            ...(usualMs ? { usualMs } : {}),
            steps: it.steps.map((step) => this.toCome(step)),
          };
        }),
    ];
  }

  protected toCome(step: JobCiStep): JobCiStep {
    return {
      name: step.name,
      state: "pending",
      ...(step.ms !== undefined ? { usualMs: step.ms } : {}),
    };
  }

  protected between(from?: string, to?: string): number | undefined {
    if (!from || !to) return undefined;
    const ms = Date.parse(to) - Date.parse(from);
    return ms > 0 ? ms : undefined;
  }

  /**
   * What was read less than `freshMs` ago, else read again, once for
   * everybody who asks meanwhile. A read that fails keeps the last answer,
   * and is not tried again before `freshMs` either.
   */
  protected async keep<T>(
    into: Map<string, Kept<T>>,
    key: string,
    freshMs: number,
    read: () => Promise<T | undefined>,
  ): Promise<T | undefined> {
    const kept = into.get(key) ?? { readAt: Number.NEGATIVE_INFINITY };
    into.delete(key);
    into.set(key, kept);
    for (const old of into.keys()) {
      if (into.size <= GitHubJobCiRuns.KEEP) break;
      into.delete(old);
    }
    if (this.dateTime.nowMillis() - kept.readAt < freshMs) return kept.value;
    kept.reading ??= read()
      .then((value) => {
        kept.value = value;
        return value;
      })
      .catch((error) => {
        this.log.warn("A workflow run could not be read from GitHub", {
          key,
          error,
        });
        return kept.value;
      })
      .finally(() => {
        kept.readAt = this.dateTime.nowMillis();
        kept.reading = undefined;
      });
    return await kept.reading;
  }
}
