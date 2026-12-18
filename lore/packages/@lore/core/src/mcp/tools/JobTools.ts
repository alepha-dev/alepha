import { $inject } from "alepha";
import { $tool } from "alepha/mcp";
import { $repository } from "alepha/orm";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { HostJobController } from "../../api/controllers/HostJobController.ts";
import { ProjectMachineController } from "../../api/controllers/ProjectMachineController.ts";
import { hostJobs } from "../../api/entities/hostJobs.ts";
import { pullRequests } from "../../api/entities/pullRequests.ts";
import { stalledPullRequestsResponseSchema } from "../../api/schemas/stalledPullRequestsResponseSchema.ts";
import { HostJobService } from "../../api/services/HostJobService.ts";
import { JobKeyService } from "../../api/services/JobKeyService.ts";
import { JobPullRequestLander } from "../../api/services/JobPullRequestLander.ts";
import { LandingBatchService } from "../../api/services/LandingBatchService.ts";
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
  jobPullRequestLandParamsSchema,
  jobPullRequestLandResultSchema,
  landingHoldParamsSchema,
  landingHoldResultSchema,
  landingSkipParamsSchema,
  landingSkipResultSchema,
} from "../schemas/jobSchemas.ts";
import { ProjectTools } from "./ProjectTools.ts";

/**
 * A project's host jobs, for agents (#Q3984): the twins of `lore job list`,
 * `lore job get`, `lore job cancel`, `lore job move` (#Q5293) and
 * `lore job poke` (#Q4456), and of
 * `lore job freeze` and `unfreeze` (#Q4917), and of `lore job land`
 * (#Q5087). Each goes through the job page's own action, gated on
 * `machine:read` in the job's project, the freeze on `prompt:manage`.
 */
export class JobTools {
  protected readonly jobs = $inject(HostJobController);
  protected readonly jobService = $inject(HostJobService);
  protected readonly machines = $inject(ProjectMachineController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly keys = $inject(JobKeyService);
  protected readonly batches = $inject(LandingBatchService);
  protected readonly pullRequestRows = $repository(pullRequests);
  protected readonly hostJobs = $repository(hostJobs);
  protected readonly lander = $inject(JobPullRequestLander);

  job_list = $tool({
    title: "List host jobs",
    description:
      "The project's host jobs, newest first: agent jobs (an agent CLI on an Agent host) and capability checks, each with its status (queued, running, succeeded, failed, cancelled, timed_out), its host, who started it and what it is about. Readable by members whose rank grants host:read.",
    annotations: { readOnlyHint: true },
    schema: { params: jobListParamsSchema, result: jobListResultSchema },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const { items, frozenAt } = await this.jobs.listProjectJobs({
        params: { projectId },
        query: { limit: params.status ? 500 : (params.limit ?? 50) },
      });
      const kept = params.status
        ? items.filter((item) => item.status === params.status)
        : items;
      return {
        jobs: kept
          .slice(0, params.limit ?? 50)
          .map(({ input: _input, ...rest }) => rest),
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
      "One host job: what it ran (agent, model, workspace, prompt, timeout), its status, exit code and reason, and with `log` (or `after_stdout` / `after_stderr`) its bounded output chunk with `next` byte offsets and `more` flag for paging large logs.",
    annotations: { readOnlyHint: true },
    schema: { params: jobGetParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      const job = await this.jobs.getJob({ params: { jobId: params.id } });
      const wantLog =
        params.log ??
        (params.after_stdout !== undefined ||
          params.after_stderr !== undefined);
      if (!wantLog) return job;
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
      "Stops a host job: a queued one ends at once, a running one is killed on its host and ends cancelled.",
    schema: { params: jobIdParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      return this.jobs.cancelJob({ params: { jobId: params.id } });
    },
  });

  job_move = $tool({
    title: "Move a queued host job to another machine",
    description:
      "Moves a host job that is still queued to another machine of its project, its own or one lent to it, that runs jobs: one a busy or offline machine holds back. Refused once the job runs, and when the target cannot run it (jobs off, not lent, the job's agent missing or signed out there), with the reason. A chat's turn, a resumed conversation or a continued worktree stays on its machine. Only this job moves: a prompt's machine pin is unchanged. Needs host:read. Refused under a job's own key: a job never drives a job.",
    schema: { params: jobMoveParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      if (await this.keys.current()) {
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
      "Sends a message to a running agent job. Claude Code reads it after the tool call it is running, or at once when it sits waiting on a background task; Copilot CLI stops the tool call it is running, a hanging command included, and reads it at once. On Claude Code it does not unblock a command that hangs: job_cancel does. Claude Code and Copilot CLI jobs, on a host whose Bay reads messages for that agent. Without `message`, the Wake up preset. Refused under a job's own key: a job never drives a job.",
    schema: { params: jobPokeParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      if (await this.keys.current()) {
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

  job_pull_request_land = $tool({
    title: "Land a pull request",
    description:
      "Land the PR: lands a pull request an agent job opened and left open, or a member's own (one no job opened, a session's included), now, without the five-minute wait, with the project's other ready pull requests. A lone one green and clean is merged (or given auto-merge, by the project's policy); otherwise one batch opens and the landing job stacks it into one landing pull request, the note shown under this pull request. Clears a landing run's skip on it. Answers what Lore did and the landing job. Refused with the reason: the pull request is unknown to Lore, a draft, closed or merged, a fork's, into another branch, on a job's branch no job opened, a job still works its branch, a batch is landing (named), the project leaves its pull requests for review, is not connected to a repository or has no Agent host. Needs host:read. Under a job's own key, only a chat agent's call, as its member.",
    schema: {
      params: jobPullRequestLandParamsSchema,
      result: jobPullRequestLandResultSchema,
    },
    handler: async ({ params }) => {
      const key = await this.keys.current();
      if (key) {
        if (!this.keys.isChatCallTo(key, ["job_pull_request_land"])) {
          throw new ForbiddenError(
            "An agent job cannot land a pull request: a job never starts a job",
          );
        }
      }
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.jobs.landProjectPullRequest({
        params: { projectId, number: params.number },
        body: params.note ? { note: params.note } : {},
      });
    },
  });

  /**
   * Land now (#Q5101): the project's ready job pull requests, without the
   * wait. The twin of `lore job land-now`.
   */
  job_landing_now = $tool({
    title: "Land the job pull requests now",
    description:
      "Land now: the project's ready job pull requests land without the five-minute wait. A lone one green and clean is merged (or given auto-merge, by the project's policy); otherwise one batch opens and the landing job stacks it into one landing pull request. Answers what Lore did and the landing job. Refused with the reason: a batch is landing (named), nothing is ready, the project leaves its pull requests for review, is not connected to a repository or has no Agent host. Needs host:read. Under a job's own key, only a chat agent's call, as its member.",
    schema: {
      params: jobLandingNowParamsSchema,
      result: jobLandingNowResultSchema,
    },
    handler: async ({ params }) => {
      const key = await this.keys.current();
      if (key && !this.keys.isChatCallTo(key, ["job_landing_now"])) {
        throw new ForbiddenError(
          "An agent job cannot land pull requests: a job never starts a job",
        );
      }
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.jobs.landNow({ params: { projectId } });
    },
  });

  /**
   * The pull requests nothing moves (#Q5203, #Q5205). The twin of `lore job
   * stalled`.
   */
  job_stalled = $tool({
    title: "List the stalled pull requests",
    description:
      "The project's pull requests into its default branch that nothing will move on its own: a job's draft its job left (`unfinished`), a job's pull request whose job did not succeed (`failed`), a ready one no landing wait took (`idle`), or one modifying `.github/workflows/` (`workflows`, which Lore's GitHub App cannot push or merge). Each with its reason, checks and mergeable state, oldest first. Land one with job_pull_request_land, or merge/close it on GitHub. Needs host:read.",
    schema: {
      params: jobProjectParamsSchema,
      result: stalledPullRequestsResponseSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.jobs.listStalledPullRequests({ params: { projectId } });
    },
  });

  /**
   * The landing job records a source it left out (#Q5100). Its key only, on
   * a source of its own batch: nothing else decides what a batch skips.
   */
  landing_skip = $tool({
    title: "Skip a source of the landing batch",
    description:
      "Records that the landing job left a pull request of its batch out of the landing pull request: its commits dropped, its quests commented on. Lore keeps it out of the next batches until its branch moves, or until a member asks to land it. Only the key of the job landing the project's open batch may call it, on a pull request of that batch.",
    schema: {
      params: landingSkipParamsSchema,
      result: landingSkipResultSchema,
    },
    handler: async ({ params }) => {
      const batch = await this.ownBatch(params, "records a skip");
      const projectId = batch.projectId;
      const row = await this.pullRequestRows.findOne({
        where: { projectId: { eq: projectId }, number: { eq: params.number } },
      });
      const skipped = row
        ? await this.batches.skip(batch.id, row.id, params.reason)
        : undefined;
      if (!skipped) {
        throw new BadRequestError(
          `Pull request #${params.number} is not a source of the open landing batch`,
        );
      }
      return { number: params.number, skipped: true as const };
    },
  });

  /**
   * The landing job records that the base branch is red on the check its
   * landing pull request fails (#Q5118): Lore holds the batch, counts no
   * run and gives nothing up, until a merge into the base resumes it.
   */
  landing_hold = $tool({
    title: "Hold the landing batch while the base is red",
    description:
      "Records that the landing pull request is red because the base branch fails the same check: Lore holds the open batch, counts this run against none of its retries, skips none of its sources, and runs it again once the base branch receives a merge. Only the key of the job landing the project's open batch may call it.",
    schema: {
      params: landingHoldParamsSchema,
      result: landingHoldResultSchema,
    },
    handler: async ({ params }) => {
      const batch = await this.ownBatch(params, "holds it");
      if (!(await this.batches.hold(batch.id, params.reason))) {
        throw new BadRequestError("The landing batch is no longer open");
      }
      return { held: true as const };
    },
  });

  /**
   * The open batch the calling key lands, adopting a run that started
   * queued behind another; refused under any other key or none.
   */
  protected async ownBatch(
    params: { project?: number; project_name?: string },
    act: string,
  ) {
    const key = await this.keys.current();
    const projectId = await this.projects.resolveProjectId(
      params.project,
      params.project_name,
    );
    const open = await this.batches.openOf(projectId);
    let batch = key && open?.jobId === key.jobId ? open : undefined;
    if (key && open && !batch) {
      // A run that started queued behind another is adopted here, by the
      // batch its job names as its subject.
      const keyJob = await this.hostJobs.findOne({
        where: { id: { eq: key.jobId } },
      });
      const adopted = keyJob ? await this.lander.batchOfRun(keyJob) : undefined;
      if (adopted?.id === open.id) batch = adopted;
    }
    if (!key || !batch) {
      throw new ForbiddenError(
        `Only the job landing the project's open batch ${act}`,
      );
    }
    return batch;
  }

  job_freeze = $tool({
    title: "Freeze a project's jobs",
    description:
      "Freezes the project's jobs, to release or upgrade a host in peace: every queued job is cancelled (answers how many), and until job_unfreeze nothing starts a job but a member's own run (Run on a prompt, prompt_run, agent_run, a chat turn, Land the PR). Refused: every prompt trigger, the pull request lander's follow-ups, a job's chain. A running job finishes; quests are untouched. Needs prompt:manage. Refused under a job's own key.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: jobProjectParamsSchema, result: jobFreezeResultSchema },
    handler: async ({ params }) => this.setFrozen(params, true),
  });

  job_unfreeze = $tool({
    title: "Unfreeze a project's jobs",
    description:
      "Unfreezes the project's jobs: triggers and follow-ups start jobs again. Nothing cancelled by the freeze is replayed. Needs prompt:manage. Refused under a job's own key.",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: { params: jobProjectParamsSchema, result: jobFreezeResultSchema },
    handler: async ({ params }) => this.setFrozen(params, false),
  });

  protected async setFrozen(
    params: { project?: number; project_name?: string },
    frozen: boolean,
  ) {
    if (await this.keys.current()) {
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
