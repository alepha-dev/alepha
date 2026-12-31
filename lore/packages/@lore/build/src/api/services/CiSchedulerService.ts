import {
  HostJobs,
  HostJobSpecService,
  HostJobStateService,
  type HostJobSummary,
  RunKeyService,
} from "@lore/core/api";
import {
  BayUpgrade,
  HOST_JOB_TERMINAL,
  type HostJob,
  hostJobs,
  projects,
} from "@lore/core/schemas";
import { $hook, $inject, Alepha, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import { type CodeCiJobRow, codeCiJobs } from "../entities/codeCiJobs.ts";
import { type CodeCiRunRow, codeCiRuns } from "../entities/codeCiRuns.ts";
import { codeRepositories } from "../entities/codeRepositories.ts";
import { CI_RUN_TERMINAL } from "../schemas/ciRunValues.ts";
import { CiOrchestratorService } from "./CiOrchestratorService.ts";
import { CiSecretService } from "./CiSecretService.ts";
import { LoreGitTokenService } from "./LoreGitTokenService.ts";

/**
 * Pool-aware multi-machine scheduler for Lore CI jobs on Bay's `write` lane
 * (#E231, #Q5507), plus the pull-time `HostJobs.registerSpecBuilder("ci", ...)`
 * builder that resolves `parentCommandId`, mints repo-scoped read-only `lgt_`
 * tokens, and decrypts `code_ci_secrets` without storing plaintext in
 * `host_jobs.input`.
 */
export class CiSchedulerService {
  public static readonly DEFAULT_TIMEOUT_MINUTES = 30;
  public static readonly TOKEN_MARGIN_SECONDS = 300;
  /**
   * How long a running CI job may go without its host job, or its host job may
   * have ended without it, before the sweep takes it for a lost one: longer
   * than a dispatch or the handling of an end takes (#Q6417).
   */
  public static readonly REPAIR_AFTER_SECONDS = 120;
  /**
   * How many running CI jobs one sweep looks at, oldest first.
   */
  public static readonly REPAIR_BATCH = 100;
  /**
   * Minimum Bay release that supports `kind: "ci"` jobs (#Q5505, #Q5679).
   */
  public static readonly MIN_BAY_CI_VERSION = "1.3.0";

  /**
   * Whether a Bay machine reporting `bayVersion` supports `kind: "ci"` jobs
   * (Bay `>= 1.3.0`, post-1.3.0 git-describe builds, or local `"dev"` builds,
   * #Q5679).
   */
  public static supportsCi(bayVersion: string | undefined): boolean {
    if (!bayVersion) return false;
    const cmp = BayUpgrade.compare(
      bayVersion,
      CiSchedulerService.MIN_BAY_CI_VERSION,
    );
    if (cmp !== undefined) return cmp >= 0;
    const base = BayUpgrade.targetOf(bayVersion);
    if (base) {
      return (
        (BayUpgrade.compare(base, CiSchedulerService.MIN_BAY_CI_VERSION) ??
          -1) >= 0
      );
    }
    return bayVersion === "dev";
  }

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly runs = $repository(codeCiRuns);
  protected readonly ciJobs = $repository(codeCiJobs);
  protected readonly repositories = $repository(codeRepositories);
  protected readonly projects = $repository(projects);
  protected readonly hostJobRepo = $repository(hostJobs);
  protected readonly hostJobsPort = $inject(HostJobs);
  protected readonly hostJobState = $inject(HostJobStateService);
  protected readonly secrets = $inject(CiSecretService);
  protected readonly gitTokens = $inject(LoreGitTokenService);
  protected readonly runKeys = $inject(RunKeyService);
  protected readonly git = $inject(GitBackend);
  protected readonly dt = $inject(DateTimeProvider);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.hostJobsPort.registerSpecBuilder("ci", (job, origin) =>
        this.buildCiSpec(job, origin),
      );
      this.hostJobsPort.registerMachineRefusal("ci", (machine) =>
        CiSchedulerService.supportsCi(machine.version ?? undefined)
          ? undefined
          : HostJobSpecService.tooOld(
              machine,
              "CI",
              CiSchedulerService.MIN_BAY_CI_VERSION,
            ),
      );
    },
  });

  protected readonly suppressedBusyCancels = new Set<string>();

  protected readonly onHostJobEnded = $hook({
    on: "host:job:ended",
    handler: async ({ job, ciSteps, neverStarted }) => {
      if (job.kind === "ci") {
        await this.alepha
          .inject(CiOrchestratorService)
          .onHostJobEnded(job, ciSteps)
          .catch((error) =>
            this.log.warn("Could not process ended CI host job", {
              hostJobId: job.id,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      } else if (!neverStarted) {
        // Cancel any child CI runs still queued/running under this ended parent job.
        await this.alepha
          .inject(CiOrchestratorService)
          .cancelChildRunsOfParent(job.id)
          .catch((error) =>
            this.log.warn("Could not cancel child CI runs for ended parent", {
              parentJobId: job.id,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      }
      if (
        HostJobStateService.laneOf(job) === "write" &&
        !this.suppressedBusyCancels.has(job.id)
      ) {
        await this.schedule().catch((error) =>
          this.log.warn("Could not schedule CI jobs after host job ended", {
            projectId: job.projectId,
            machineId: job.machineId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    },
  });

  protected readonly onHostJobBusy = $hook({
    on: "host:job:busy",
    handler: async ({ job }) => {
      if (job.kind === "ci" && !job.parentJobId) {
        const ciJob =
          job.subjectType === "ci_job" && job.subjectId
            ? await this.ciJobs.findById(job.subjectId)
            : await this.ciJobs.findOne({
                where: { hostJobId: { eq: job.id } },
              });
        if (ciJob && ciJob.status === "running" && ciJob.hostJobId === job.id) {
          const reset = await this.ciJobs.updateMany(
            {
              id: { eq: ciJob.id },
              status: { eq: "running" },
              hostJobId: { eq: job.id },
            },
            {
              status: "queued",
              machineId: null as never,
              hostJobId: null as never,
              startedAt: null as never,
            },
          );
          if (reset.length === 0) {
            return;
          }
          this.suppressedBusyCancels.add(job.id);
          try {
            await this.hostJobsPort.cancel(job.id).catch(() => {});
          } finally {
            this.suppressedBusyCancels.delete(job.id);
          }
          await this.schedule(undefined, {
            excludeMachineId: job.machineId,
          }).catch((error) =>
            this.log.warn("Could not reschedule CI job after STEP_BUSY", {
              ciJobId: ciJob.id,
              machineId: job.machineId,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
          return;
        }
      }
      if (HostJobStateService.laneOf(job) === "write") {
        await this.schedule(undefined, {
          excludeMachineId: job.machineId,
        }).catch((error) =>
          this.log.warn("Could not schedule CI jobs after host job busy", {
            hostJobId: job.id,
            machineId: job.machineId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    },
  });

  protected readonly onHostJobMoved = $hook({
    on: "host:job:moved",
    handler: async ({ job }) => {
      if (job.kind !== "ci" || !job.machineId) return;
      if (job.subjectType !== "ci_job" || !job.subjectId) return;
      await this.ciJobs.updateMany(
        {
          id: { eq: job.subjectId },
          status: { eq: "running" },
          // Moved between its start and its attachment to the CI job.
          or: [{ hostJobId: { eq: job.id } }, { hostJobId: { isNull: true } }],
        },
        { machineId: job.machineId },
      );
    },
  });

  protected readonly onMachineHello = $hook({
    on: "machine:hello",
    handler: async () => {
      await this.schedule().catch((error) =>
        this.log.warn("Could not schedule CI jobs on machine:hello", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    },
  });

  protected readonly onMachineInventory = $hook({
    on: "machine:inventory",
    handler: async () => {
      await this.schedule().catch((error) =>
        this.log.warn("Could not schedule CI jobs on machine:inventory", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    },
  });

  protected readonly sweepJob = $job({
    name: "ci.sweep-queued",
    description:
      "Repairs running Lore CI jobs that lost their host job, then schedules the queued ones onto attached machines with free write-lane capacity.",
    cron: "*/2 * * * *",
    handler: async () => {
      await this.repairRunning().catch((error) =>
        this.log.warn("Could not repair running CI jobs", {
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      await this.schedule();
    },
  });

  protected readonly dispatchJob = $job({
    name: "ci.dispatch",
    description:
      "Starts a project's queued Lore CI jobs on its free machines, after a push enqueued them.",
    schema: z.object({ projectId: z.integer() }),
    handler: async ({ payload }) => {
      await this.schedule(payload.projectId);
    },
  });

  /**
   * {@link schedule} outside the caller's request: starting one CI job takes
   * some fifteen queries, which a push has no reason to wait for (#Q6696).
   *
   * Without a key: a push whose key is already in flight would be dropped,
   * and its jobs would wait for the sweep. Two passes at once claim each job
   * once.
   */
  public async scheduleSoon(projectId: number): Promise<void> {
    await this.dispatchJob.push({ projectId });
  }

  /**
   * Builds Bay's `CiJobSpec` at `machineJob` pull time (#Q5507).
   */
  public async buildCiSpec(
    job: HostJobSummary,
    origin: string,
  ): Promise<Record<string, unknown>> {
    const ciJob =
      job.subjectType === "ci_job" && job.subjectId
        ? await this.ciJobs.findById(job.subjectId)
        : await this.ciJobs.findOne({
            where: { hostJobId: { eq: job.id } },
          });
    if (!ciJob) {
      throw new BadRequestError(`No CI job matches host job ${job.id}`);
    }
    const run = await this.runs.findById(ciJob.runId);
    if (!run) {
      throw new BadRequestError(`No CI run ${ciJob.runId} for job ${ciJob.id}`);
    }
    const [repo, project] = await Promise.all([
      this.repositories.findById(run.repositoryId),
      this.projects.findById(run.projectId),
    ]);
    if (!repo || !project) {
      throw new BadRequestError(
        `Repository or project missing for CI run ${run.id}`,
      );
    }
    const jobDef = run.snapshot[ciJob.jobKey];
    if (!jobDef) {
      throw new BadRequestError(
        `Job "${ciJob.jobKey}" missing from CI run ${run.id} snapshot`,
      );
    }

    let parentCommandId: string | undefined;
    if (job.parentJobId) {
      const parent = await this.hostJobRepo.findOne({
        where: { id: { eq: job.parentJobId } },
      });
      if (!parent || parent.status !== "running" || !parent.commandId) {
        throw new BadRequestError(
          `Parent job ${job.parentJobId} is no longer running`,
        );
      }
      parentCommandId = parent.commandId;
    }

    const timeoutSeconds =
      (jobDef.timeoutMinutes ?? CiSchedulerService.DEFAULT_TIMEOUT_MINUTES) *
      60;
    const isProtected = await this.isProtectedRun(run, repo);
    const resolvedSecrets = await this.secrets.resolveForJob(
      run.projectId,
      jobDef.secrets ?? [],
      { isProtected, ref: run.ref },
    );

    const { token, expiresAt } = this.gitTokens.mint({
      repoId: repo.id,
      projectId: run.projectId,
      // A protected run may push a new tag, and nothing else (#Q5852).
      write: isProtected,
      ...(isProtected ? { tagsOnly: true } : {}),
      jobId: job.id,
      ...(run.triggeredBy ? { userId: run.triggeredBy } : {}),
      ttlSeconds: Math.max(
        LoreGitTokenService.TTL_SECONDS,
        timeoutSeconds + CiSchedulerService.TOKEN_MARGIN_SECONDS,
      ),
    });

    const credentials = await this.runCredentialsOf(
      job,
      isProtected,
      origin,
      token,
    );
    const secrets = { ...credentials.secrets, ...resolvedSecrets };
    const normalizedOrigin = origin.replace(/\/+$/, "");
    const parsedOrigin = new URL(normalizedOrigin);
    const projectSlug = project.slug ?? String(project.id);
    const repositoryUrl = `${normalizedOrigin}/${projectSlug}.git`;

    const env: Record<string, string> = {
      LORE_CI: "1",
      LORE_PROJECT: projectSlug,
      LORE_REPO: repo.slug,
      LORE_PIPELINE: run.pipelineSlug,
      LORE_RUN_ID: run.id,
      LORE_RUN_NUMBER: String(run.runNumber),
      LORE_CI_JOB: ciJob.jobKey,
      // The old name of `LORE_CI_JOB`, kept one release (#Q5852): Bay's agent
      // adapters use `LORE_JOB_KEY` for the MCP credential.
      LORE_JOB_KEY: ciJob.jobKey,
      LORE_EVENT: run.event,
      LORE_REF: run.ref,
      LORE_SHA: run.sha,
      ...credentials.env,
      ...jobDef.env,
    };
    if (run.inputs) {
      for (const [key, value] of Object.entries(run.inputs)) {
        const envKey = `LORE_INPUT_${key.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
        env[envKey] = String(value);
      }
    }

    const services = jobDef.services
      ? Object.entries(jobDef.services).map(([name, svc]) => ({
          name,
          image: svc.image,
          ports: svc.ports,
          ...(svc.env ? { env: svc.env } : {}),
        }))
      : undefined;

    const projectDir = /^[a-z0-9][a-z0-9_-]{0,62}$/.test(projectSlug)
      ? projectSlug
      : String(project.id);

    return {
      kind: "ci",
      project: projectDir,
      repoSlug: repo.slug,
      ...(parentCommandId ? { parentCommandId } : {}),
      source: {
        mode: "read",
        repository: repositoryUrl,
        ref: run.sha,
      },
      github: {
        provider: "lore",
        host: parsedOrigin.host,
        username: "x-lore-token",
        token,
        expiresAt,
        botName: "Lore CI",
        botEmail: "ci@lore.local",
      },
      steps: jobDef.steps.map((step) => ({
        name: step.name,
        run: step.run,
        ...(step.workingDirectory ? { cwd: step.workingDirectory } : {}),
        ...(step.env ? { env: step.env } : {}),
        ...(step.timeoutMinutes
          ? { timeoutSeconds: step.timeoutMinutes * 60 }
          : {}),
      })),
      env,
      ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
      ...(jobDef.cache?.length ? { cachePaths: jobDef.cache } : {}),
      ...(services?.length ? { services } : {}),
      timeoutSeconds,
      lane: "write",
    };
  }

  /**
   * Repairs the CI jobs that say they run and do not (#Q6417), which a stop of
   * Lore between two writes leaves behind:
   *
   * - with no host job, `REPAIR_AFTER_SECONDS` after its claim: it takes the
   *   host job that was started for it when there is one, and goes back to the
   *   queue otherwise, or is cancelled when its run has ended;
   * - with a host job that ended and was never heard of: it ends the same way.
   *
   * Answers how many jobs it repaired.
   */
  public async repairRunning(): Promise<number> {
    const before = new Date(
      this.dt.nowMillis() - CiSchedulerService.REPAIR_AFTER_SECONDS * 1000,
    ).toISOString();
    const running = await this.ciJobs.findMany({
      where: { status: { eq: "running" }, startedAt: { lt: before } },
      orderBy: [{ column: "startedAt", direction: "asc" }],
      limit: CiSchedulerService.REPAIR_BATCH,
    });
    if (running.length === 0) return 0;

    const attachedIds = running.flatMap((job) => job.hostJobId ?? []);
    const orphanIds = running.filter((j) => !j.hostJobId).map((j) => j.id);
    const [attached, started] = await Promise.all([
      attachedIds.length > 0
        ? this.hostJobRepo.findMany({ where: { id: { inArray: attachedIds } } })
        : [],
      orphanIds.length > 0
        ? this.hostJobRepo.findMany({
            where: {
              subjectType: { eq: "ci_job" },
              subjectId: { inArray: orphanIds },
            },
            orderBy: [{ column: "queuedAt", direction: "asc" }],
          })
        : [],
    ]);
    const hostJobById = new Map(attached.map((row) => [row.id, row]));
    const startedFor = new Map(started.map((row) => [row.subjectId, row]));

    let repaired = 0;
    for (const ciJob of running) {
      const hostJob = ciJob.hostJobId
        ? hostJobById.get(ciJob.hostJobId)
        : startedFor.get(ciJob.id);
      const done = await this.repairJob(ciJob, hostJob, before).catch(
        (error) => {
          this.log.warn("Could not repair a running CI job", {
            ciJobId: ciJob.id,
            error: error instanceof Error ? error.message : String(error),
          });
          return false;
        },
      );
      if (done) repaired += 1;
    }
    return repaired;
  }

  protected async repairJob(
    ciJob: CodeCiJobRow,
    hostJob: HostJob | undefined,
    before: string,
  ): Promise<boolean> {
    const orchestrator = this.alepha.inject(CiOrchestratorService);
    if (!ciJob.hostJobId) {
      const run = await this.runs.findById(ciJob.runId);
      if (run && CI_RUN_TERMINAL.includes(run.status)) {
        await orchestrator.cancelLeftoverJobs(run.id);
        return true;
      }
      // One queued before this claim belongs to an earlier try of the job.
      const own =
        hostJob && ciJob.startedAt && hostJob.queuedAt >= ciJob.startedAt
          ? hostJob
          : undefined;
      const updated = await this.ciJobs.updateMany(
        {
          id: { eq: ciJob.id },
          status: { eq: "running" },
          hostJobId: { isNull: true },
          startedAt: { eq: ciJob.startedAt },
        },
        own
          ? { hostJobId: own.id, machineId: own.machineId }
          : {
              status: "queued",
              machineId: null as never,
              startedAt: null as never,
            },
      );
      if (updated.length === 0) return false;
      this.log.warn("A running CI job had no host job", {
        ciJobId: ciJob.id,
        ...(own ? { hostJobId: own.id } : {}),
      });
      if (!own) return true;
    }
    if (!hostJob || !HOST_JOB_TERMINAL.includes(hostJob.status)) {
      return !ciJob.hostJobId;
    }
    // Its end may be being handled right now, with the steps it brought.
    if (ciJob.hostJobId && (hostJob.endedAt ?? "") > before) return false;
    this.log.warn("A running CI job's host job had already ended", {
      ciJobId: ciJob.id,
      hostJobId: hostJob.id,
      hostJobStatus: hostJob.status,
    });
    await orchestrator.onHostJobEnded(this.hostJobState.summary(hostJob));
    return true;
  }

  /**
   * Dispatches all ready queued CI jobs whose dependencies have succeeded,
   * using parent-slot inheritance for child runs and pool-aware write-lane
   * fan-out for standalone runs (#Q5507).
   */
  public async schedule(
    projectId?: number,
    options?: { excludeMachineId?: string },
  ): Promise<number> {
    if (!this.hostJobsPort.available) return 0;

    const queuedJobs = await this.ciJobs.findMany({
      where: { status: { eq: "queued" }, hostJobId: { isNull: true } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
      limit: 100,
    });
    if (queuedJobs.length === 0) return 0;

    const runIds = [...new Set(queuedJobs.map((j) => j.runId))];
    const runRows = await this.runs.findMany({
      where: {
        id: { inArray: runIds },
        ...(projectId !== undefined ? { projectId: { eq: projectId } } : {}),
      },
    });
    const runById = new Map(runRows.map((r) => [r.id, r]));
    if (runById.size === 0) return 0;

    const needsRunIds = [
      ...new Set(
        queuedJobs
          .filter((j) => runById.has(j.runId) && (j.needs?.length ?? 0) > 0)
          .map((j) => j.runId),
      ),
    ];
    const allRunJobs =
      needsRunIds.length > 0
        ? await this.ciJobs.findMany({
            where: { runId: { inArray: needsRunIds } },
          })
        : [];
    const jobsByRun = new Map<string, CodeCiJobRow[]>();
    for (const j of allRunJobs) {
      const list = jobsByRun.get(j.runId) ?? [];
      list.push(j);
      jobsByRun.set(j.runId, list);
    }

    // Track remaining free write slots per machine across ALL projects during
    // this scheduling pass so parallel DAG jobs fan out without double-booking
    // a shared machine across borrower projects.
    const freeWriteByMachine = new Map<string, number>();
    const projectPools = new Map<number, string[]>();

    let dispatched = 0;

    for (const ciJob of queuedJobs) {
      const run = runById.get(ciJob.runId);
      if (!run) continue;
      if (run.status === "cancelled" || run.status === "failed") continue;

      const siblings = jobsByRun.get(run.id) ?? [];
      if (!this.dependenciesSatisfied(ciJob, siblings)) continue;

      let targetMachineId: string | undefined;
      let parentJobId: string | undefined;

      if (run.parentJobId) {
        const parent = await this.hostJobRepo.findOne({
          where: { id: { eq: run.parentJobId } },
        });
        if (
          !parent ||
          parent.status !== "running" ||
          !parent.machineId ||
          !parent.commandId
        ) {
          continue;
        }
        targetMachineId = parent.machineId;
        parentJobId = parent.id;
      } else {
        let pool = projectPools.get(run.projectId);
        if (!pool) {
          pool = await this.buildProjectPool(run.projectId, freeWriteByMachine);
          projectPools.set(run.projectId, pool);
        }
        const chosen = pool.find(
          (machineId) =>
            machineId !== options?.excludeMachineId &&
            (freeWriteByMachine.get(machineId) ?? 0) > 0,
        );
        if (!chosen) continue;
        targetMachineId = chosen;
        freeWriteByMachine.set(
          chosen,
          (freeWriteByMachine.get(chosen) ?? 1) - 1,
        );
      }

      const ok = await this.dispatchOne(
        run,
        ciJob,
        targetMachineId,
        parentJobId,
      );
      if (ok) {
        dispatched += 1;
      } else if (!parentJobId) {
        // Claim lost a race: give the free slot back in our local tracker.
        freeWriteByMachine.set(
          targetMachineId,
          (freeWriteByMachine.get(targetMachineId) ?? 0) + 1,
        );
      }
    }

    return dispatched;
  }

  protected dependenciesSatisfied(
    job: CodeCiJobRow,
    siblings: CodeCiJobRow[],
  ): boolean {
    const needs = job.needs ?? [];
    if (needs.length === 0) return true;
    const byKey = new Map(siblings.map((s) => [s.jobKey, s.status]));
    return needs.every((dep) => byKey.get(dep) === "succeeded");
  }

  /**
   * Explains why a standalone queued CI run in `projectId` is currently
   * waiting rather than running, or `null` when CI-capable write capacity is
   * available (#Q5679).
   */
  public async diagnoseQueueWait(projectId: number): Promise<string | null> {
    if (!this.hostJobsPort.available) {
      return "No CI runner service is configured.";
    }
    const { waitReason } = await this.inspectProjectPool(projectId);
    return waitReason;
  }

  protected async buildProjectPool(
    projectId: number,
    freeWriteByMachine: Map<string, number>,
  ): Promise<string[]> {
    const { pool } = await this.inspectProjectPool(
      projectId,
      freeWriteByMachine,
    );
    return pool;
  }

  protected async inspectProjectPool(
    projectId: number,
    freeWriteByMachine: Map<string, number> = new Map(),
  ): Promise<{
    pool: string[];
    waitReason: string | null;
  }> {
    const [project, hosts] = await Promise.all([
      this.projects.findById(projectId),
      this.hostJobsPort.agentHosts(projectId),
    ]);
    if (hosts.length === 0) {
      return {
        pool: [],
        waitReason: "No runner machine attached to this project.",
      };
    }
    const online = hosts.filter((h) => !h.offline);
    if (online.length === 0) {
      return {
        pool: [],
        waitReason: `No online runner (${hosts.length} attached runner${hosts.length === 1 ? " is" : "s are"} offline).`,
      };
    }

    const ciCapable = online.filter((h) =>
      CiSchedulerService.supportsCi(h.bayVersion),
    );
    if (ciCapable.length === 0) {
      const outdated = online
        .map((h) => `${h.slug} (${h.bayVersion ?? "unknown"})`)
        .join(", ");
      return {
        pool: [],
        waitReason: `Runner Bay version too old for CI (requires >= ${CiSchedulerService.MIN_BAY_CI_VERSION}): ${outdated}.`,
      };
    }

    const available = ciCapable.filter(
      (h) => !h.pendingUpgradeVersion && !h.stopping,
    );
    if (available.length === 0) {
      const draining = ciCapable
        .map((h) =>
          h.pendingUpgradeVersion
            ? `${h.slug} (→ ${h.pendingUpgradeVersion})`
            : `${h.slug} (upgrading)`,
        )
        .join(", ");
      return {
        pool: [],
        waitReason: `CI runner draining for Bay upgrade: ${draining}.`,
      };
    }

    const ordered = [...available].sort((a, b) => {
      const score = (id: string) => {
        if (project?.defaultCiMachineId && id === project.defaultCiMachineId) {
          return 0;
        }
        if (project?.defaultMachineId && id === project.defaultMachineId) {
          return 1;
        }
        return 2;
      };
      const diff = score(a.id) - score(b.id);
      if (diff !== 0) return diff;
      return Date.parse(a.addedAt ?? "") - Date.parse(b.addedAt ?? "");
    });

    let totalWrite = 0;
    let totalBusyWrite = 0;

    const uncachedIds = ordered
      .map((host) => host.id)
      .filter((id) => !freeWriteByMachine.has(id));
    if (uncachedIds.length > 0) {
      const [runnersByMachine, runningJobs] = await Promise.all([
        this.hostJobState.runnersOfMany(uncachedIds),
        this.hostJobRepo.findMany({
          where: {
            machineId: { inArray: uncachedIds },
            status: { eq: "running" },
          },
        }),
      ]);

      const busyWriteByMachine = new Map<string, number>();
      for (const job of runningJobs) {
        if (
          job.machineId &&
          HostJobStateService.laneOf(job) === "write" &&
          !job.parentJobId
        ) {
          busyWriteByMachine.set(
            job.machineId,
            (busyWriteByMachine.get(job.machineId) ?? 0) + 1,
          );
        }
      }

      for (const id of uncachedIds) {
        const runners = runnersByMachine.get(id);
        if (!runners || runners.error) {
          freeWriteByMachine.set(id, 0);
          continue;
        }
        const writeLimit = Math.max(0, runners.lanes?.write ?? 1);
        if (writeLimit <= 0) {
          freeWriteByMachine.set(id, 0);
          continue;
        }
        const busyWrite = busyWriteByMachine.get(id) ?? 0;
        totalWrite += writeLimit;
        totalBusyWrite += Math.min(busyWrite, writeLimit);
        freeWriteByMachine.set(id, Math.max(0, writeLimit - busyWrite));
      }
    }

    const pool: string[] = [];
    for (const host of ordered) {
      if ((freeWriteByMachine.get(host.id) ?? 0) > 0) {
        pool.push(host.id);
      }
    }

    if (pool.length > 0) {
      return { pool, waitReason: null };
    }
    if (totalWrite === 0) {
      return {
        pool: [],
        waitReason: "Online CI runners have no write-lane slots available.",
      };
    }
    return {
      pool: [],
      waitReason: `All CI runners busy (${totalBusyWrite}/${totalWrite} write).`,
    };
  }

  protected async dispatchOne(
    run: CodeCiRunRow,
    ciJob: CodeCiJobRow,
    machineId: string,
    parentJobId?: string,
  ): Promise<boolean> {
    const now = new Date(this.dt.nowMillis()).toISOString();
    const claimed = await this.ciJobs.updateMany(
      {
        id: { eq: ciJob.id },
        status: { eq: "queued" },
        hostJobId: { isNull: true },
      },
      {
        status: "running",
        machineId,
        startedAt: now,
      },
    );
    if (Array.isArray(claimed) ? claimed.length === 0 : !claimed) {
      return false;
    }

    const jobDef = run.snapshot[ciJob.jobKey];
    const timeoutSeconds =
      (jobDef?.timeoutMinutes ?? CiSchedulerService.DEFAULT_TIMEOUT_MINUTES) *
      60;

    try {
      const hostJob = await this.hostJobsPort.start({
        projectId: run.projectId,
        machineId,
        kind: "ci",
        ...(parentJobId ? { parentJobId } : {}),
        ...(run.triggeredBy ? { startedBy: run.triggeredBy } : {}),
        subjectType: "ci_job",
        subjectId: ciJob.id,
        input: { timeoutSeconds },
      });
      const attached = await this.ciJobs.updateMany(
        {
          id: { eq: ciJob.id },
          status: { eq: "running" },
          hostJobId: { isNull: true },
          startedAt: { eq: now },
        },
        { hostJobId: hostJob.id },
      );
      if (attached.length === 0) {
        await this.hostJobsPort.cancel(hostJob.id).catch(() => {});
        return false;
      }
      if (run.status === "queued") {
        await this.runs.updateMany(
          { id: { eq: run.id }, status: { eq: "queued" } },
          { status: "running", startedAt: now },
        );
      }
      return true;
    } catch (error) {
      // Roll back claim only if still running without a hostJob so a concurrent
      // cancel can never be resurrected.
      await this.ciJobs.updateMany(
        {
          id: { eq: ciJob.id },
          status: { eq: "running" },
          hostJobId: { isNull: true },
          startedAt: { eq: now },
        },
        {
          status: "queued",
          machineId: null as never,
          hostJobId: null as never,
          startedAt: null as never,
        },
      );
      this.log.warn("Failed to dispatch CI job onto machine", {
        ciJobId: ciJob.id,
        machineId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * What a protected run's job holds beyond its checkout (#Q5852): a run key
   * as `LORE_API_KEY` and this Lore as `LORE_URL`, so the `lore` CLI pushes
   * artifacts, releases and reports with no secret to configure, and its
   * tags-only git token as `LORE_GIT_TOKEN`, since Bay drops the checkout's
   * credentials before the first step. Both travel as secrets, so Bay scrubs
   * them from the log, and a secret of the same name the pipeline declares
   * still wins. The key is revoked with the job's other keys when it ends.
   * Nothing on `lore/land`, a work branch or a child run.
   */
  protected async runCredentialsOf(
    job: HostJobSummary,
    isProtected: boolean,
    origin: string,
    gitToken: string,
  ): Promise<{ env: Record<string, string>; secrets: Record<string, string> }> {
    if (!isProtected) return { env: {}, secrets: {} };
    const key = await this.runKeys.mint(job);
    return {
      env: { LORE_URL: origin.replace(/\/+$/, "") },
      secrets: { LORE_API_KEY: key, LORE_GIT_TOKEN: gitToken },
    };
  }

  protected async isProtectedRun(
    run: CodeCiRunRow,
    repo: { defaultBranch: string; backendRef: string },
  ): Promise<boolean> {
    if (run.parentJobId) return false;
    if (run.event === "pull_request" || run.event === "child") return false;
    if (run.event === "tag") return true;
    if (run.event === "push" || run.event === "schedule") {
      return run.ref === repo.defaultBranch;
    }
    if (run.event === "dispatch") {
      if (run.ref === repo.defaultBranch) return true;
      const refs = await this.git.refs(repo.backendRef).catch(() => []);
      return refs.some((r) => r.name === `refs/tags/${run.ref}`);
    }
    return false;
  }
}
