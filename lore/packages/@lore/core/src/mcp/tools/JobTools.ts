import { $inject } from "alepha";
import { $tool } from "alepha/mcp";
import { $repository } from "alepha/orm";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { HostJobController } from "../../api/controllers/HostJobController.ts";
import { pullRequests } from "../../api/entities/pullRequests.ts";
import { JobKeyService } from "../../api/services/JobKeyService.ts";
import { LandingBatchService } from "../../api/services/LandingBatchService.ts";
import {
  jobGetParamsSchema,
  jobGetResultSchema,
  jobIdParamsSchema,
  jobListParamsSchema,
  jobListResultSchema,
  jobFreezeResultSchema,
  jobPokeParamsSchema,
  jobProjectParamsSchema,
  jobPullRequestLandParamsSchema,
  jobPullRequestLandResultSchema,
  landingSkipParamsSchema,
  landingSkipResultSchema,
} from "../schemas/jobSchemas.ts";
import { ProjectTools } from "./ProjectTools.ts";

/**
 * A project's host jobs, for agents (#Q3984): the twins of `lore job list`,
 * `lore job get`, `lore job cancel` and `lore job poke` (#Q4456), and of
 * `lore job freeze` and `unfreeze` (#Q4917), and of `lore job land`
 * (#Q5087). Each goes through the job page's own action, gated on
 * `machine:read` in the job's project, the freeze on `prompt:manage`.
 */
export class JobTools {
  protected readonly jobs = $inject(HostJobController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly keys = $inject(JobKeyService);
  protected readonly batches = $inject(LandingBatchService);
  protected readonly pullRequestRows = $repository(pullRequests);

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

  job_get = $tool({
    title: "Read a host job",
    description:
      "One host job: what it ran (agent, model, workspace, prompt, timeout), its status, exit code and reason, and with `log` its output so far.",
    annotations: { readOnlyHint: true },
    schema: { params: jobGetParamsSchema, result: jobGetResultSchema },
    handler: async ({ params }) => {
      const job = await this.jobs.getJob({ params: { jobId: params.id } });
      if (!params.log) return job;
      const log = await this.jobs.getJobLog({
        params: { jobId: params.id },
        query: {},
      });
      return { ...job, stdout: log.stdout, stderr: log.stderr };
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
    title: "Land a job's pull request",
    description:
      "Land the PR: starts a follow-up job on the branch of a pull request an agent job opened and left open (red checks, a conflict with its base, behind, or waiting), which fixes the failing checks, rebases, and lets the project's merge policy merge it. Answers the follow-up's job id. Refused with the reason: the pull request is not a job's or is a draft, closed or merged, a job still works its branch, a follow-up is already at work on it, it had 3 follow-ups already, the project is not connected to GitHub or has no Agent host. Needs host:read. Under a job's own key, only a chat agent's call, as its member.",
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
      const key = await this.keys.current();
      const projectId = await this.projects.resolveProjectId(
        params.project,
        params.project_name,
      );
      const batch = await this.batches.openOf(projectId);
      if (!key || !batch || batch.jobId !== key.jobId) {
        throw new ForbiddenError(
          "Only the job landing the project's open batch records a skip",
        );
      }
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
