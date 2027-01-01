import { $inject, z } from "alepha";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider, type UserAccountToken } from "alepha/security";
import { $action, ForbiddenError, NotFoundError } from "alepha/server";

import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { projects } from "../entities/projects.ts";
import { AgentJobPace } from "../schemas/AgentJobPace.ts";
import {
  type HostJobLogResource,
  hostJobLogSchema,
} from "../schemas/hostJobLogSchema.ts";
import type { HostJobPoke } from "../schemas/hostJobPokeSchema.ts";
import {
  type HostJobResource,
  hostJobResourceSchema,
} from "../schemas/hostJobResourceSchema.ts";
import {
  HOST_JOB_KINDS,
  HOST_JOB_STATUSES,
  HOST_JOB_TERMINAL,
  HOST_JOB_WAKE_UP,
} from "../schemas/hostJobValues.ts";
import {
  type HostMachineJob,
  hostMachineJobSchema,
} from "../schemas/hostMachineJobSchema.ts";
import { JobSilence } from "../schemas/JobSilence.ts";
import { JobStepReader, jobStepFullSchema } from "../schemas/JobStepReader.ts";
import { landNowResponseSchema } from "../schemas/landNowResponseSchema.ts";
import { questFlowBranchStateSchema } from "../schemas/questFlowBranchStateSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { HostJobs } from "../services/HostJobs.ts";
import { HostJobService } from "../services/HostJobService.ts";
import { HostJobStateService } from "../services/HostJobStateService.ts";
import { JobKeyService } from "../services/JobKeyService.ts";
import { JobSessions } from "../services/JobSessions.ts";
import { Lander } from "../services/Lander.ts";
import { MachineReadAccess } from "../services/MachineReadAccess.ts";

export type { HostJobLogResource, HostJobResource, HostMachineJob };

/**
 * A project's host jobs (#Q3984): the list, one job with its live log,
 * Cancel and Poke (#Q4456).
 *
 * Gated by the job's project, at `machine:read`: the members who can see the
 * project's hosts see what ran on them. Cancel is a write under the same
 * rank: stopping a job takes nothing from anybody, and the member who
 * started one must be able to stop it.
 */
export class HostJobController {
  protected readonly service = $inject(HostJobService);
  protected readonly jobsPort = $inject(HostJobs);
  protected readonly rows = $repository(hostJobs);
  protected readonly machineRows = $repository(machines);
  protected readonly users = $repository(users);
  protected readonly projectRows = $repository(projects);
  protected readonly machineAccess = $inject(MachineReadAccess);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly lander = $inject(Lander);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly jobKeys = $inject(JobKeyService);

  protected ownsJob = (requires: string) =>
    $ownsProject({
      repository: () => this.rows,
      param: "jobId",
      requires,
    });

  /**
   * The machine a `/machines/:machineId/...` route names, gated in its home
   * project.
   */
  protected ownsMachine = (requires: string) =>
    $ownsProject({
      repository: () => this.machineRows,
      param: "machineId",
      requires,
    });

  listProjectJobs = $action({
    use: [$ownsProject({ param: "projectId", requires: "machine:read" })],
    method: "GET",
    path: "/projects/:projectId/jobs",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        limit: z.integer().min(1).max(500).optional(),
        // One kind only, filtered here rather than in the page (#Q4760):
        // the header lists agent jobs, and read 100 of every kind for them.
        kind: z.enum(HOST_JOB_KINDS).optional(),
        // The jobs in flight, and those ended since this time (#Q4817):
        // the header's list, instead of the last 50 it filtered itself.
        endedSince: z.datetime().optional(),
        // Without the prompt text and the agent's reply (#Q4817), each up
        // to 128 KB: what a list shows reads neither.
        brief: z.boolean().optional(),
        // Hide chat-session jobs (`subjectType: "chat_session"` / `lane: "chat"`,
        // #Q4925): used by the project header Jobs button while Settings > Prompts >
        // Jobs and the host console still list them.
        excludeChat: z.boolean().optional(),
        // Only the jobs of one machine (#Q5277): the Machines side panel
        // on a machine this project borrows.
        machineId: z.uuid().optional(),
        // Only the jobs in one status, filtered in the query (#Q5889):
        // `job_list` and `lore job list` read 500 rows and filtered them.
        status: z.enum(HOST_JOB_STATUSES).optional(),
        // Only the jobs named, comma-separated (#Q5992): a card's rows read
        // theirs in one call. What is not a job id is dropped.
        ids: z.string().max(4000).optional(),
      }),
      response: z.object({
        items: z.array(hostJobResourceSchema),
        // Since when the project's jobs are frozen (#Q4917), absent if not.
        frozenAt: z.string().optional(),
      }),
    },
    handler: async ({ params, query, user }) => {
      const frozenAt = await this.service.frozenAt(params.projectId);
      const frozen = frozenAt ? { frozenAt } : {};
      const rows = await this.service.listFor(
        params.projectId,
        query.limit ?? 100,
        query.kind,
        query.endedSince,
        {
          ...(query.brief ? { brief: true } : {}),
          ...(query.excludeChat ? { excludeChat: true } : {}),
          ...(query.machineId ? { machineId: query.machineId } : {}),
          ...(query.status ? { status: query.status } : {}),
          ...(query.ids !== undefined
            ? {
                ids: query.ids
                  .split(",")
                  .map((id) => id.trim())
                  .filter((id) => z.uuid().safeParse(id).success),
              }
            : {}),
        },
      );
      const readableIds = await this.jobsPort.canReadJobs(rows, user?.id);
      const visible = rows.filter((row) => readableIds.has(row.id));
      return { items: await this.present(visible), ...frozen };
    },
  });

  /**
   * Freezes the project's jobs, or unfreezes them (#Q4917): freezing
   * cancels every queued job, and every one its machine has not picked up
   * (#Q6539), and lets nothing but a member's own run start one until it is
   * cleared; a job its machine picked up finishes. Under `prompt:manage`,
   * the rank that runs and triggers prompts.
   */
  setJobsFrozen = $action({
    use: [$ownsProject({ param: "projectId", requires: "prompt:manage" })],
    method: "POST",
    path: "/projects/:projectId/jobs/frozen",
    schema: {
      params: z.object({ projectId: z.integer() }),
      body: z.object({ frozen: z.boolean() }),
      response: z.object({
        frozenAt: z.string().optional(),
        cancelled: z.integer(),
      }),
    },
    handler: async ({ params, body, user }) =>
      this.service.freeze(params.projectId, body.frozen, user?.id),
  });

  getJob = $action({
    use: [this.ownsJob("machine:read")],
    method: "GET",
    path: "/jobs/:jobId",
    schema: {
      params: z.object({ jobId: z.uuid() }),
      response: hostJobResourceSchema,
    },
    handler: async ({ user }) => {
      const row = this.owned.get<HostJob>();
      if (!(await this.jobsPort.canReadJob(row, user?.id))) {
        throw new NotFoundError("No such job");
      }
      const [job] = await this.present([row]);
      const model = await this.service.modelOf(row);
      const pokes = await this.pokesOf(row);
      // A job with no steps reads its prompt's usual time (#Q4435).
      const usual = job?.steps ? undefined : await this.service.usualOf(row);
      const runners = row.machineId
        ? await this.service.runnersOf(row.machineId)
        : undefined;
      // A job of the shared queue says why it still waits (#E274).
      const waitReason = await this.service.waitReasonOf(row);
      const latestJobId = await this.latestOf(row, user?.id);
      return {
        ...job,
        ...(waitReason ? { waitReason } : {}),
        ...(latestJobId ? { latestJobId } : {}),
        ...(model ? { model } : {}),
        ...(this.service.pokeable(row, runners?.tools)
          ? { pokeable: true }
          : {}),
        ...(pokes.length ? { pokes } : {}),
        ...(usual ? { usual } : {}),
        ...(runners ? this.idleOf(row) : {}),
      };
    },
  });

  /**
   * The job an ended one went on in (#Q6825), when the reader may read it. A
   * job that still runs is its session's latest, so nothing is read for it.
   */
  protected async latestOf(
    row: HostJob,
    userId: string | undefined,
  ): Promise<string | undefined> {
    if (row.kind !== "agent" || !HOST_JOB_TERMINAL.includes(row.status)) {
      return undefined;
    }
    const latestJobId = await this.jobSessions.latestJobId(row.id);
    if (!latestJobId) return undefined;
    const latest = await this.service
      .getRow(latestJobId)
      .catch((error: unknown) => {
        // Its row may be pruned: this one still reads.
        if (error instanceof NotFoundError) return undefined;
        throw error;
      });
    return latest && (await this.jobsPort.canReadJob(latest, userId))
      ? latestJobId
      : undefined;
  }

  /**
   * The log past what the caller holds, `stdout` and `stderr` in bytes. With
   * `tail`, the last `tail` bytes of stdout instead, and no stderr: what the
   * header's jobs list reads a running job's last line from (#Q4514),
   * never the whole log.
   */
  getJobLog = $action({
    use: [this.ownsJob("machine:read")],
    method: "GET",
    path: "/jobs/:jobId/log",
    schema: {
      params: z.object({ jobId: z.uuid() }),
      query: z.object({
        stdout: z.integer().min(0).optional(),
        stderr: z.integer().min(0).optional(),
        tail: z.integer().min(1).max(65_536).optional(),
      }),
      response: hostJobLogSchema,
    },
    handler: async ({ params, query, user }) => {
      const job = await this.service.getRow(params.jobId);
      if (!(await this.jobsPort.canReadJob(job, user?.id))) {
        throw new NotFoundError("No such job");
      }
      if (!(await this.jobsPort.canReadJobLog(job, user?.id))) {
        throw new ForbiddenError(HostJobs.LOG_REFUSED);
      }
      const log =
        query.tail !== undefined
          ? {
              ...(await this.service.readTail(params.jobId, query.tail)),
              more: false,
            }
          : await this.service.readLog(params.jobId, query, {
              maxBytes: HostJobService.READ_LOG_MAX_BYTES,
            });
      return { ...log, live: !HOST_JOB_TERMINAL.includes(job.status) };
    },
  });

  /**
   * Tool steps of an agent job read back whole from its log (#Q5878): what
   * a job session's Diff, Tests or Command card cut. `ids` are the steps'
   * `tool_use` ids, comma-separated. A step the log no longer holds (an
   * expired log, a harness other than Claude Code) is absent.
   */
  getJobSteps = $action({
    use: [this.ownsJob("machine:read")],
    method: "GET",
    path: "/jobs/:jobId/steps",
    schema: {
      params: z.object({ jobId: z.uuid() }),
      query: z.object({ ids: z.text({ maxLength: 10_000 }) }),
      response: z.object({ steps: z.array(jobStepFullSchema) }),
    },
    handler: async ({ params, query, user }) => {
      const job = this.owned.get<HostJob>();
      if (!(await this.jobsPort.canReadJob(job, user?.id))) {
        throw new NotFoundError("No such job");
      }
      const log = await this.service.text(params.jobId, "stdout");
      return {
        steps: JobStepReader.read(
          log,
          query.ids.split(",").map((id) => id.trim()),
        ),
      };
    },
  });

  cancelJob = $action({
    use: [this.ownsJob("machine:read")],
    method: "POST",
    path: "/jobs/:jobId/cancel",
    schema: {
      params: z.object({ jobId: z.uuid() }),
      response: hostJobResourceSchema,
    },
    handler: async ({ params, user }) => {
      const row = this.owned.get<HostJob>();
      if (!(await this.jobsPort.canReadJob(row, user?.id))) {
        throw new NotFoundError("No such job");
      }
      // A chat's `job_cancel` nobody confirmed was checked while the job
      // was queued: one that started since is refused, never killed unasked
      // (#Q5828).
      const call = this.jobKeys.chatCall();
      const job = await this.service.cancel(params.jobId, user?.id, {
        read: row,
        unlessStarted: call?.tool === "job_cancel" && !call.confirmed,
      });
      const [resource] = await this.present([job]);
      return resource;
    },
  });

  /**
   * Moves a queued job to another machine of the project, its own or one
   * lent to it (#Q5293), under Cancel's rank: like a cancel, it only steers
   * a job somebody already started. So does one its machine has not picked
   * up (#Q6536). Refused once the job runs, or when the target cannot run
   * it, with the reason.
   */
  moveJob = $action({
    use: [this.ownsJob("machine:read")],
    method: "POST",
    path: "/jobs/:jobId/move",
    description:
      "Move a queued job, or one its machine has not picked up, to another machine",
    schema: {
      params: z.object({ jobId: z.uuid() }),
      body: z.object({ machineId: z.uuid() }),
      response: hostJobResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const row = this.owned.get<HostJob>();
      if (!(await this.jobsPort.canReadJob(row, user?.id))) {
        throw new NotFoundError("No such job");
      }
      const job = await this.service.move(params.jobId, body.machineId);
      const [resource] = await this.present([job]);
      return resource;
    },
  });

  /**
   * The silence its machine allows a running agent job (#Q6544). A chat
   * waits on its member between two turns: no machine watches it.
   */
  protected idleOf(row: HostJob): Pick<HostJobResource, "idle"> {
    if (row.kind !== "agent" || row.status !== "running") return {};
    if (this.service.lane(row) === "chat") return {};
    const seconds = row.input.idleSeconds ?? JobSilence.DEFAULT_SECONDS;
    return {
      idle: {
        seconds,
        windowSeconds: JobSilence.windowSeconds(seconds),
        ...(row.idlePokedAt ? { pokedAt: row.idlePokedAt } : {}),
      },
    };
  }

  /**
   * Sends a member's message to a running agent job (#Q4456): Poke, under
   * Cancel's rank, since it too only steers a job somebody already started.
   * A job's own key never reaches this route (a job key is MCP only), and
   * `job_poke` refuses one: a job never drives a job.
   */
  pokeJob = $action({
    use: [this.ownsJob("machine:read")],
    method: "POST",
    path: "/jobs/:jobId/poke",
    schema: {
      params: z.object({ jobId: z.uuid() }),
      // Absent or blank, the Wake up preset.
      body: z.object({ message: z.string().max(8000).optional() }),
      response: hostJobResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const row = this.owned.get<HostJob>();
      if (!(await this.jobsPort.canReadJob(row, user?.id))) {
        throw new NotFoundError("No such job");
      }
      const job = await this.service.poke(
        params.jobId,
        body.message?.trim() || HOST_JOB_WAKE_UP,
        user?.id,
      );
      const [resource] = await this.present([job]);
      return { ...resource, pokes: await this.pokesOf(job) };
    },
  });

  /**
   * Land now (#Q5101, #E246): the project's Quest Flow branches land without
   * the five-minute wait, under either policy. Refused while a landing job
   * is queued or running, when nothing waits to land, and with no Agent
   * host or Prompts off. The twin of `job_landing_now` and `lore job
   * land-now`.
   */
  /**
   * Where pushed Quest Flow branches are on their way to the default branch
   * (#Q5792): the job view's Commit and branch card, Verify and Landed.
   */
  getQuestFlowBranches = $action({
    use: [$ownsProject({ param: "projectId", requires: "machine:read" })],
    method: "GET",
    path: "/projects/:projectId/landing/branches",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        /**
         * Comma-separated branch names, at most 20.
         */
        branches: z.string(),
      }),
      response: z.object({ items: z.array(questFlowBranchStateSchema) }),
    },
    handler: async ({ params, query }) => {
      const branches = [
        ...new Set(
          query.branches
            .split(",")
            .map((it) => it.trim())
            .filter(Boolean),
        ),
      ].slice(0, 20);
      return {
        items: await this.lander.branchStates(params.projectId, branches),
      };
    },
  });

  landNow = $action({
    use: [$ownsProject({ param: "projectId", requires: "machine:read" })],
    method: "POST",
    path: "/projects/:projectId/landing/now",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: landNowResponseSchema,
    },
    handler: async ({ params, user }) => {
      return await this.lander.landNow({
        projectId: params.projectId,
        ...(user?.id ? { startedBy: user.id } : {}),
      });
    },
  });

  /**
   * Every job of a machine, newest first, whatever its project (#Q4524):
   * the Jobs tab of the host's console.
   *
   * Gated by the host's **home** project, at `machine:read`, where every other
   * read of a job is gated by the job's own. So a job of a project the
   * reader holds no `machine:read` in is answered by what the machine knows
   * alone: see `hostMachineJobSchema`.
   */
  listHostJobs = $action({
    use: [this.ownsMachine("machine:read")],
    method: "GET",
    path: "/machines/:machineId/jobs",
    schema: {
      params: z.object({ machineId: z.uuid() }),
      query: z.object({ limit: z.integer().min(1).max(500).optional() }),
      response: z.object({ items: z.array(hostMachineJobSchema) }),
    },
    handler: async ({ query, user }) => {
      const machine = this.owned.get<Machine>();
      const rows = await this.service.listOn(machine.id, query.limit ?? 100);
      return { items: await this.presentOnMachine(rows, user) };
    },
  });

  /**
   * Stops a job of the machine, another project's included (#Q4524), under
   * `machine:update` in the host's home project: the machine is its operator's,
   * and stopping a job reads nothing of it. A job that ran elsewhere is a
   * 404, so the route never reaches past its host.
   */
  cancelHostJob = $action({
    use: [this.ownsMachine("machine:update")],
    method: "POST",
    path: "/machines/:machineId/jobs/:jobId/cancel",
    schema: {
      params: z.object({ machineId: z.uuid(), jobId: z.uuid() }),
      response: hostMachineJobSchema,
    },
    handler: async ({ params, user }) => {
      const machine = this.owned.get<Machine>();
      const job = await this.service.getRow(params.jobId);
      if (job.machineId !== machine.id) {
        throw new NotFoundError("No such job");
      }
      const cancelled = await this.service.cancel(job.id, user.id, {
        read: job,
      });
      const [row] = await this.presentOnMachine([cancelled], user);
      return row;
    },
  });

  /**
   * Rows as a machine's console shows them to `user`: the project behind
   * each in one query, the reader's permissions computed once per project,
   * and the project's own half only where they hold `machine:read`.
   */
  protected async presentOnMachine(
    rows: HostJob[],
    user: UserAccountToken,
  ): Promise<HostMachineJob[]> {
    const projectIds = [...new Set(rows.map((row) => row.projectId))];
    const projectList = projectIds.length
      ? await this.projectRows.findMany({
          where: { id: { inArray: projectIds } },
          columns: ["id", "title", "slug"],
        })
      : [];
    const readable = new Set<number>();
    for (const projectId of projectIds) {
      if (await this.machineAccess.canRead(projectId, user)) {
        readable.add(projectId);
      }
    }
    const inReadableProjects = rows.filter((row) =>
      readable.has(row.projectId),
    );
    const readableJobIds = await this.jobsPort.canReadJobs(
      inReadableProjects,
      user.id,
    );
    const rowOpen = new Map<string, boolean>(
      rows.map((row) => [
        row.id,
        readable.has(row.projectId) && readableJobIds.has(row.id),
      ]),
    );
    const starterIds = [
      ...new Set(
        rows.flatMap((row) =>
          row.startedBy && rowOpen.get(row.id) ? [row.startedBy] : [],
        ),
      ),
    ];
    const people = starterIds.length
      ? await this.users.findMany({
          where: { id: { inArray: starterIds } },
          columns: ["id", "username"],
        })
      : [];
    const openIds = rows
      .filter((row) => rowOpen.get(row.id) === true)
      .map((row) => row.id);
    const openCiIds = rows
      .filter((row) => rowOpen.get(row.id) === true && row.kind === "ci")
      .map((row) => row.id);
    const [sessionRoomIds, ciRunTargets] = await Promise.all([
      openIds.length
        ? this.jobSessions.roomIdsForJobs(openIds)
        : Promise.resolve(new Map<string, string>()),
      openCiIds.length
        ? this.jobSessions.ciRunTargetsForJobs(openCiIds)
        : Promise.resolve(new Map<string, { runId: string }>()),
    ]);
    return rows.map((row) => {
      const project = projectList.find((it) => it.id === row.projectId);
      const open = rowOpen.get(row.id) === true;
      const starter = people.find((it) => it.id === row.startedBy)?.username;
      return {
        id: row.id,
        kind: row.kind,
        status: row.status,
        ...(HostJobStateService.awaitsMachine(row)
          ? { awaitsMachine: true }
          : {}),
        queuedAt: row.queuedAt,
        ...(row.startedAt ? { startedAt: row.startedAt } : {}),
        ...(row.endedAt ? { endedAt: row.endedAt } : {}),
        ...(row.turns != null ? { turns: row.turns } : {}),
        ...(row.inputTokens != null ? { inputTokens: row.inputTokens } : {}),
        ...(row.outputTokens != null ? { outputTokens: row.outputTokens } : {}),
        ...(row.killedBy ? { killedBy: row.killedBy } : {}),
        lane: HostJobService.laneOf(row),
        project: {
          id: row.projectId,
          title: project?.title ?? "",
          ...(project?.slug ? { slug: project.slug } : {}),
        },
        readable: open,
        // The project's own half: named field by field, never spread.
        ...(open
          ? {
              ...(row.prompt ? { prompt: row.prompt } : {}),
              ...(row.args ? { args: row.args } : {}),
              ...(row.cause ? { cause: row.cause } : {}),
              ...(row.subjectType ? { subjectType: row.subjectType } : {}),
              ...(row.subjectId ? { subjectId: row.subjectId } : {}),
              ...(starter ? { startedByName: starter } : {}),
              ...(sessionRoomIds.has(row.id)
                ? { sessionRoomId: sessionRoomIds.get(row.id) }
                : {}),
              ...(ciRunTargets.has(row.id)
                ? { ciRunTarget: ciRunTargets.get(row.id) }
                : {}),
              ...(row.input.agent ? { agent: row.input.agent } : {}),
              ...(row.input.agentAccount
                ? { agentAccount: row.input.agentAccount.name }
                : {}),
              ...(row.reason ? { reason: row.reason } : {}),
            }
          : {}),
      };
    });
  }

  /**
   * A job's pokes with their senders' names.
   */
  protected async pokesOf(row: HostJob): Promise<HostJobPoke[]> {
    const pokes = await this.service.pokesOf(row);
    const ids = [...new Set(pokes.flatMap((it) => (it.by ? [it.by] : [])))];
    const people = ids.length
      ? await this.users.findMany({
          where: { id: { inArray: ids } },
          columns: ["id", "username"],
        })
      : [];
    return pokes.map((poke) => {
      const name = people.find((it) => it.id === poke.by)?.username;
      return name ? { ...poke, byName: name } : poke;
    });
  }

  /**
   * A running job's pace (#Q4436): `{ pace }` once it has one, else nothing.
   */
  protected paceOf(
    row: HostJob,
    steps: HostJobResource["steps"],
    now: number,
  ): { pace?: HostJobResource["pace"] } {
    if (row.status !== "running" || !row.startedAt || !steps) return {};
    const pace = AgentJobPace.of({
      startedAt: row.startedAt,
      now,
      stepTimes: steps.stepTimes,
      // Steps done before the job started (objectives a previous run of a
      // `work-quest` ticked) are neither left nor part of this run's pace.
      total: steps.total - Math.max(0, steps.done - steps.stepTimes.length),
      ceilingSeconds: row.input.timeoutSeconds,
    });
    return pace ? { pace } : {};
  }

  /**
   * A running job past its last step (#Q4910): `{ overrun }`, else nothing.
   */
  protected overrunOf(
    row: HostJob,
    steps: HostJobResource["steps"],
    now: number,
  ): { overrun?: HostJobResource["overrun"] } {
    if (row.status !== "running") return {};
    const overrun = AgentJobPace.overrun({ steps, now });
    return overrun ? { overrun } : {};
  }

  /**
   * Rows as resources, the machine slugs and starter names in one query each.
   */
  public async present(rows: HostJob[]): Promise<HostJobResource[]> {
    const machineIds = [
      ...new Set(rows.flatMap((row) => (row.machineId ? [row.machineId] : []))),
    ];
    const starterIds = [
      ...new Set(rows.flatMap((row) => (row.startedBy ? [row.startedBy] : []))),
    ];
    const machineList = machineIds.length
      ? await this.machineRows.findMany({
          where: { id: { inArray: machineIds } },
          columns: ["id", "slug"],
        })
      : [];
    const people = starterIds.length
      ? await this.users.findMany({
          where: { id: { inArray: starterIds } },
          columns: ["id", "username"],
        })
      : [];
    // The steps of every row in one batch (#Q4433): an ended job's from its
    // row, a running one's read from its quests through the port.
    const steps = await this.service.stepsOf(rows);
    const sessionRoomIds = await this.jobSessions.roomIdsForJobs(
      rows.map((row) => row.id),
    );
    // A job whose session waits on a question it asked (#Q5764).
    // One that ended before it started asked none.
    const waiting = await this.jobSessions.waitingJobs(
      rows
        .filter(
          (row) =>
            row.kind === "agent" &&
            (row.startedAt || !HOST_JOB_TERMINAL.includes(row.status)),
        )
        .map((row) => row.id),
    );
    const ciJobIds = rows
      .filter((row) => row.kind === "ci")
      .map((row) => row.id);
    const ciRunTargets = ciJobIds.length
      ? await this.jobSessions.ciRunTargetsForJobs(ciJobIds)
      : new Map();
    const now = this.dateTime.nowMillis();
    return rows.map((row) => ({
      ...(sessionRoomIds.has(row.id)
        ? { sessionRoomId: sessionRoomIds.get(row.id) }
        : {}),
      ...(waiting.has(row.id) ? { waiting: true } : {}),
      // Sent, and no machine has picked it up (#Q6536).
      ...(HostJobStateService.awaitsMachine(row)
        ? { awaitsMachine: true }
        : {}),
      ...(ciRunTargets.has(row.id)
        ? { ciRunTarget: ciRunTargets.get(row.id) }
        : {}),
      ...(steps.has(row.id) ? { steps: steps.get(row.id) } : {}),
      // The pace of a running job's steps, and its ceiling warning (#Q4436).
      ...this.paceOf(row, steps.get(row.id), now),
      // Every step done, and still running an hour on (#Q4910).
      ...this.overrunOf(row, steps.get(row.id), now),
      id: row.id,
      projectId: row.projectId,
      machineId: row.machineId ?? undefined,
      machineSlug: machineList.find((it) => it.id === row.machineId)?.slug,
      ...(row.shared ? { shared: true } : {}),
      kind: row.kind,
      status: row.status,
      input: row.input,
      startedBy: row.startedBy ?? undefined,
      startedByName:
        people.find((person) => person.id === row.startedBy)?.username ??
        undefined,
      startedByJobId: row.startedByJobId ?? undefined,
      subjectType: row.subjectType ?? undefined,
      subjectId: row.subjectId ?? undefined,
      commandId: row.commandId ?? undefined,
      queuedAt: row.queuedAt,
      startedAt: row.startedAt ?? undefined,
      endedAt: row.endedAt ?? undefined,
      lastEventAt: row.lastEventAt ?? undefined,
      reason: row.reason ?? undefined,
      killedBy: row.killedBy ?? undefined,
      exitCode: row.exitCode ?? undefined,
      commit: row.commit ?? undefined,
      warning: row.warning ?? undefined,
      logBytes: row.logBytes ?? undefined,
      logTruncated: row.logTruncated ?? undefined,
      prompt: row.prompt ?? undefined,
      args: row.args ?? undefined,
      cause: row.cause ?? undefined,
      result: row.result ?? undefined,
      resultTruncated: row.resultTruncated ?? undefined,
      turns: row.turns ?? undefined,
      inputTokens: row.inputTokens ?? undefined,
      outputTokens: row.outputTokens ?? undefined,
      costUsd: row.costUsd ?? undefined,
    }));
  }
}
