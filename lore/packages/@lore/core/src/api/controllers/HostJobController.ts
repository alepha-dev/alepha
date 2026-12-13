import { $inject, z } from "alepha";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider, type UserAccountToken } from "alepha/security";
import { $action, NotFoundError } from "alepha/server";

import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import { type Host, hosts } from "../entities/hosts.ts";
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
  HOST_JOB_TERMINAL,
  HOST_JOB_WAKE_UP,
} from "../schemas/hostJobValues.ts";
import {
  type HostMachineJob,
  hostMachineJobSchema,
} from "../schemas/hostMachineJobSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { HostJobs } from "../services/HostJobs.ts";
import { HostJobService } from "../services/HostJobService.ts";
import { HostService } from "../services/HostService.ts";
import { JobPullRequestLander } from "../services/JobPullRequestLander.ts";
import { PullRequestStateService } from "../services/PullRequestStateService.ts";

export type { HostJobLogResource, HostJobResource, HostMachineJob };

/**
 * A project's host jobs (#Q3984): the list, one job with its live log,
 * Cancel and Poke (#Q4456).
 *
 * Gated by the job's project, at `host:read`: the members who can see the
 * project's hosts see what ran on them. Cancel is a write under the same
 * rank: stopping a job takes nothing from anybody, and the member who
 * started one must be able to stop it.
 */
export class HostJobController {
  protected readonly service = $inject(HostJobService);
  protected readonly jobsPort = $inject(HostJobs);
  protected readonly rows = $repository(hostJobs);
  protected readonly hostRows = $repository(hosts);
  protected readonly users = $repository(users);
  protected readonly projectRows = $repository(projects);
  protected readonly hostService = $inject(HostService);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly pullRequests = $inject(PullRequestStateService);
  protected readonly lander = $inject(JobPullRequestLander);

  protected ownsJob = (requires: string) =>
    $ownsProject({
      repository: () => this.rows,
      param: "jobId",
      requires,
    });

  /**
   * The host a `/hosts/:hostId/...` route names, gated in its home project.
   */
  protected ownsHost = (requires: string) =>
    $ownsProject({
      repository: () => this.hostRows,
      param: "hostId",
      requires,
    });

  listProjectJobs = $action({
    use: [$ownsProject({ param: "projectId", requires: "host:read" })],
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
        query.excludeChat ? { excludeChat: true } : undefined,
      );
      const visible: HostJob[] = [];
      for (const row of rows) {
        if (await this.jobsPort.canReadJob(row, user?.id)) {
          visible.push(row);
        }
      }
      const items = await this.present(visible);
      if (!query.brief) return { items, ...frozen };
      return {
        items: items.map(({ result: _result, input, ...job }) => {
          const { prompt: _prompt, ...rest } = input;
          return { ...job, input: rest };
        }),
        ...frozen,
      };
    },
  });

  /**
   * Freezes the project's jobs, or unfreezes them (#Q4917): freezing
   * cancels every queued job and lets nothing but a member's own run start
   * one until it is cleared; a running job finishes. Under `prompt:manage`,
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
    use: [this.ownsJob("host:read")],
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
      // The follow-ups landing its open pull requests (#Q4696).
      const landing = job?.pullRequests?.some(
        (it) => it.state === "open" || it.state === "draft",
      )
        ? await this.lander.landingOf(row)
        : [];
      // A job with no steps reads its prompt's usual time (#Q4435).
      const usual = job?.steps ? undefined : await this.service.usualOf(row);
      const [host] = await this.hostRows.findMany({
        where: { id: { eq: row.hostId } },
        columns: ["id", "jobsTools"],
        limit: 1,
      });
      return {
        ...job,
        ...(model ? { model } : {}),
        ...(this.service.pokeable(row, host ?? undefined)
          ? { pokeable: true }
          : {}),
        ...(pokes.length ? { pokes } : {}),
        ...(usual ? { usual } : {}),
        ...(landing.length ? { landing } : {}),
      };
    },
  });

  /**
   * The log past what the caller holds, `stdout` and `stderr` in bytes. With
   * `tail`, the last `tail` bytes of stdout instead, and no stderr: what the
   * header's jobs list reads a running job's last line from (#Q4514),
   * never the whole log.
   */
  getJobLog = $action({
    use: [this.ownsJob("host:read")],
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
      const log =
        query.tail !== undefined
          ? await this.service.readTail(params.jobId, query.tail)
          : await this.service.readLog(params.jobId, query);
      return { ...log, live: !HOST_JOB_TERMINAL.includes(job.status) };
    },
  });

  cancelJob = $action({
    use: [this.ownsJob("host:read")],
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
      const job = await this.service.cancel(params.jobId, user?.id);
      const [resource] = await this.present([job]);
      return resource;
    },
  });

  /**
   * Sends a member's message to a running agent job (#Q4456): Poke, under
   * Cancel's rank, since it too only steers a job somebody already started.
   * A job's own key never reaches this route (a job key is MCP only), and
   * `job_poke` refuses one: a job never drives a job.
   */
  pokeJob = $action({
    use: [this.ownsJob("host:read")],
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
   * Land the PR (#Q4696): from the page of a job that ended, a follow-up job
   * on its pull request's branch that fixes or reruns the red checks,
   * rebases it when behind or in conflict, and leaves the merge to the
   * project's policy (`JobPullRequestLander.landByHand`). Under Poke's rank:
   * it continues work somebody already started, on its branch. Refused with
   * the reason: the job still runs, the pull request is not one Lore lands,
   * a follow-up is already at work on it or they are spent, the project has
   * no Agent host, or Prompts is off.
   */
  landJobPullRequest = $action({
    use: [this.ownsJob("host:read")],
    method: "POST",
    path: "/jobs/:jobId/pull-requests/:number/land",
    schema: {
      params: z.object({ jobId: z.uuid(), number: z.integer().min(1) }),
      body: z.object({
        /**
         * What the member asks of the follow-up, read before its steps.
         */
        note: z.string().max(2000).optional(),
      }),
      response: z.object({ jobId: z.uuid() }),
    },
    handler: async ({ params, body, user }) => {
      const row = this.owned.get<HostJob>();
      const started = await this.lander.landByHand({
        job: row,
        number: params.number,
        ...(body.note ? { note: body.note } : {}),
        ...(user?.id ? { startedBy: user.id } : {}),
      });
      return { jobId: started.id };
    },
  });

  /**
   * Land the PR by its number (#Q5087): the job is the newest of its
   * branch, then the same follow-up as {@link landJobPullRequest}, under
   * the same rank. The twin of `job_pull_request_land` and `lore job land`.
   */
  landProjectPullRequest = $action({
    use: [$ownsProject({ param: "projectId", requires: "host:read" })],
    method: "POST",
    path: "/projects/:projectId/pull-requests/:number/land",
    schema: {
      params: z.object({
        projectId: z.integer(),
        number: z.integer().min(1),
      }),
      body: z.object({
        /**
         * What the member asks of the follow-up, read before its steps.
         */
        note: z.string().max(2000).optional(),
      }),
      response: z.object({ jobId: z.uuid() }),
    },
    handler: async ({ params, body, user }) => {
      const started = await this.lander.landPullRequestByHand({
        projectId: params.projectId,
        number: params.number,
        ...(body.note ? { note: body.note } : {}),
        ...(user?.id ? { startedBy: user.id } : {}),
      });
      return { jobId: started.id };
    },
  });

  /**
   * Every job of a machine, newest first, whatever its project (#Q4524):
   * the Jobs tab of the host's console.
   *
   * Gated by the host's **home** project, at `host:read`, where every other
   * read of a job is gated by the job's own. So a job of a project the
   * reader holds no `host:read` in is answered by what the machine knows
   * alone: see `hostMachineJobSchema`.
   */
  listHostJobs = $action({
    use: [this.ownsHost("host:read")],
    method: "GET",
    path: "/hosts/:hostId/jobs",
    schema: {
      params: z.object({ hostId: z.uuid() }),
      query: z.object({ limit: z.integer().min(1).max(500).optional() }),
      response: z.object({ items: z.array(hostMachineJobSchema) }),
    },
    handler: async ({ query, user }) => {
      const host = this.owned.get<Host>();
      const rows = await this.service.listOn(host.id, query.limit ?? 100);
      return { items: await this.presentOnMachine(rows, user) };
    },
  });

  /**
   * Stops a job of the machine, another project's included (#Q4524), under
   * `host:update` in the host's home project: the machine is its operator's,
   * and stopping a job reads nothing of it. A job that ran elsewhere is a
   * 404, so the route never reaches past its host.
   */
  cancelHostJob = $action({
    use: [this.ownsHost("host:update")],
    method: "POST",
    path: "/hosts/:hostId/jobs/:jobId/cancel",
    schema: {
      params: z.object({ hostId: z.uuid(), jobId: z.uuid() }),
      response: hostMachineJobSchema,
    },
    handler: async ({ params, user }) => {
      const host = this.owned.get<Host>();
      const job = await this.service.getRow(params.jobId);
      if (job.hostId !== host.id) {
        throw new NotFoundError("No such job");
      }
      const cancelled = await this.service.cancel(job.id, user.id);
      const [row] = await this.presentOnMachine([cancelled], user);
      return row;
    },
  });

  /**
   * Rows as a machine's console shows them to `user`: the project behind
   * each in one query, the reader's permissions computed once per project,
   * and the project's own half only where they hold `host:read`.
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
      const can = await this.hostService.hostPermissionsIn(projectId, user);
      if (can.includes("host:read")) {
        readable.add(projectId);
      }
    }
    const rowOpen = new Map<string, boolean>();
    for (const row of rows) {
      const open =
        readable.has(row.projectId) &&
        (await this.jobsPort.canReadJob(row, user.id));
      rowOpen.set(row.id, open);
    }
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
    return rows.map((row) => {
      const project = projectList.find((it) => it.id === row.projectId);
      const open = rowOpen.get(row.id) === true;
      const starter = people.find((it) => it.id === row.startedBy)?.username;
      return {
        id: row.id,
        kind: row.kind,
        status: row.status,
        queuedAt: row.queuedAt,
        ...(row.startedAt ? { startedAt: row.startedAt } : {}),
        ...(row.endedAt ? { endedAt: row.endedAt } : {}),
        ...(row.turns != null ? { turns: row.turns } : {}),
        ...(row.inputTokens != null ? { inputTokens: row.inputTokens } : {}),
        ...(row.outputTokens != null ? { outputTokens: row.outputTokens } : {}),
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
   * Rows as resources, the host slugs and starter names in one query each.
   */
  public async present(rows: HostJob[]): Promise<HostJobResource[]> {
    const hostIds = [...new Set(rows.map((row) => row.hostId))];
    const starterIds = [
      ...new Set(rows.flatMap((row) => (row.startedBy ? [row.startedBy] : []))),
    ];
    const hostList = hostIds.length
      ? await this.hostRows.findMany({
          where: { id: { inArray: hostIds } },
          columns: ["id", "slug", "jobsResult"],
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
    // Their pull requests, from Lore's rows (#Q4369): no read for a job with
    // no source or a project not connected.
    const pullRequests = await this.pullRequests.ofJobs(rows);
    const now = this.dateTime.nowMillis();
    return rows.map((row) => ({
      ...(pullRequests.has(row.id)
        ? { pullRequests: pullRequests.get(row.id) }
        : {}),
      ...(steps.has(row.id) ? { steps: steps.get(row.id) } : {}),
      // The pace of a running job's steps, and its ceiling warning (#Q4436).
      ...this.paceOf(row, steps.get(row.id), now),
      // Every step done, and still running an hour on (#Q4910).
      ...this.overrunOf(row, steps.get(row.id), now),
      id: row.id,
      projectId: row.projectId,
      hostId: row.hostId,
      hostSlug: hostList.find((host) => host.id === row.hostId)?.slug,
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
      hostReturnsResult:
        hostList.find((host) => host.id === row.hostId)?.jobsResult ??
        undefined,
    }));
  }
}
