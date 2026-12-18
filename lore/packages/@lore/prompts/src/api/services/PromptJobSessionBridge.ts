import {
  type HostJobSummary,
  type JobSessionPromptBridge,
  type JobSessionResumeInput,
  JobSessions,
  ProjectSecurityService,
  PromptRegistry,
  PullRequestStateService,
} from "@lore/core/api";
import { HOST_JOB_TERMINAL, hostJobs } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { AgentRunService } from "./AgentRunService.ts";
import { ContextLimitContinuation } from "./ContextLimitContinuation.ts";
import { PromptRunService } from "./PromptRunService.ts";
import { PromptService } from "./PromptService.ts";

/**
 * Connects `@lore/chat` to `@lore/prompts` through core's `JobSessions` port
 * for mid-run steering permission checks (`prompt.permission`) and
 * reply-to-resume on ended `Job` Agent Sessions (#E236, #Q5598).
 */
export class PromptJobSessionBridge implements JobSessionPromptBridge {
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly prompts = $inject(PromptService);
  protected readonly registry = $inject(PromptRegistry);
  protected readonly runs = $inject(PromptRunService);
  protected readonly agentRuns = $inject(AgentRunService);
  protected readonly pullRequests = $inject(PullRequestStateService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly jobs = $repository(hostJobs);

  constructor() {
    this.jobSessions.registerPromptBridge(this);
  }

  public async permissionForJob(
    projectId: number,
    job: HostJobSummary,
  ): Promise<string> {
    if (!job.prompt) {
      return job.subjectType === AgentRunService.SUBJECT
        ? "prompt:manage"
        : "machine:update";
    }
    try {
      const { prompt } = await this.prompts.getForRun(projectId, job.prompt);
      return prompt.permission;
    } catch {
      return this.registry.get(job.prompt)?.permission ?? "machine:update";
    }
  }

  public async resumeFromReply(
    input: JobSessionResumeInput,
  ): Promise<{ jobId: string; roomId?: string }> {
    const { projectId, job, user, replyText, replyMessageId } = input;
    if (!HOST_JOB_TERMINAL.includes(job.status)) {
      throw new BadRequestError(
        `Job ${job.id} is still ${job.status}: wait for it to finish before resuming`,
      );
    }

    // Refuse cleanly when the write branch's pull request was already merged
    // or closed (#E236 Review Decision 4).
    const row = await this.jobs.findOne({ where: { id: { eq: job.id } } });
    if (row && row.input.source?.mode === "write" && row.input.source.branch) {
      const prs = (await this.pullRequests.ofJobs([row])).get(row.id) ?? [];
      if (
        prs.length > 0 &&
        prs.every((pr) => pr.state === "merged" || pr.state === "closed")
      ) {
        const stateLabel = prs.every((pr) => pr.state === "merged")
          ? "merged"
          : "closed";
        throw new BadRequestError(
          `Cannot resume this Job session: branch "${row.input.source.branch}" was already ${stateLabel}. Start a new prompt run instead.`,
        );
      }
    }

    const hitContextLimit = ContextLimitContinuation.isContextLimitFailure(job);
    const freshSession = Boolean(input.freshSession || hitContextLimit);

    if (job.prompt) {
      const out = await this.runs.run(
        projectId,
        user,
        job.prompt,
        {
          continue: job.id,
          allowSucceeded: true,
          ...(freshSession ? { freshSession: true } : {}),
          continuationNote: replyText,
          replyMessageId,
        },
        { kind: "hand" },
      );
      if (!out.jobId) {
        throw new BadRequestError(
          out.heldFor ??
            "Could not start a continuation run for this Job session",
        );
      }
      return {
        jobId: out.jobId,
        ...(out.roomId ? { roomId: out.roomId } : {}),
      };
    }

    if (job.subjectType === AgentRunService.SUBJECT) {
      if (
        !(await this.projectSecurity.holds(projectId, user.id, "prompt:manage"))
      ) {
        throw new ForbiddenError(
          "Resuming an agent-run Job session requires the prompt:manage permission",
        );
      }
      const out = await this.agentRuns.run(
        projectId,
        user,
        {
          text: replyText,
          continue: job.id,
        },
        {
          allowSucceeded: true,
          replyMessageId,
          freshSession,
        },
      );
      return {
        jobId: out.jobId,
        ...(out.roomId ? { roomId: out.roomId } : {}),
      };
    }

    throw new BadRequestError("This Job session cannot be resumed by reply");
  }
}
