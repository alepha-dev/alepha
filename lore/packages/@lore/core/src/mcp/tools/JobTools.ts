import { $inject, Alepha } from "alepha";
import { $tool } from "alepha/mcp";
import { currentUserAtom } from "alepha/security";
import { ForbiddenError } from "alepha/server";

import { HostJobController } from "../../api/controllers/HostJobController.ts";
import { ProjectMachineController } from "../../api/controllers/ProjectMachineController.ts";
import { HostJobs } from "../../api/services/HostJobs.ts";
import { HostJobService } from "../../api/services/HostJobService.ts";
import { JobKeyService } from "../../api/services/JobKeyService.ts";
import {
  jobGetParamsSchema,
  jobGetResultSchema,
  jobIdParamsSchema,
  jobListParamsSchema,
  jobListResultSchema,
  jobFreezeResultSchema,
  jobMoveParamsSchema,
  jobPokeParamsSchema,
  jobProjectParamsSchema,
  jobLandingNowParamsSchema,
  jobLandingNowResultSchema,
} from "../schemas/jobSchemas.ts";
import { ProjectTools } from "./ProjectTools.ts";

/**
 * A project's host jobs, for agents (#Q3984): the twins of `lore job list`,
 * `lore job get`, `lore job cancel`, `lore job move` (#Q5293) and
 * `lore job poke` (#Q4456), and of
 * `lore job freeze` and `unfreeze` (#Q4917), and of `lore job land-now`
 * (#Q5101). Each goes through the job page's own action, gated on
 * `machine:read` in the job's project, the freeze on `prompt:manage`.
 */
export class JobTools {
  protected readonly jobs = $inject(HostJobController);
  protected readonly alepha = $inject(Alepha);
  protected readonly jobService = $inject(HostJobService);
  protected readonly jobsPort = $inject(HostJobs);
  protected readonly machines = $inject(ProjectMachineController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly keys = $inject(JobKeyService);

  job_list = $tool({
    title: "List host jobs",
    description:
      "The project's host jobs, newest first: agent jobs (an agent CLI on an Agent host) and capability checks, each with its status (queued, running, succeeded, failed, cancelled, timed_out), its host, who started it and what it is about. A running job with `awaitsMachine` was sent to its machine, which has not picked it up (offline, most often). Neither the prompt nor the agent's reply is listed: job_get reads one job whole. Readable by members whose rank grants host:read.",
    annotations: { readOnlyHint: true },
    schema: { params: jobListParamsSchema, result: jobListResultSchema },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      // The brief list, filtered on status in the query (#Q5889): the
      // whole rows carried every prompt and reply, up to 128 KB each, and a
      // status filter read 500 of them to keep a few.
      const { items, frozenAt } = await this.jobs.listProjectJobs({
        params: { projectId },
        query: {
          limit: params.limit ?? 50,
          brief: true,
          ...(params.status ? { status: params.status } : {}),
        },
      });
      return {
        jobs: items.map(({ input: _input, result: _result, ...rest }) => rest),
        ...(frozenAt ? { frozenAt } : {}),
      };
    },
  });

  /**
   * Maximum raw UTF-8 bytes of job log returned by one MCP `job_get` call
   * (#Q5535): half of `HostJobService.READ_LOG_MAX_BYTES` because MCP
   * `tools/call` serializes structured results twice (double-escaped in
   * `content[0].text` plus `structuredContent`), keeping multi-MB NDJSON
   * transcripts well under the 5 MB `response.too-large` limit and the
   * 200 ms `loop.blocked` threshold.
   */
  public static readonly READ_LOG_MAX_BYTES = 512 * 1024;

  job_get = $tool({
    title: "Read a host job",
    description:
      "One host job: what it ran (agent, model, workspace, prompt, timeout), its status, exit code and reason, `awaitsMachine` while its machine has not picked it up (offline, most often: it waits, and can be cancelled at once or moved), `waitReason` for a queued one held back (no free machine, or a machine kept for an exclusive CI job, named with its project), and with `log` (or `after_stdout` / `after_stderr`) its bounded output chunk with `next` byte offsets and `more` flag for paging large logs.",
    annotations: { readOnlyHint: true },
    schema: { params: jobGetParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      const job = await this.jobs.getJob({ params: { jobId: params.id } });
      const wantLog =
        params.log ??
        (params.after_stdout !== undefined ||
          params.after_stderr !== undefined);
      if (!wantLog) return job;
      const me = this.alepha.store.get(currentUserAtom);
      if (
        !(await this.jobsPort.canReadJobLog(
          await this.jobService.getRow(params.id),
          me?.id,
        ))
      ) {
        throw new ForbiddenError(HostJobs.LOG_REFUSED);
      }
      // Access is already verified by `this.jobs.getJob` above (`ownsJob` +
      // `canReadJob`). Reading in-process through `HostJobService.readLog`
      // avoids repeating `host_jobs` lookups and re-decompressing archived
      // logs on every HTTP chunk (#Q5494), while bounding each MCP call so
      // dual `content` + `structuredContent` serialization stays under
      // `response.too-large` and `loop.blocked` (#Q5535).
      const log = await this.jobService.readLog(
        params.id,
        {
          stdout: params.after_stdout,
          stderr: params.after_stderr,
        },
        { maxBytes: JobTools.READ_LOG_MAX_BYTES },
      );
      return {
        ...job,
        stdout: log.stdout,
        stderr: log.stderr,
        next: log.next,
        more: log.more,
      };
    },
  });

  job_cancel = $tool({
    title: "Cancel a host job",
    description:
      "Stops a host job: a queued one ends at once, and so does one its machine has not picked up, a running one is killed on its host and ends cancelled. In a chat, cancelling a running job waits for the member's confirmation.",
    schema: { params: jobIdParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      return this.jobs.cancelJob({ params: { jobId: params.id } });
    },
  });

  job_move = $tool({
    title: "Move a waiting host job to another machine",
    description:
      "Moves a host job that is still queued, or that its machine has not picked up (`awaitsMachine`), to another machine of its project, its own or one lent to it, that runs jobs: one a busy or offline machine holds back. Refused once the job runs, and when the target cannot run it (jobs off, not lent, the job's agent missing or signed out there), with the reason. A chat's turn, a resumed conversation or a continued worktree stays on its machine. Only this job moves: a prompt's machine pin is unchanged. Needs host:read. Refused under a job's own key: a job never drives a job, a chat bot's call aside, as its member.",
    schema: { params: jobMoveParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      const key = await this.keys.current();
      if (key && !this.keys.isChatCallTo(key, ["job_move"])) {
        throw new ForbiddenError(
          "An agent job cannot move a job: a job never drives a job",
        );
      }
      const job = await this.jobs.getJob({ params: { jobId: params.id } });
      const machine = await this.machines.getMachine({
        params: { projectId: job.projectId, machine: params.machine },
      });
      return this.jobs.moveJob({
        params: { jobId: params.id },
        body: { machineId: machine.id },
      });
    },
  });

  job_poke = $tool({
    title: "Poke a running host job",
    description:
      "Sends a message to a running agent job. Claude Code reads it after the tool call it is running, or at once when it sits waiting on a background task; Copilot CLI stops the tool call it is running, a hanging command included, and reads it at once. On Claude Code it does not unblock a command that hangs: job_cancel does. Claude Code and Copilot CLI jobs, on a host whose Bay reads messages for that agent. Without `message`, the Wake up preset. Refused under an agent job's own key: a job never drives a job.",
    schema: { params: jobPokeParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      const key = await this.keys.current();
      if (key && !this.keys.isChatCall(key)) {
        throw new ForbiddenError(
          "An agent job cannot poke a job: a job never drives a job",
        );
      }
      return this.jobs.pokeJob({
        params: { jobId: params.id },
        body: params.message ? { message: params.message } : {},
      });
    },
  });

  /**
   * Land now (#Q5101, #E246): the project's Quest Flow branches, without the
   * wait. The twin of `lore job land-now`.
   */
  job_landing_now = $tool({
    title: "Land now",
    description:
      "Land now: starts the landing job without the five-minute wait, under either policy. It stacks the project's landing epics' `e/<n>` and loose quests' `q/<id>` branches on `lore/land`, verifies them once and fast-forwards the default branch. Answers the landing job. Refused with the reason: a landing job is already queued or running, nothing waits to land, or the project has no Agent host. Needs host:read. Under a job's own key, only a bot's call, as its member.",
    schema: {
      params: jobLandingNowParamsSchema,
      result: jobLandingNowResultSchema,
    },
    handler: async ({ params }) => {
      const key = await this.keys.current();
      if (key && !this.keys.isChatCallTo(key, ["job_landing_now"])) {
        throw new ForbiddenError(
          "An agent job cannot start a landing: a job never starts a job",
        );
      }
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.jobs.landNow({ params: { projectId } });
    },
  });

  job_freeze = $tool({
    title: "Freeze a project's jobs",
    description:
      "Freezes the project's jobs, to release or upgrade a host in peace: every job that waits is cancelled, queued or sent to a machine that has not picked it up (answers how many), and until job_unfreeze nothing starts a job but a member's own run (Run on a prompt, prompt_run, agent_run, a chat turn, Land now). Refused: every prompt trigger, the Lander's own landing runs, a job's chain. A running job finishes; quests are untouched. Needs prompt:manage. Refused under an agent job's own key.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: jobProjectParamsSchema, result: jobFreezeResultSchema },
    handler: async ({ params }) => this.setFrozen(params, true),
  });

  job_unfreeze = $tool({
    title: "Unfreeze a project's jobs",
    description:
      "Unfreezes the project's jobs: triggers and follow-ups start jobs again. Nothing cancelled by the freeze is replayed. Needs prompt:manage. Refused under an agent job's own key.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: jobProjectParamsSchema, result: jobFreezeResultSchema },
    handler: async ({ params }) => this.setFrozen(params, false),
  });

  protected async setFrozen(
    params: { project?: number; project_name?: string },
    frozen: boolean,
  ) {
    const key = await this.keys.current();
    if (key && !this.keys.isChatCall(key)) {
      throw new ForbiddenError(
        "An agent job cannot freeze jobs: a job never drives a job",
      );
    }
    const projectId = await this.projects.resolveProjectId(
      params.project,
      params.project_name,
    );
    return this.jobs.setJobsFrozen({
      params: { projectId },
      body: { frozen },
    });
  }
}
