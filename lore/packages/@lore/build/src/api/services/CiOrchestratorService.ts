import {
  auditActor,
  auditScope,
  type HostJobKeyScope,
  HostJobs,
  type HostJobSummary,
  type JobCiRunTarget,
  JobKeyService,
  JobSessions,
  ProjectRepositoryService,
  ForgePushWebhookService,
  ProjectSecurityService,
} from "@lore/core/api";
import type { MachineJobCiStep } from "@lore/core/machine";
import { hostJobs, type JobKey, machines, projects } from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  $sequence,
  DatabaseProvider,
  type PgQueryWhereOrSQL,
} from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError, NotFoundError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import { type CodeCiJobRow, codeCiJobs } from "../entities/codeCiJobs.ts";
import {
  type CodeCiPipelineRow,
  codeCiPipelines,
} from "../entities/codeCiPipelines.ts";
import { type CodeCiRunRow, codeCiRuns } from "../entities/codeCiRuns.ts";
import {
  type CodeRepository,
  codeRepositories,
} from "../entities/codeRepositories.ts";
import type { CiDispatch } from "../schemas/ciDispatchSchema.ts";
import type { CiJob } from "../schemas/ciJobSchema.ts";
import type { CiPipelineJob } from "../schemas/ciPipelineJobSchema.ts";
import type { CiRunDetail } from "../schemas/ciRunDetailSchema.ts";
import type { CiRunSummary } from "../schemas/ciRunSummarySchema.ts";
import {
  CI_JOB_TERMINAL,
  CI_RUN_TERMINAL,
  type CiJobStatus,
  type CiRunEvent,
  type CiRunSort,
  type CiRunStatus,
} from "../schemas/ciRunValues.ts";
import { BuildAudits } from "./BuildAudits.ts";
import { type CiExclusiveJob, CiExclusiveLine } from "./CiExclusiveLine.ts";
import { CiGlobMatcher } from "./CiGlobMatcher.ts";
import { CiJobOrder } from "./CiJobOrder.ts";
import { CiPipelineService } from "./CiPipelineService.ts";
import { type CiRunner, CiRunnerPoolService } from "./CiRunnerPoolService.ts";
import { CiSchedule } from "./CiSchedule.ts";
import { CiSchedulerService } from "./CiSchedulerService.ts";
import { CodeCommitStatusService } from "./CodeCommitStatusService.ts";
import { type GitRefCommand, GitReceivePack } from "./GitReceivePack.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";
import {
  type LoreProjectConfig,
  type LoreVerifyJob,
  LoreJsonService,
} from "./LoreJsonService.ts";

/**
 * What a run listing may be narrowed by. `ref` is exact; `search` looks in the
 * ref and the pipeline's name, and reads a number or the start of a commit.
 */
export interface CiRunFilters {
  pipelineSlug?: string;
  ref?: string;
  event?: CiRunEvent;
  status?: CiRunStatus[];
  search?: string;
}

/**
 * Orchestrates Lore CI runs and DAG progression for Lore Git repositories
 * (#E231, #Q5507):
 * - Evaluates push, tag, schedule, manual dispatch, and `parentJobId` child
 *   triggers against enabled `code_ci_pipelines`.
 * - Persists `code_ci_runs` + `code_ci_jobs` with snapshotted job definitions.
 * - Syncs per-job status into `code_commit_statuses` with validated
 *   same-origin relative `targetUrl`s.
 * - Emits `workflow_run.failed` via `ForgePushWebhookService.notifyWorkflowRun`
 *   on default-branch `push` failures.
 */
export class CiOrchestratorService {
  /**
   * The built-in Verify check (#Q5851, epic #E248): the project's `verify`
   * command, or its verify jobs (#Q6588), run with no pipeline row. Its slug
   * is what `ci_run` names, its status context is `verify`, and its name marks
   * it, saying which file the command comes from (#Q6183).
   */
  public static readonly VERIFY_SLUG = "verify";
  public static readonly VERIFY_CONTEXT = "verify";
  public static readonly VERIFY_NAME = "Verify (lore.json)";
  public static readonly VERIFY_DETECTED_NAME = "Verify (package.json)";
  /**
   * The branch Lore's landing job stacks and verifies (`QuestLandingService`
   * in `@lore/plan`, which Build does not import).
   */
  public static readonly LANDING_BRANCH = "lore/land";
  /**
   * The most scheduled pipelines one tick starts; the next takes the rest.
   */
  public static readonly DUE_LIMIT = 100;

  /**
   * Whether a run is the built-in Verify check rather than a pipeline's.
   */
  public static isBuiltinVerify(
    run: Pick<CodeCiRunRow, "pipelineId" | "pipelineSlug" | "pipelineName">,
  ): boolean {
    return (
      !run.pipelineId &&
      run.pipelineSlug === CiOrchestratorService.VERIFY_SLUG &&
      (run.pipelineName === CiOrchestratorService.VERIFY_NAME ||
        run.pipelineName === CiOrchestratorService.VERIFY_DETECTED_NAME)
    );
  }

  /**
   * The built-in check's definition: `setup` then `verify`, `cache` as a
   * pipeline job's. Each verify job is one of these, with its own `needs` and
   * time limit, and the ones that wait for nothing run in parallel. A step
   * whose command was detected names its file.
   */
  public static builtinVerify(
    config: LoreProjectConfig,
  ): BuiltinPipeline | undefined {
    if (!config.verify) return undefined;
    const { detected, verifyJobs } = config;
    const setup = config.setup;
    const step = (name: "setup" | "verify", run: string) => ({
      name: detected?.[name] ? `${name} (${detected[name]})` : name,
      run,
    });
    const job = (
      name: string,
      verify: { name: string; run: string },
      options: Pick<LoreVerifyJob, "needs" | "timeoutMinutes"> = {},
    ): CiPipelineJob => ({
      name,
      ...(options.needs ? { needs: options.needs } : {}),
      steps: [...(setup ? [step("setup", setup)] : []), verify],
      ...(config.cache?.length ? { cache: config.cache } : {}),
      timeoutMinutes:
        options.timeoutMinutes ?? LoreJsonService.VERIFY_TIMEOUT_MINUTES,
    });
    return {
      slug: CiOrchestratorService.VERIFY_SLUG,
      name: detected?.verify
        ? CiOrchestratorService.VERIFY_DETECTED_NAME
        : CiOrchestratorService.VERIFY_NAME,
      triggers: { pull_request: {} },
      jobs: verifyJobs
        ? Object.fromEntries(
            Object.entries(verifyJobs).map(([name, it]) => [
              name,
              job(name, { name, run: it.run }, it),
            ]),
          )
        : {
            verify: job("verify", step("verify", config.verify), {
              timeoutMinutes: LoreJsonService.VERIFY_COMMAND_TIMEOUT_MINUTES,
            }),
          },
    };
  }

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly runs = $repository(codeCiRuns);
  protected readonly ciJobs = $repository(codeCiJobs);
  protected readonly pipelines = $repository(codeCiPipelines);
  protected readonly repositories = $repository(codeRepositories);
  protected readonly projects = $repository(projects);
  protected readonly machineRepo = $repository(machines);
  protected readonly hostJobRepo = $repository(hostJobs);
  protected readonly pipelineService = $inject(CiPipelineService);
  protected readonly matcher = $inject(CiGlobMatcher);
  protected readonly schedule = $inject(CiSchedule);
  protected readonly scheduler = $inject(CiSchedulerService);
  protected readonly pools = $inject(CiRunnerPoolService);
  protected readonly exclusive = $inject(CiExclusiveLine);
  protected readonly commitStatuses = $inject(CodeCommitStatusService);
  protected readonly pushes = $inject(ForgePushWebhookService);
  protected readonly projectRepos = $inject(ProjectRepositoryService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly gitRepos = $inject(GitRepositoryService);
  protected readonly hostJobsPort = $inject(HostJobs);
  protected readonly git = $inject(GitBackend);
  protected readonly audits = $inject(BuildAudits);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly loreJson = $inject(LoreJsonService);

  constructor() {
    this.jobSessions.registerCiRunResolver((jobIds) =>
      this.ciRunTargetsForJobs(jobIds),
    );
  }

  /**
   * Maps `kind: "ci"` `host_jobs.id` values to their `Code > CI > Run` target
   * so `/jobs/:jobId` redirects and job links open CI runs directly (#E236,
   * #Q5600).
   */
  public async ciRunTargetsForJobs(
    hostJobIds: string[],
  ): Promise<Map<string, JobCiRunTarget>> {
    const out = new Map<string, JobCiRunTarget>();
    const unique = [...new Set(hostJobIds.filter(Boolean))];
    if (unique.length === 0) return out;
    const ciJobRows = await this.ciJobs.findMany({
      where: { hostJobId: { inArray: unique } },
    });
    if (ciJobRows.length === 0) return out;
    const runIds = [...new Set(ciJobRows.map((row) => row.runId))];
    const runRows = await this.runs.findMany({
      where: { id: { inArray: runIds } },
    });
    const runById = new Map(runRows.map((row) => [row.id, row]));
    for (const ciJob of ciJobRows) {
      if (!ciJob.hostJobId) continue;
      const run = runById.get(ciJob.runId);
      if (!run) continue;
      out.set(ciJob.hostJobId, { runId: run.id });
    }
    return out;
  }

  /**
   * Per-repository sequential run counter (`#1`, `#2`, ...) keyed by
   * `String(repository.id)` (#Q5507).
   */
  protected codeCiRunNumber = $sequence();

  // ---- reads -------------------------------------------------------------

  public async listRuns(
    projectId: number,
    filters: CiRunFilters & { limit?: number } = {},
  ): Promise<CiRunSummary[]> {
    const repo = await this.requireRepo(projectId);
    const rows = await this.runs.findMany({
      where: this.runsWhere(projectId, repo.id, filters),
      orderBy: [{ column: "runNumber", direction: "desc" }],
      limit: Math.min(filters.limit ?? 50, 100),
    });
    return this.toSummaries(projectId, rows);
  }

  /**
   * One page of a project's runs and how many the filters match (#Q6129), for
   * a table that reaches the oldest one. `page` counts from 0.
   */
  public async pageRuns(
    projectId: number,
    filters: CiRunFilters & {
      page: number;
      limit?: number;
      sort?: CiRunSort;
    },
  ): Promise<{ runs: CiRunSummary[]; total: number }> {
    const repo = await this.requireRepo(projectId);
    const where = this.runsWhere(projectId, repo.id, filters);
    const limit = Math.min(filters.limit ?? 50, 100);
    const sort = filters.sort ?? "-runNumber";
    const direction = sort.startsWith("-") ? "desc" : "asc";
    const column = sort.replace(/^-/, "") as "runNumber" | "pipelineName";
    const [rows, total] = await Promise.all([
      this.runs.findMany({
        where,
        orderBy: [
          { column, direction },
          // Runs of one pipeline share its name: newest first among them.
          ...(column === "runNumber"
            ? []
            : [{ column: "runNumber" as const, direction: "desc" as const }]),
        ],
        limit,
        offset: filters.page * limit,
      }),
      this.runs.count(where),
    ]);
    return { runs: await this.toSummaries(projectId, rows), total };
  }

  protected runsWhere(
    projectId: number,
    repositoryId: number,
    filters: CiRunFilters,
  ): PgQueryWhereOrSQL<typeof codeCiRuns.schema> {
    const search = filters.search?.trim();
    const number = search && /^#?(\d{1,9})$/.exec(search)?.[1];
    return {
      projectId: { eq: projectId },
      repositoryId: { eq: repositoryId },
      ...(filters.pipelineSlug
        ? { pipelineSlug: { eq: filters.pipelineSlug } }
        : {}),
      ...(filters.ref ? { ref: { eq: filters.ref } } : {}),
      ...(filters.event ? { event: { eq: filters.event } } : {}),
      ...(filters.status?.length
        ? { status: { inArray: filters.status } }
        : {}),
      ...(search
        ? {
            or: [
              { ref: { contains: search } },
              { pipelineName: { contains: search } },
              { sha: { startsWith: search.toLowerCase() } },
              ...(number ? [{ runNumber: { eq: Number(number) } }] : []),
            ],
          }
        : {}),
    };
  }

  protected async toSummaries(
    projectId: number,
    rows: CodeCiRunRow[],
  ): Promise<CiRunSummary[]> {
    const waiting = rows.filter(
      (row) => row.status === "queued" && !row.parentJobId,
    );
    const [runners, waitingJobs] =
      waiting.length > 0
        ? await Promise.all([
            this.pools.runnersOf(projectId),
            this.ciJobs.findMany({
              where: { runId: { inArray: waiting.map((row) => row.id) } },
              orderBy: CiJobOrder.BY_INSERTION,
            }),
          ])
        : [[], []];
    return rows.map((row) =>
      this.toSummary(
        row,
        row.status === "queued"
          ? row.parentJobId
            ? "Waiting on parent job slot."
            : this.runWaitReason(
                row,
                waitingJobs.filter((job) => job.runId === row.id),
                runners,
              )
          : null,
      ),
    );
  }

  /**
   * What a standalone run none of whose jobs started waits for: nothing when
   * one of its ready jobs can start now, else what the first of them waits
   * for (#Q6725).
   */
  protected runWaitReason(
    row: CodeCiRunRow,
    jobs: CodeCiJobRow[],
    runners: CiRunner[],
  ): string | null {
    const reasons = this.readyJobs(jobs).map((it) =>
      CiRunnerPoolService.waitReason(runners, row.snapshot[it.jobKey], it.id),
    );
    return reasons.includes(null) ? null : (reasons[0] ?? null);
  }

  /**
   * The jobs of a run that wait for a machine and for no other job.
   */
  protected readyJobs(jobs: CodeCiJobRow[]): CodeCiJobRow[] {
    return jobs.filter(
      (it) =>
        it.status === "queued" &&
        CiSchedulerService.dependenciesSatisfied(it, jobs),
    );
  }

  public async getRun(projectId: number, runRef: string): Promise<CiRunDetail> {
    const repo = await this.requireRepo(projectId);
    const row = await this.resolveRunRow(projectId, repo.id, runRef);
    return this.toDetail(row);
  }

  /**
   * A run's status alone, for a caller waiting on it (#Q6061): one narrow
   * statement, where {@link getRun} makes four. `undefined` once the run is
   * gone.
   */
  public async getRunStatus(runId: string): Promise<CiRunStatus | undefined> {
    const [row] = await this.runs.findMany({
      where: { id: { eq: runId } },
      columns: ["status"],
      limit: 1,
    });
    return row?.status;
  }

  public async getJobLogs(
    projectId: number,
    jobId: string,
    after?: { stdout?: number; stderr?: number },
  ): Promise<{
    job: CiJob;
    stdout: string;
    stderr: string;
    next: { stdout: number; stderr: number };
  }> {
    const repo = await this.requireRepo(projectId);
    const ciJob = await this.ciJobs.findOne({ where: { id: { eq: jobId } } });
    if (!ciJob) {
      throw new NotFoundError(`CI job "${jobId}" not found`);
    }
    const run = await this.runs.findOne({
      where: {
        id: { eq: ciJob.runId },
        projectId: { eq: projectId },
        repositoryId: { eq: repo.id },
      },
    });
    if (!run) {
      throw new NotFoundError(`CI job "${jobId}" not found`);
    }
    const machineSlug = ciJob.machineId
      ? ((await this.machineRepo.findById(ciJob.machineId))?.slug ?? null)
      : null;
    if (!ciJob.hostJobId) {
      return {
        job: this.toJob(ciJob, machineSlug),
        stdout: "",
        stderr: "",
        next: { stdout: after?.stdout ?? 0, stderr: after?.stderr ?? 0 },
      };
    }
    const log = await this.hostJobsPort.readLog(ciJob.hostJobId, after);
    return {
      job: this.toJob(ciJob, machineSlug),
      ...log,
    };
  }

  // ---- triggers ----------------------------------------------------------

  /**
   * Called by `CodePushRecorder` after accepted `git-receive-pack` updates.
   */
  public async onPush(
    repo: CodeRepository,
    commands: GitRefCommand[],
    user?: UserAccountToken,
    imported = false,
  ): Promise<CodeCiRunRow[]> {
    if (imported) return [];
    const created: CodeCiRunRow[] = await this.onLandingPush(
      repo,
      commands,
      user,
    );
    const enabled = await this.pipelineService.listEnabledForRepository(
      repo.id,
    );
    if (enabled.length === 0) {
      if (created.length > 0) await this.scheduler.scheduleSoon(repo.projectId);
      return created;
    }

    for (const cmd of commands) {
      if (cmd.newId === GitReceivePack.ZERO) continue;
      if (cmd.ref.startsWith("refs/heads/")) {
        const branch = cmd.ref.slice("refs/heads/".length);
        const changedPaths = await this.matcher.changedPathsForPush(
          repo.backendRef,
          cmd.oldId,
          cmd.newId,
        );
        for (const pipeline of enabled) {
          if (
            !this.matcher.matchesPush(pipeline.triggers, branch, changedPaths)
          ) {
            continue;
          }
          const run = await this.enqueueRun({
            repo,
            pipeline,
            event: "push",
            ref: branch,
            sha: cmd.newId,
            triggeredBy: user?.id,
          });
          created.push(run);
        }
      } else if (cmd.ref.startsWith("refs/tags/")) {
        const tag = cmd.ref.slice("refs/tags/".length);
        for (const pipeline of enabled) {
          if (!this.matcher.matchesTag(pipeline.triggers, tag)) continue;
          const run = await this.enqueueRun({
            repo,
            pipeline,
            event: "tag",
            ref: tag,
            sha: cmd.newId,
            triggeredBy: user?.id,
          });
          created.push(run);
        }
      }
    }

    if (created.length > 0) {
      await this.scheduler.scheduleSoon(repo.projectId);
    }
    return created;
  }

  /**
   * The built-in Verify check on every push to `lore/land` (#Q5851), when
   * the project has a `verify` command. A sha already verified,
   * or being verified, is not run twice.
   */
  protected async onLandingPush(
    repo: CodeRepository,
    commands: GitRefCommand[],
    user?: UserAccountToken,
  ): Promise<CodeCiRunRow[]> {
    const landing = commands.find(
      (cmd) =>
        cmd.ref === `refs/heads/${CiOrchestratorService.LANDING_BRANCH}` &&
        cmd.newId !== GitReceivePack.ZERO,
    );
    if (!landing) return [];
    const pipeline = CiOrchestratorService.builtinVerify(
      await this.loreJson.forRepository(repo, landing.newId),
    );
    if (!pipeline) return [];
    const existing = await this.builtinRunOf(repo, landing.newId);
    if (existing) return [];
    return [
      await this.enqueueRun({
        repo,
        pipeline,
        event: "push",
        ref: CiOrchestratorService.LANDING_BRANCH,
        sha: landing.newId,
        triggeredBy: user?.id,
      }),
    ];
  }

  /**
   * A built-in Verify run of `sha` that is queued, running or green.
   */
  protected async builtinRunOf(
    repo: CodeRepository,
    sha: string,
    parentless = false,
  ): Promise<CodeCiRunRow | undefined> {
    const rows = await this.runs.findMany({
      where: {
        repositoryId: { eq: repo.id },
        pipelineSlug: { eq: CiOrchestratorService.VERIFY_SLUG },
        sha: { eq: sha },
        status: { inArray: ["queued", "running", "succeeded"] },
        ...(parentless ? { parentJobId: { isNull: true } } : {}),
      },
    });
    return rows.find((row) => CiOrchestratorService.isBuiltinVerify(row));
  }

  /**
   * Starts every enabled pipeline whose `schedule` trigger is due at `now`,
   * and answers the runs it started (#Q6613).
   *
   * A due pipeline is claimed by moving it to its next time, so two ticks
   * never start it twice, and one due while Lore was down starts once. It
   * moves on whatever happens then: Build off, an empty repository or no new
   * commit loses that run, never the next.
   */
  public async runDue(now: string): Promise<CodeCiRunRow[]> {
    const due = await this.pipelines.findMany({
      where: { enabled: { eq: true }, nextRunAt: { lte: now } },
      orderBy: [{ column: "nextRunAt", direction: "asc" }],
      limit: CiOrchestratorService.DUE_LIMIT,
    });
    const started: CodeCiRunRow[] = [];
    for (const pipeline of due) {
      try {
        const run = await this.runScheduled(pipeline, now);
        if (run) started.push(run);
      } catch (error) {
        this.log.warn("A scheduled pipeline could not be started", {
          projectId: pipeline.projectId,
          pipeline: pipeline.slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    for (const projectId of new Set(started.map((run) => run.projectId))) {
      await this.scheduler.schedule(projectId);
    }
    return started;
  }

  protected async runScheduled(
    pipeline: CodeCiPipelineRow,
    now: string,
  ): Promise<CodeCiRunRow | undefined> {
    const trigger = pipeline.triggers.schedule;
    const claimed = await this.pipelines.updateMany(
      {
        id: { eq: pipeline.id },
        nextRunAt: { eq: pipeline.nextRunAt as string },
      },
      {
        nextRunAt: trigger
          ? this.schedule.nextRunAfter(trigger.cron, Date.parse(now))
          : null,
      },
    );
    if (!trigger || claimed.length === 0) return undefined;
    // An archived project is read-only: nobody could stop its schedule.
    const project = await this.projects.findById(pipeline.projectId);
    if (!project || project.archivedAt) return undefined;
    if (
      !(await this.projectSecurity.hasCapabilityOrRefresh(
        pipeline.projectId,
        "build",
      ))
    ) {
      return undefined;
    }
    const repo = await this.repositories.findById(pipeline.repositoryId);
    if (!repo) return undefined;
    const ref = repo.defaultBranch;
    const sha = await this.resolveRefToSha(repo.backendRef, ref);
    if (trigger.skipUnchanged) {
      // A rerun repeats an old commit: it says nothing of the last night.
      const [last] = await this.runs.findMany({
        where: {
          pipelineId: { eq: pipeline.id },
          event: { eq: "schedule" },
          rerunOfRunId: { isNull: true },
        },
        orderBy: [{ column: "runNumber", direction: "desc" }],
        columns: ["sha"],
        limit: 1,
      });
      if (last?.sha === sha) return undefined;
    }
    return this.enqueueRun({ repo, pipeline, event: "schedule", ref, sha });
  }

  /**
   * A pipeline by slug; `verify` is the built-in Verify check whenever the
   * project has a `verify` command. `at` is what it is to run on.
   */
  protected async pipelineOrBuiltin(
    projectId: number,
    repo: CodeRepository,
    slug: string,
    at: string,
  ): Promise<CodeCiPipelineRow | BuiltinPipeline | undefined> {
    // With a `verify` command, `verify` is the built-in check, even
    // where a pipeline of that slug exists (the former `alepha-verify`
    // preset made one): its status is the one the default branch reads.
    if (slug === CiOrchestratorService.VERIFY_SLUG) {
      const builtin = CiOrchestratorService.builtinVerify(
        await this.loreJson.forRepository(repo, at),
      );
      if (builtin) return builtin;
    }
    const pipeline = await this.pipelines.findOne({
      where: {
        projectId: { eq: projectId },
        repositoryId: { eq: repo.id },
        slug: { eq: slug },
      },
    });
    return pipeline ?? undefined;
  }

  /**
   * Child CI run invoked by an active `ak_lorejob_*` `write`-lane job via
   * `ci_run` (#Q5507, #Q5509):
   * - Strictly limited to enabled pipelines declaring a `pull_request` trigger
   *   on the parent job's own non-default branch (never `defaultBranch`).
   * - Reuses an already `succeeded` or `running` `(pipeline, sha)` run, or
   *   promotes/adopts a `queued` standalone run onto `parentJobId`, or creates
   *   a new child run pinned to the parent's machine.
   */
  public async runChild(input: {
    projectId: number;
    pipelineSlug: string;
    ref: string;
    sha?: string;
    parentJobId: string;
    user?: UserAccountToken;
  }): Promise<CiRunDetail> {
    const repo = await this.requireRepo(input.projectId, input.user);
    if (input.ref === repo.defaultBranch) {
      throw new ForbiddenError(
        `Child CI runs cannot target the default branch "${repo.defaultBranch}"`,
      );
    }
    const parent = await this.hostJobRepo.findOne({
      where: { id: { eq: input.parentJobId } },
    });
    if (
      !parent ||
      parent.projectId !== input.projectId ||
      parent.status !== "running" ||
      !parent.machineId ||
      !parent.commandId
    ) {
      throw new ForbiddenError(
        "ci_run requires an actively running write-lane parent job",
      );
    }
    if (parent.parentJobId) {
      throw new ForbiddenError("Nested child CI runs are not permitted");
    }
    const parentMachine = await this.machineRepo.findById(parent.machineId);
    if (!CiSchedulerService.supportsCi(parentMachine?.version)) {
      throw new BadRequestError(
        `Machine "${parentMachine?.slug ?? parent.machineId}" runs Bay ${parentMachine?.version ?? "unknown"}, which does not support CI (requires >= ${CiSchedulerService.MIN_BAY_CI_VERSION})`,
      );
    }
    const pipeline = await this.pipelineOrBuiltin(
      input.projectId,
      repo,
      input.pipelineSlug,
      input.sha ?? input.ref,
    );
    if (!pipeline || ("enabled" in pipeline && !pipeline.enabled)) {
      throw new NotFoundError(
        `Enabled CI pipeline "${input.pipelineSlug}" not found`,
      );
    }
    if (!pipeline.triggers.pull_request) {
      throw new ForbiddenError(
        `CI pipeline "${input.pipelineSlug}" does not declare a pull_request trigger and cannot be invoked via ci_run`,
      );
    }
    const exclusive = Object.entries(pipeline.jobs).find(
      ([, it]) => it.exclusive,
    );
    if (exclusive) {
      throw new BadRequestError(
        `Job "${exclusive[0]}" of pipeline "${pipeline.slug}" is exclusive: it waits for every other job changing code on its machine to end, and a run started by a job takes that job's slot, so it would wait for its own parent`,
      );
    }

    const sha =
      input.sha ?? (await this.resolveRefToSha(repo.backendRef, input.ref));

    // 1. Reuse if identical (pipeline, sha) already succeeded or is running.
    const existingActive = (
      await this.runs.findMany({
        where: {
          repositoryId: { eq: repo.id },
          pipelineSlug: { eq: pipeline.slug },
          sha: { eq: sha },
          status: { inArray: ["running", "succeeded"] },
        },
      })
    ).find((row) => this.samePipeline(row, pipeline));
    if (existingActive) {
      return this.toDetail(await this.startedBy(existingActive, parent.id));
    }

    // It stays on its parent's machine, whatever its jobs ask for (#Q6725).
    const asks = Object.values(pipeline.jobs).some(
      (it) => it.machine || it.docker || it.services,
    );
    const host = asks
      ? (await this.pools.runnersOf(input.projectId)).find(
          (it) => it.id === parent.machineId,
        )
      : undefined;
    for (const [key, job] of host ? Object.entries(pipeline.jobs) : []) {
      const misfit = CiRunnerPoolService.misfit(job, host!);
      if (!misfit) continue;
      throw new BadRequestError(
        job.machine && job.machine !== host!.slug
          ? `Job "${key}" of pipeline "${pipeline.slug}" runs on machine "${job.machine}" only, and a run started by a job stays on that job's machine, "${host!.slug}"`
          : `Job "${key}" of pipeline "${pipeline.slug}" cannot run on machine "${host!.slug}", where a run started by this job stays: ${misfit}`,
      );
    }

    // 2. Promote/adopt an identical queued standalone run to avoid duplicates & deadlock.
    const existingQueued = (
      await this.runs.findMany({
        where: {
          repositoryId: { eq: repo.id },
          pipelineSlug: { eq: pipeline.slug },
          sha: { eq: sha },
          status: { eq: "queued" },
          parentJobId: { isNull: true },
        },
      })
    ).find((row) => this.samePipeline(row, pipeline));
    if (existingQueued) {
      const promoted = await this.runs.updateById(existingQueued.id, {
        parentJobId: parent.id,
        startedByJobId: parent.id,
      });
      await this.scheduler.schedule(input.projectId);
      return this.toDetail(promoted);
    }

    // 3. Create a new child run and dispatch immediately under the parent's write slot.
    const run = await this.enqueueRun({
      repo,
      pipeline,
      event: "child",
      ref: input.ref,
      sha,
      parentJobId: parent.id,
      startedByJobId: parent.id,
      triggeredBy: input.user?.id,
    });
    await this.scheduler.schedule(input.projectId);
    return this.toDetail(await this.runs.getById(run.id));
  }

  /**
   * Manual dispatch (`ci:run`, audited, #Q5507). A prompt's run starts the
   * one pipeline its prompt names, on the default branch, its args filling
   * the inputs of the same name (#Q6102, {@link promptInputs}).
   */
  public async dispatch(
    projectId: number,
    pipelineSlug: string,
    body: CiDispatch,
    user?: UserAccountToken,
  ): Promise<CiRunDetail> {
    const grant = await this.promptGrant(user, pipelineSlug);
    const repo = await this.requireRepo(projectId, user);
    const pipeline = await this.pipelineOrBuiltin(
      projectId,
      repo,
      pipelineSlug,
      body.ref?.trim() || repo.defaultBranch,
    );
    if (!pipeline) {
      throw new NotFoundError(`CI pipeline "${pipelineSlug}" not found`);
    }
    if ("enabled" in pipeline && !pipeline.enabled) {
      throw new BadRequestError(`CI pipeline "${pipelineSlug}" is disabled`);
    }
    if (!("id" in pipeline) && !pipeline.triggers.dispatch) {
      // The built-in check is dispatched by a member at will.
    } else if (!pipeline.triggers.dispatch) {
      throw new BadRequestError(
        `CI pipeline "${pipelineSlug}" does not allow manual dispatch`,
      );
    }

    const validatedInputs = this.validateDispatchInputs(
      pipeline.triggers.dispatch?.inputs,
      grant
        ? this.promptInputs(
            pipeline.slug,
            grant,
            pipeline.triggers.dispatch?.inputs,
            body.inputs,
          )
        : body.inputs,
    );
    const ref = body.ref?.trim() || repo.defaultBranch;
    if (grant && ref !== repo.defaultBranch) {
      throw new ForbiddenError(
        `A prompt's run starts a pipeline on ${repo.defaultBranch} only`,
      );
    }
    const sha = await this.resolveRefToSha(repo.backendRef, ref);

    const run = await this.enqueueRun({
      repo,
      pipeline,
      event: "dispatch",
      ref,
      sha,
      inputs: validatedInputs,
      startedByJobId: await this.callingJob(user),
      triggeredBy: user?.id,
    });
    await this.audits.ci.logSuccess("dispatch", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "ci",
      resourceId: `${pipeline.slug}#${run.runNumber}`,
      metadata: {
        pipelineSlug: pipeline.slug,
        runId: run.id,
        runNumber: run.runNumber,
        ref,
      },
    });
    await this.scheduler.schedule(projectId);
    return this.toDetail(await this.runs.getById(run.id));
  }

  /**
   * Cancels a CI run and all its queued/running jobs (`ci:run`, audited). A run
   * that already ended is answered as it stands: nothing is written and nothing
   * is audited (#Q6417).
   */
  public async cancel(
    projectId: number,
    runRef: string,
    user?: UserAccountToken,
  ): Promise<CiRunDetail> {
    await this.refuseNonChatJobKey(user, "ci_cancel");
    const repo = await this.requireRepo(projectId, user);
    const run = await this.resolveRunRow(projectId, repo.id, runRef);
    const cancelled = await this.cancelRunInternal(repo, run, user?.id);
    if (cancelled) {
      await this.audits.ci.logSuccess("cancel", {
        ...auditActor(user),
        ...auditScope(projectId),
        resourceType: "ci",
        resourceId: `${run.pipelineSlug}#${run.runNumber}`,
        metadata: { runId: run.id, runNumber: run.runNumber },
      });
    }
    return this.toDetail(await this.runs.getById(run.id));
  }

  /**
   * Reruns a CI run (all jobs fresh, or only failed/timed_out/cancelled/skipped
   * jobs when `failedOnly: true` on a new `code_ci_runs` row with
   * `rerunOfRunId`, keeping historical runs immutable, #Q5507).
   */
  public async rerun(
    projectId: number,
    runRef: string,
    options: { failedOnly?: boolean } = {},
    user?: UserAccountToken,
  ): Promise<CiRunDetail> {
    await this.refuseNonChatJobKey(user, "ci_rerun");
    const repo = await this.requireRepo(projectId, user);
    const original = await this.resolveRunRow(projectId, repo.id, runRef);
    const originalJobs = await this.ciJobs.findMany({
      where: { runId: { eq: original.id } },
      orderBy: CiJobOrder.BY_INSERTION,
    });
    const snapshot = CiJobOrder.restore(
      original.snapshot,
      originalJobs.map((job) => job.jobKey),
    );

    const startedByJobId = await this.callingJob(user);
    const runNumber = await this.codeCiRunNumber.next(String(repo.id));
    const originalByKey = new Map(originalJobs.map((j) => [j.jobKey, j]));
    const { newRun, createdJobs } = await this.database.transactional(
      async () => {
        const createdRun = await this.runs.create({
          projectId,
          repositoryId: repo.id,
          ...(original.pipelineId ? { pipelineId: original.pipelineId } : {}),
          runNumber,
          rerunOfRunId: original.id,
          pipelineSlug: original.pipelineSlug,
          pipelineName: original.pipelineName,
          event: original.event === "child" ? "dispatch" : original.event,
          ref: original.ref,
          sha: original.sha,
          ...(original.pullRequestNumber
            ? { pullRequestNumber: original.pullRequestNumber }
            : {}),
          ...(original.inputs ? { inputs: original.inputs } : {}),
          snapshot,
          status: "queued",
          ...(startedByJobId ? { startedByJobId } : {}),
          ...(user?.id ? { triggeredBy: user.id } : {}),
        });

        const jobPayloads = Object.entries(snapshot).map(([jobKey, jobDef]) => {
          const prev = originalByKey.get(jobKey);
          if (options.failedOnly && prev && prev.status === "succeeded") {
            // Intentionally omit `hostJobId` so `ciRunTargetsForJobs` never
            // sees duplicate `hostJobId` rows across runs (#Q5728).
            return {
              runId: createdRun.id,
              jobKey,
              name: jobDef.name ?? jobKey,
              ...(jobDef.needs?.length ? { needs: jobDef.needs } : {}),
              status: "succeeded" as const,
              ...(prev.machineId ? { machineId: prev.machineId } : {}),
              ...(prev.startedAt ? { startedAt: prev.startedAt } : {}),
              ...(prev.endedAt ? { endedAt: prev.endedAt } : {}),
              ...(prev.exitCode !== undefined
                ? { exitCode: prev.exitCode }
                : {}),
              ...(prev.stepsSummary ? { stepsSummary: prev.stepsSummary } : {}),
            };
          }
          return {
            runId: createdRun.id,
            jobKey,
            name: jobDef.name ?? jobKey,
            ...(jobDef.needs?.length ? { needs: jobDef.needs } : {}),
            status: "queued" as const,
            ...(jobDef.exclusive ? { exclusive: true } : {}),
          };
        });
        const jobs =
          jobPayloads.length > 0
            ? await this.ciJobs.createMany(jobPayloads)
            : [];

        if (jobs.length > 0 && jobs.every((j) => j.status === "succeeded")) {
          const now = new Date(this.dt.nowMillis()).toISOString();
          await this.runs.updateById(createdRun.id, {
            status: "succeeded",
            startedAt: now,
            endedAt: now,
          });
        }
        return { newRun: createdRun, createdJobs: jobs };
      },
    );

    await this.syncAllJobStatuses(repo, newRun, createdJobs);
    await this.audits.ci.logSuccess("rerun", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "ci",
      resourceId: `${newRun.pipelineSlug}#${newRun.runNumber}`,
      metadata: {
        runId: newRun.id,
        runNumber: newRun.runNumber,
        rerunOfRunId: original.id,
        failedOnly: Boolean(options.failedOnly),
      },
    });
    await this.scheduler.schedule(projectId);
    return this.toDetail(await this.runs.getById(newRun.id));
  }

  // ---- completion & DAG progression --------------------------------------

  public async cancelChildRunsOfParent(parentJobId: string): Promise<void> {
    const childRuns = await this.runs.findMany({
      where: {
        parentJobId: { eq: parentJobId },
        status: { inArray: ["queued", "running"] },
      },
    });
    for (const run of childRuns) {
      const repo = await this.repositories.findById(run.repositoryId);
      if (!repo) continue;
      await this.cancelRunInternal(repo, run);
    }
  }

  /**
   * Cancels the jobs an ended run left active, for the sweep: the run keeps
   * its own status and end time (#Q6417).
   */
  public async cancelLeftoverJobs(runId: string): Promise<void> {
    const run = await this.runs.findById(runId);
    if (!run || !CI_RUN_TERMINAL.includes(run.status)) return;
    const repo = await this.repositories.findById(run.repositoryId);
    if (!repo) return;
    await this.cancelActiveJobs(repo, run);
  }

  public async onHostJobEnded(
    hostJob: HostJobSummary,
    ciSteps?: MachineJobCiStep[],
  ): Promise<void> {
    const ciJob =
      hostJob.subjectType === "ci_job" && hostJob.subjectId
        ? await this.ciJobs.findById(hostJob.subjectId)
        : await this.ciJobs.findOne({
            where: { hostJobId: { eq: hostJob.id } },
          });
    if (!ciJob) return;
    if (ciJob.hostJobId !== hostJob.id) return;
    if (CI_JOB_TERMINAL.includes(ciJob.status)) return;

    const status: CiJobStatus =
      hostJob.status === "succeeded"
        ? "succeeded"
        : hostJob.status === "timed_out"
          ? "timed_out"
          : hostJob.status === "cancelled"
            ? "cancelled"
            : "failed";
    const now = hostJob.endedAt ?? new Date(this.dt.nowMillis()).toISOString();

    const updatedIds = await this.ciJobs.updateMany(
      {
        id: { eq: ciJob.id },
        hostJobId: { eq: hostJob.id },
        status: { inArray: ["queued", "running"] },
      },
      {
        status,
        endedAt: now,
        ...(hostJob.exitCode !== undefined
          ? { exitCode: hostJob.exitCode }
          : {}),
        ...(ciSteps ? { stepsSummary: ciSteps } : {}),
      },
    );
    if (updatedIds.length === 0) return;
    const updatedJob = await this.ciJobs.getById(ciJob.id);

    const run = await this.runs.findById(ciJob.runId);
    if (!run) return;
    const repo = await this.repositories.findById(run.repositoryId);
    if (!repo) return;

    await this.settleJob(repo, run, updatedJob, now);
  }

  /**
   * Ends the exclusive jobs of a line that waited past its limit (#Q6816):
   * all of them, since they wait for the same write jobs, and the next one
   * would keep the machine for as long again.
   */
  public async giveUpExclusive(
    line: CiExclusiveJob[],
    slug: string,
  ): Promise<void> {
    const now = new Date(this.dt.nowMillis()).toISOString();
    const reason = `Given up: other jobs changing code still ran on ${slug} after ${CiExclusiveLine.LIMIT_HOURS} hours, and an exclusive job starts once they have ended. The machine takes new jobs again.`;
    for (const { ciJob, run } of line) {
      const ended = await this.ciJobs.updateMany(
        { id: { eq: ciJob.id }, status: { eq: "queued" } },
        {
          status: "timed_out",
          endedAt: now,
          reason,
          waitingSince: null as never,
        },
      );
      if (ended.length === 0) continue;
      this.log.warn("An exclusive CI job was given up", {
        ciJobId: ciJob.id,
        runId: run.id,
        machine: slug,
      });
      const repo = await this.repositories.findById(run.repositoryId);
      if (!repo) continue;
      await this.settleJob(
        repo,
        run,
        await this.ciJobs.getById(ciJob.id),
        now,
      ).catch((error) =>
        this.log.warn("Could not end the run of a given up CI job", {
          ciJobId: ciJob.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  /**
   * What follows the end of one job: its status on the commit, the jobs that
   * needed it, and the end of the run when it was the last.
   */
  protected async settleJob(
    repo: CodeRepository,
    run: CodeCiRunRow,
    job: CodeCiJobRow,
    now: string,
  ): Promise<void> {
    await this.syncJobStatus(repo, run, job);

    // Propagate failures/cancellations to downstream dependent jobs -> skipped.
    const allJobs = await this.ciJobs.findMany({
      where: { runId: { eq: run.id } },
    });
    const latestJobs = await this.skipBlockedDownstream(
      repo,
      run,
      allJobs,
      now,
    );
    await this.finishRun(repo, run, latestJobs, now);
  }

  // ---- helpers -----------------------------------------------------------

  protected async enqueueRun(input: {
    repo: CodeRepository;
    pipeline: CodeCiPipelineRow | BuiltinPipeline;
    event: CiRunEvent;
    ref: string;
    sha: string;
    parentJobId?: string;
    startedByJobId?: string;
    inputs?: Record<string, string | boolean>;
    triggeredBy?: string;
  }): Promise<CodeCiRunRow> {
    const definitions = CiJobOrder.restore(
      input.pipeline.jobs,
      "jobOrder" in input.pipeline ? input.pipeline.jobOrder : undefined,
    );
    const runNumber = await this.codeCiRunNumber.next(String(input.repo.id));
    const { run, createdJobs } = await this.database.transactional(async () => {
      const createdRun = await this.runs.create({
        projectId: input.repo.projectId,
        repositoryId: input.repo.id,
        ...("id" in input.pipeline ? { pipelineId: input.pipeline.id } : {}),
        runNumber,
        pipelineSlug: input.pipeline.slug,
        pipelineName: input.pipeline.name,
        event: input.event,
        ref: input.ref,
        sha: input.sha,
        ...(input.parentJobId ? { parentJobId: input.parentJobId } : {}),
        ...(input.startedByJobId
          ? { startedByJobId: input.startedByJobId }
          : {}),
        ...(input.inputs ? { inputs: input.inputs } : {}),
        snapshot: definitions,
        status: "queued",
        ...(input.triggeredBy ? { triggeredBy: input.triggeredBy } : {}),
      });

      const jobPayloads = Object.entries(definitions).map(
        ([jobKey, jobDef]) => ({
          runId: createdRun.id,
          jobKey,
          name: jobDef.name ?? jobKey,
          ...(jobDef.needs?.length ? { needs: jobDef.needs } : {}),
          status: "queued" as const,
          ...(jobDef.exclusive ? { exclusive: true } : {}),
        }),
      );
      const jobs =
        jobPayloads.length > 0 ? await this.ciJobs.createMany(jobPayloads) : [];
      return { run: createdRun, createdJobs: jobs };
    });

    if (input.event === "child" || CiOrchestratorService.isBuiltinVerify(run)) {
      await this.syncAllJobStatuses(input.repo, run, createdJobs);
    }
    return run;
  }

  /**
   * Ends the run once every one of its jobs ended, with the status those jobs
   * give it. Written only over a run still active, so the callers can race.
   */
  protected async finishRun(
    repo: CodeRepository,
    run: CodeCiRunRow,
    jobs: CodeCiJobRow[],
    now: string,
  ): Promise<void> {
    if (!jobs.every((j) => CI_JOB_TERMINAL.includes(j.status))) return;
    const hasFailed = jobs.some(
      (j) => j.status === "failed" || j.status === "timed_out",
    );
    const hasTimedOut = jobs.some((j) => j.status === "timed_out");
    const hasCancelled = jobs.some((j) => j.status === "cancelled");
    const runStatus: CiRunStatus = hasFailed
      ? "failed"
      : hasCancelled
        ? "cancelled"
        : "succeeded";
    const finished = await this.runs.updateMany(
      {
        id: { eq: run.id },
        status: { inArray: ["queued", "running"] },
      },
      {
        status: runStatus,
        endedAt: now,
      },
    );

    if (
      finished.length > 0 &&
      runStatus === "failed" &&
      run.event === "push" &&
      run.ref === repo.defaultBranch
    ) {
      await this.notifyDefaultBranchFailure(repo, run, hasTimedOut);
    }
  }

  /**
   * Cancels an active run, and answers whether it did. A run whose last job
   * ended on its own before the cancel could claim one takes the result of its
   * jobs instead (#Q6417).
   */
  protected async cancelRunInternal(
    repo: CodeRepository,
    run: CodeCiRunRow,
    by?: string,
  ): Promise<boolean> {
    if (CI_RUN_TERMINAL.includes(run.status)) return false;
    const now = new Date(this.dt.nowMillis()).toISOString();
    const cancelled = await this.cancelActiveJobs(repo, run, by);
    if (cancelled === 0) {
      const jobs = await this.ciJobs.findMany({
        where: { runId: { eq: run.id } },
      });
      if (jobs.length > 0) {
        await this.finishRun(repo, run, jobs, now);
        return false;
      }
    }
    const ended = await this.runs.updateMany(
      { id: { eq: run.id }, status: { inArray: ["queued", "running"] } },
      { status: "cancelled", endedAt: now },
    );
    return cancelled > 0 || ended.length > 0;
  }

  /**
   * Claims every job of the run that is still active, then stops what each
   * one runs, and answers how many it cancelled. The claim comes first and
   * carries the status it expects: a job that ends meanwhile keeps its result,
   * and one the scheduler has just started is read after the claim, with the
   * host job to stop. A job claimed before its host job was attached is
   * stopped by `CiSchedulerService.dispatchOne`, whose attach then matches
   * nothing (#Q6417).
   */
  protected async cancelActiveJobs(
    repo: CodeRepository,
    run: CodeCiRunRow,
    by?: string,
  ): Promise<number> {
    const claimed = await this.ciJobs.updateMany(
      {
        runId: { eq: run.id },
        status: { inArray: ["queued", "running"] },
      },
      {
        status: "cancelled",
        endedAt: new Date(this.dt.nowMillis()).toISOString(),
      },
    );
    if (claimed.length === 0) return 0;
    const jobs = await this.ciJobs.findMany({
      where: { id: { inArray: claimed.map(String) } },
    });
    const hostJobIds = jobs.flatMap((job) => job.hostJobId ?? []);
    // Claimed by a dispatch that attached no host job: one may have been
    // started all the same, by a Lore that stopped before the attach.
    const unattached = jobs.filter((job) => job.startedAt && !job.hostJobId);
    if (unattached.length > 0) {
      const started = await this.hostJobRepo.findMany({
        where: {
          subjectType: { eq: "ci_job" },
          subjectId: { inArray: unattached.map((job) => job.id) },
          status: { inArray: ["queued", "running"] },
        },
      });
      hostJobIds.push(...started.map((row) => row.id));
    }
    for (const hostJobId of hostJobIds) {
      if (!this.hostJobsPort.available) break;
      await this.hostJobsPort.cancel(hostJobId, by).catch((error) =>
        this.log.warn("Could not cancel the host job of a cancelled CI job", {
          runId: run.id,
          hostJobId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    await this.syncAllJobStatuses(repo, run, jobs);
    if (jobs.some((job) => job.exclusive)) {
      await this.exclusive
        .reopen(run, jobs)
        .then(() => this.scheduler.schedule())
        .catch((error) =>
          this.log.warn(
            "Could not reopen a cancelled exclusive job's machine",
            {
              runId: run.id,
              error: error instanceof Error ? error.message : String(error),
            },
          ),
        );
    }
    return claimed.length;
  }

  protected async skipBlockedDownstream(
    repo: CodeRepository,
    run: CodeCiRunRow,
    jobs: CodeCiJobRow[],
    now: string,
  ): Promise<CodeCiJobRow[]> {
    const statusByKey = new Map(jobs.map((j) => [j.jobKey, j.status]));
    const newlySkipped: CodeCiJobRow[] = [];
    let changed = true;
    while (changed) {
      changed = false;
      for (const job of jobs) {
        if (statusByKey.get(job.jobKey) !== "queued") continue;
        const needs = job.needs ?? [];
        const blocked = needs.some((dep) => {
          const s = statusByKey.get(dep);
          return (
            s === "failed" ||
            s === "timed_out" ||
            s === "cancelled" ||
            s === "skipped"
          );
        });
        if (blocked) {
          statusByKey.set(job.jobKey, "skipped");
          newlySkipped.push({
            ...job,
            status: "skipped",
            endedAt: now,
          });
          changed = true;
        }
      }
    }
    if (newlySkipped.length === 0) return jobs;

    const skippedIds = await this.ciJobs.updateMany(
      {
        id: { inArray: newlySkipped.map((j) => j.id) },
        status: { eq: "queued" },
      },
      { status: "skipped", endedAt: now },
    );
    const skippedIdSet = new Set(skippedIds);
    const actuallySkipped = newlySkipped.filter((j) => skippedIdSet.has(j.id));
    if (actuallySkipped.length > 0) {
      await this.syncAllJobStatuses(repo, run, actuallySkipped);
    }

    const skippedById = new Map(actuallySkipped.map((j) => [j.id, j]));
    if (actuallySkipped.length < newlySkipped.length) {
      return await this.ciJobs.findMany({ where: { runId: { eq: run.id } } });
    }
    return jobs.map((job) => skippedById.get(job.id) ?? job);
  }

  protected async syncAllJobStatuses(
    repo: CodeRepository,
    run: CodeCiRunRow,
    jobs: CodeCiJobRow[],
  ): Promise<void> {
    if (jobs.length === 0) return;
    const project = await this.projects.findById(run.projectId);
    if (!project) return;
    const projectSlug = project.slug ?? String(project.id);
    if (CiOrchestratorService.isBuiltinVerify(run)) {
      await this.syncVerifyStatus(repo, run, projectSlug);
      return;
    }
    const items = jobs.map((job) => ({
      context: `${run.pipelineName} / ${job.name || job.jobKey}`,
      state: (job.status === "succeeded"
        ? "passing"
        : job.status === "queued" || job.status === "running"
          ? "pending"
          : "failing") as "passing" | "pending" | "failing",
      description: `CI job ${job.status}`,
      targetUrl: `/${projectSlug}/settings/pipelines/runs/${run.id}?job=${job.id}`,
    }));
    await this.commitStatuses
      .setStatuses(repo, run.sha, undefined, items, {
        allowSystem: true,
        projectSlug,
      })
      .catch((error) =>
        this.log.warn("Could not sync CI job commit statuses", {
          runId: run.id,
          jobCount: jobs.length,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  }

  /**
   * The built-in check's one status, from every job of its run (#Q6588):
   * passing once all of them passed, failing as soon as one did not. The
   * default branch opens on it, so no job may write it for itself.
   *
   * Two jobs ending together each read the jobs then write, and the one that
   * read first may write last: the jobs are read again after the write, until
   * they say what was written. A run started after this one on the same commit
   * speaks for it alone.
   */
  protected async syncVerifyStatus(
    repo: CodeRepository,
    run: CodeCiRunRow,
    projectSlug: string,
  ): Promise<void> {
    const later = await this.runs.findMany({
      where: {
        repositoryId: { eq: repo.id },
        pipelineSlug: { eq: CiOrchestratorService.VERIFY_SLUG },
        sha: { eq: run.sha },
        runNumber: { gt: run.runNumber },
      },
    });
    if (later.some((row) => CiOrchestratorService.isBuiltinVerify(row))) return;

    let written: string | undefined;
    for (let round = 0; round < 10; round++) {
      const status = CiOrchestratorService.verifyStatusOf(
        await this.ciJobs.findMany({
          where: { runId: { eq: run.id } },
          orderBy: [{ column: "jobKey", direction: "asc" }],
        }),
      );
      const { job, ...item } = status;
      const said = JSON.stringify([item, job.id]);
      if (said === written) return;
      try {
        await this.commitStatuses.setStatuses(
          repo,
          run.sha,
          undefined,
          [
            {
              context: CiOrchestratorService.VERIFY_CONTEXT,
              ...item,
              targetUrl: `/${projectSlug}/settings/pipelines/runs/${run.id}?job=${job.id}`,
            },
          ],
          { allowSystem: true, projectSlug },
        );
      } catch (error) {
        this.log.warn("Could not sync the verify commit status", {
          runId: run.id,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      written = said;
    }
  }

  /**
   * What the built-in check's jobs say together, and the job to open for it:
   * the one that failed, else one that runs. A skipped job only follows one
   * that failed, so it is named last.
   */
  protected static verifyStatusOf(jobs: CodeCiJobRow[]): {
    state: "passing" | "pending" | "failing";
    description: string;
    job: CodeCiJobRow;
  } {
    const passed = jobs.filter((job) => job.status === "succeeded");
    const bad = jobs.filter(
      (job) =>
        job.status !== "succeeded" &&
        job.status !== "queued" &&
        job.status !== "running",
    );
    const failed = bad.find((job) => job.status !== "skipped") ?? bad[0];
    const state = failed
      ? "failing"
      : passed.length === jobs.length
        ? "passing"
        : "pending";
    const job =
      failed ??
      jobs.find((it) => it.status === "running") ??
      jobs.find((it) => it.status === "queued") ??
      jobs[0]!;
    return {
      state,
      description:
        jobs.length === 1
          ? `CI job ${job.status}`
          : failed
            ? `${failed.name || failed.jobKey} ${failed.status.replace("_", " ")}`
            : `${passed.length} of ${jobs.length} jobs passed`,
      job,
    };
  }

  protected async syncJobStatus(
    repo: CodeRepository,
    run: CodeCiRunRow,
    job: CodeCiJobRow,
  ): Promise<void> {
    await this.syncAllJobStatuses(repo, run, [job]);
  }

  protected async notifyDefaultBranchFailure(
    repo: CodeRepository,
    run: CodeCiRunRow,
    hasTimedOut: boolean,
  ): Promise<void> {
    const connection = await this.projectRepos.latestOf(run.projectId);
    if (!connection || connection.codeProvider !== "lore") return;
    const project = await this.projects.findById(run.projectId);
    if (!project) return;
    const relativeUrl = `/${project.slug}/settings/pipelines/runs/${run.id}`;
    const publicUrl =
      typeof this.alepha.env.PUBLIC_URL === "string"
        ? this.alepha.env.PUBLIC_URL.replace(/\/+$/, "")
        : "";
    await this.pushes
      .notifyWorkflowRun({
        connection,
        id: run.runNumber,
        name: run.pipelineName,
        conclusion: hasTimedOut ? "timed_out" : "failure",
        branch: run.ref,
        url: publicUrl ? `${publicUrl}${relativeUrl}` : relativeUrl,
        headSha: run.sha,
      })
      .catch((error) =>
        this.log.warn("Could not notify workflow_run.failed for CI run", {
          runId: run.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  }

  protected validateDispatchInputs(
    schema:
      | Record<
          string,
          {
            type: "string" | "boolean" | "choice";
            required?: boolean;
            default?: string | boolean;
            options?: string[];
          }
        >
      | undefined,
    provided: Record<string, string | boolean> | undefined,
  ): Record<string, string | boolean> | undefined {
    if (!schema) return undefined;
    const out: Record<string, string | boolean> = {};
    for (const [key, def] of Object.entries(schema)) {
      const raw = provided?.[key] ?? def.default;
      if (raw === undefined) {
        if (def.required) {
          throw new BadRequestError(`Missing required dispatch input "${key}"`);
        }
        continue;
      }
      if (def.type === "boolean") {
        if (typeof raw !== "boolean") {
          throw new BadRequestError(
            `Dispatch input "${key}" must be a boolean`,
          );
        }
        out[key] = raw;
      } else if (def.type === "choice") {
        if (typeof raw !== "string" || !def.options?.includes(raw)) {
          throw new BadRequestError(
            `Dispatch input "${key}" must be one of: ${(def.options ?? []).join(", ")}`,
          );
        }
        out[key] = raw;
      } else {
        if (typeof raw !== "string") {
          throw new BadRequestError(`Dispatch input "${key}" must be a string`);
        }
        out[key] = raw;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  protected async resolveRefToSha(
    backendRef: string,
    ref: string,
  ): Promise<string> {
    if (/^[0-9a-f]{40}$/.test(ref)) {
      const commit = await this.git.commit(backendRef, ref);
      if (commit) return commit.sha;
    }
    const refs = await this.git.refs(backendRef);
    const match =
      refs.find((r) => r.name === `refs/heads/${ref}`) ??
      refs.find((r) => r.name === `refs/tags/${ref}`) ??
      refs.find((r) => r.name === ref);
    if (!match) {
      throw new NotFoundError(`Ref "${ref}" not found in repository`);
    }
    return match.sha;
  }

  protected async resolveRunRow(
    projectId: number,
    repositoryId: number,
    runRef: string,
  ): Promise<CodeCiRunRow> {
    const cleaned = runRef.trim().replace(/^#/, "");
    const asNumber = /^\d+$/.test(cleaned) ? Number(cleaned) : undefined;
    let row: CodeCiRunRow | undefined;
    if (
      asNumber !== undefined &&
      Number.isSafeInteger(asNumber) &&
      asNumber >= 1 &&
      asNumber <= 2_147_483_647
    ) {
      row = await this.runs.findOne({
        where: {
          projectId: { eq: projectId },
          repositoryId: { eq: repositoryId },
          runNumber: { eq: asNumber },
        },
      });
    } else if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        cleaned,
      )
    ) {
      row = await this.runs.findOne({
        where: {
          projectId: { eq: projectId },
          repositoryId: { eq: repositoryId },
          id: { eq: cleaned },
        },
      });
    }
    if (!row) {
      throw new NotFoundError(`CI run "${runRef}" not found`);
    }
    return row;
  }

  /**
   * Whether a run is of this pipeline: the built-in check's runs are told
   * apart from a pipeline's of the same slug.
   */
  protected samePipeline(
    run: CodeCiRunRow,
    pipeline: CodeCiPipelineRow | BuiltinPipeline,
  ): boolean {
    return "id" in pipeline
      ? run.pipelineId === pipeline.id ||
          (!run.pipelineId && !CiOrchestratorService.isBuiltinVerify(run))
      : CiOrchestratorService.isBuiltinVerify(run);
  }

  protected async requireRepo(
    projectId: number,
    user?: UserAccountToken,
  ): Promise<CodeRepository> {
    let repo: CodeRepository | undefined = await this.repositories.findOne({
      where: { projectId: { eq: projectId } },
    });
    if (!repo) {
      const hasBuild = await this.projectSecurity.hasCapabilityOrRefresh(
        projectId,
        "build",
      );
      const key =
        (user
          ? await this.jobKeys.scopeOf(user).catch(() => undefined)
          : undefined) ?? (await this.jobKeys.current().catch(() => undefined));
      if (hasBuild && !key) {
        repo = await this.gitRepos.ensureDefault(projectId, user?.id);
      }
    }
    if (!repo) {
      throw new NotFoundError("This project has no Lore Git repository.");
    }
    return repo;
  }

  /**
   * What an autonomous job's key may dispatch (#Q6102): the pipeline its
   * prompt names, else nothing. Undefined for a member and for a chat's call,
   * which are bounded by the member's rank alone.
   */
  protected async promptGrant(
    user: UserAccountToken | undefined,
    pipelineSlug: string,
  ): Promise<PromptPipelineGrant | undefined> {
    const key =
      (await this.jobKeys.scopeOf(user)) ?? (await this.jobKeys.current());
    if (!key || this.jobKeys.isChatCallTo(key, ["ci_dispatch"])) {
      return undefined;
    }
    const grant = await this.jobKeys.pipelineOf(key);
    if (!grant) {
      throw new ForbiddenError(
        "An autonomous agent job cannot call ci_dispatch unless its prompt names a pipeline: use ci_run for PR verification",
      );
    }
    if (grant.slug !== pipelineSlug) {
      throw new ForbiddenError(
        `This job's prompt starts the pipeline "${grant.slug}" only, not "${pipelineSlug}"`,
      );
    }
    return grant;
  }

  /**
   * A prompt run's inputs (#Q6102): each input named as one of its args is
   * the arg's value, set here and never the agent's to change, so a dry run
   * starts a dry run. An arg whose option needing a confirmation was not
   * taken must be an input: a pipeline that cannot be told is not started.
   */
  protected promptInputs(
    pipelineSlug: string,
    grant: PromptPipelineGrant,
    schema: Record<string, { type: string }> | undefined,
    provided: Record<string, string | boolean> | undefined,
  ): Record<string, string | boolean> {
    for (const name of grant.unconfirmed) {
      if (!schema || !Object.hasOwn(schema, name)) {
        throw new ForbiddenError(
          `The pipeline "${pipelineSlug}" has no "${name}" input, so it cannot be told this run was not confirmed: add the input, or run the prompt with its confirmation`,
        );
      }
    }
    const inputs = { ...provided };
    for (const [name, value] of Object.entries(grant.inputs)) {
      if (!schema || !Object.hasOwn(schema, name)) continue;
      const set =
        schema[name]!.type === "boolean" &&
        (value === "true" || value === "false")
          ? value === "true"
          : value;
      if (inputs[name] !== undefined && inputs[name] !== set) {
        throw new ForbiddenError(
          `The input "${name}" is this run's own, ${value}: it cannot be ${String(inputs[name])}`,
        );
      }
      inputs[name] = set;
    }
    return inputs;
  }

  /**
   * The job key a call holds: the caller's token, then the request's, since a
   * tool call reaches here with the member's session.
   */
  protected async callerKey(
    user: UserAccountToken | undefined,
  ): Promise<JobKey | undefined> {
    return (
      (user
        ? await this.jobKeys.scopeOf(user).catch(() => undefined)
        : undefined) ?? (await this.jobKeys.current().catch(() => undefined))
    );
  }

  /**
   * The agent job a call comes from, when it comes from one (#E266).
   */
  protected async callingJob(
    user: UserAccountToken | undefined,
  ): Promise<string | undefined> {
    return (await this.callerKey(user))?.jobId;
  }

  /**
   * A run nobody's job asked for yet, now a job's: its session shows it.
   */
  protected async startedBy(
    run: CodeCiRunRow,
    jobId: string,
  ): Promise<CodeCiRunRow> {
    if (run.startedByJobId || run.parentJobId) return run;
    return this.runs.updateById(run.id, { startedByJobId: jobId });
  }

  protected async refuseNonChatJobKey(
    user: UserAccountToken | undefined,
    toolName: string,
  ): Promise<void> {
    const key = await this.callerKey(user);
    if (!key) return;
    if (this.jobKeys.isChatCallTo(key, [toolName])) return;
    throw new ForbiddenError(
      `An autonomous agent job cannot call ${toolName}: use ci_run for PR verification`,
    );
  }

  protected toSummary(
    row: CodeCiRunRow,
    queueReason: string | null = null,
  ): CiRunSummary {
    return {
      id: row.id,
      projectId: row.projectId,
      repositoryId: row.repositoryId,
      pipelineId: row.pipelineId ?? null,
      runNumber: row.runNumber,
      rerunOfRunId: row.rerunOfRunId ?? null,
      pipelineSlug: row.pipelineSlug,
      pipelineName: row.pipelineName,
      event: row.event,
      ref: row.ref,
      sha: row.sha,
      pullRequestNumber: row.pullRequestNumber ?? null,
      parentJobId: row.parentJobId ?? null,
      status: row.status,
      ...(queueReason ? { queueReason } : {}),
      startedAt: row.startedAt ?? null,
      endedAt: row.endedAt ?? null,
      triggeredBy: row.triggeredBy ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  protected toJob(
    row: CodeCiJobRow,
    machineSlug: string | null,
    queueReason?: string | null,
  ): CiJob {
    return {
      id: row.id,
      runId: row.runId,
      jobKey: row.jobKey,
      name: row.name,
      needs: row.needs ?? [],
      status: row.status,
      machineId: row.machineId ?? null,
      machineSlug,
      hostJobId: row.hostJobId ?? null,
      ...(queueReason ? { queueReason } : {}),
      ...(row.reason ? { reason: row.reason } : {}),
      startedAt: row.startedAt ?? null,
      endedAt: row.endedAt ?? null,
      exitCode: row.exitCode ?? null,
      stepsSummary: row.stepsSummary ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  protected async toDetail(row: CodeCiRunRow): Promise<CiRunDetail> {
    const jobs = await this.ciJobs.findMany({
      where: { runId: { eq: row.id } },
      orderBy: CiJobOrder.BY_INSERTION,
    });
    const machineIds = [
      ...new Set(jobs.map((j) => j.machineId).filter(Boolean) as string[]),
    ];
    const machineRows = machineIds.length
      ? await this.machineRepo.findMany({
          where: { id: { inArray: machineIds } },
          columns: ["id", "slug"],
        })
      : [];
    const slugById = new Map(machineRows.map((m) => [m.id, m.slug]));
    const ready = row.parentJobId ? [] : this.readyJobs(jobs);
    const runners =
      ready.length > 0 ? await this.pools.runnersOf(row.projectId) : [];
    const waits = new Map(
      ready.map((it) => [
        it.id,
        CiRunnerPoolService.waitReason(runners, row.snapshot[it.jobKey], it.id),
      ]),
    );
    const queueReason =
      row.status === "queued"
        ? row.parentJobId
          ? "Waiting on parent job slot."
          : this.runWaitReason(row, jobs, runners)
        : null;
    return {
      ...this.toSummary(row, queueReason),
      inputs: row.inputs ?? null,
      jobs: jobs.map((j) =>
        this.toJob(
          j,
          j.machineId ? (slugById.get(j.machineId) ?? null) : null,
          waits.get(j.id),
        ),
      ),
    };
  }
}

/**
 * The built-in Verify check's definition: a pipeline with no row.
 */
export type BuiltinPipeline = Pick<
  CodeCiPipelineRow,
  "slug" | "name" | "triggers" | "jobs"
>;

/**
 * The pipeline a prompt's run may start, as its job's key scope holds it.
 */
type PromptPipelineGrant = NonNullable<HostJobKeyScope["pipeline"]>;
