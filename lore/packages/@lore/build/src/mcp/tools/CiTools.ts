import { JobKeyService } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { $inject, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $tool } from "alepha/mcp";
import { ForbiddenError } from "alepha/server";

import { CiPipelineController } from "../../api/controllers/CiPipelineController.ts";
import { CiRunController } from "../../api/controllers/CiRunController.ts";
import type { CiRunStatus } from "../../api/schemas/ciRunValues.ts";
import { CiOrchestratorService } from "../../api/services/CiOrchestratorService.ts";
import {
  ciCancelParamsSchema,
  ciDispatchParamsSchema,
  ciJobLogsParamsSchema,
  ciPipelineCreateParamsSchema,
  ciPipelineListParamsSchema,
  ciPipelineUpdateParamsSchema,
  ciRerunParamsSchema,
  ciRunGetParamsSchema,
  ciRunListParamsSchema,
  ciRunParamsSchema,
} from "../schemas/ciSchemas.ts";

/**
 * MCP tools for Lore CI (#E231, #Q5509), 1:1 with `lore ci` CLI commands plus
 * the job-key-only `ci_run` tool that lets autonomous `ak_lorejob_*` write-lane
 * jobs spawn/promote child CI runs inside their own write slot.
 */
export class CiTools {
  public static readonly MAX_LOG_BYTES = 64 * 1024;
  public static readonly MAX_WAIT_SECONDS = 30;
  /**
   * The longest `ci_run` goes without reading the run it waits for.
   */
  public static readonly MAX_TICK_SECONDS = 5;

  protected readonly pipelines = $inject(CiPipelineController);
  protected readonly runs = $inject(CiRunController);
  protected readonly orchestrator = $inject(CiOrchestratorService);
  protected readonly projects = $inject(ProjectTools);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly dt = $inject(DateTimeProvider);

  protected readonly anything = z.record(z.text(), z.any());

  protected async target(params: {
    project?: number;
    project_name?: string;
  }): Promise<{ projectId: number }> {
    const projectId = await this.projects.resolveProjectId(
      params.project,
      params.project_name,
    );
    return { projectId };
  }

  /**
   * Whether a run still has something to wait for.
   */
  protected isLive(status: CiRunStatus): boolean {
    return status === "queued" || status === "running";
  }

  protected filterLogOutput(
    stdout: string,
    options: { step?: string; tail?: number },
  ): { text: string; truncated: boolean } {
    let lines = stdout.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === "") {
      lines.pop();
    }

    if (options.step !== undefined && options.step.trim() !== "") {
      const needle = options.step.trim().toLowerCase();
      const filtered: string[] = [];
      let inMatch = false;
      for (const line of lines) {
        const start = /^::group::(\d+):(.*)$/.exec(line);
        if (start) {
          inMatch =
            start[1] === needle ||
            (start[2] ?? "").toLowerCase().includes(needle);
          if (inMatch) filtered.push(line);
          continue;
        }
        const end = /^::endgroup::(\d+):(-?\d+):(\d+)$/.exec(line);
        if (end) {
          if (inMatch) filtered.push(line);
          inMatch = false;
          continue;
        }
        if (inMatch) filtered.push(line);
      }
      lines = filtered;
    }

    if (options.tail !== undefined && lines.length > options.tail) {
      lines = lines.slice(lines.length - options.tail);
    }

    const joined = lines.join("\n");
    const buf = Buffer.from(joined, "utf8");
    if (buf.byteLength <= CiTools.MAX_LOG_BYTES) {
      return { text: joined, truncated: false };
    }
    // Keep the tail (most recent failure lines) within MAX_LOG_BYTES.
    const sliced = buf
      .subarray(buf.byteLength - CiTools.MAX_LOG_BYTES)
      .toString("utf8");
    return { text: sliced, truncated: true };
  }

  ciPipelineList = $tool({
    name: "ci_pipeline_list",
    description:
      "List DB-defined Lore CI pipelines configured for a Lore Git repository.",
    schema: {
      params: ciPipelineListParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return this.pipelines.listCiPipelines({ params: target });
    },
  });

  ciPipelineCreate = $tool({
    name: "ci_pipeline_create",
    description:
      "Create a Lore CI pipeline in the project's Lore Git repository, its schedule included. Needs code:admin, which an API key of an administrator holds and an OAuth connection does not. Refused under an agent job's or a chat's key: a pipeline's script receives the protected secrets.",
    schema: {
      params: ciPipelineCreateParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      const { pipeline, name, enabled, triggers, jobs } = params;
      return this.pipelines.createCiPipeline({
        params: target,
        body: {
          slug: pipeline,
          name,
          ...(enabled !== undefined ? { enabled } : {}),
          triggers,
          jobs,
        },
      });
    },
  });

  ciPipelineUpdate = $tool({
    name: "ci_pipeline_update",
    description:
      "Change a Lore CI pipeline: its name, whether it is enabled, its triggers (schedule included) or its jobs. What is left out stays; triggers and jobs are each replaced whole, so read them with ci_pipeline_list first. Needs code:admin, which an API key of an administrator holds and an OAuth connection does not. Refused under an agent job's or a chat's key.",
    schema: {
      params: ciPipelineUpdateParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      const { pipeline, name, enabled, triggers, jobs } = params;
      return this.pipelines.updateCiPipeline({
        params: { ...target, pipelineSlug: pipeline },
        body: {
          ...(name !== undefined ? { name } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
          ...(triggers !== undefined ? { triggers } : {}),
          ...(jobs !== undefined ? { jobs } : {}),
        },
      });
    },
  });

  ciRunList = $tool({
    name: "ci_run_list",
    description:
      "List recent Lore CI runs for a repository with optional pipeline, ref, event, and status filters.",
    schema: {
      params: ciRunListParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return this.runs.listCiRuns({
        params: target,
        query: {
          ...(params.pipeline ? { pipeline: params.pipeline } : {}),
          ...(params.ref ? { ref: params.ref } : {}),
          ...(params.event ? { event: params.event } : {}),
          ...(params.status ? { status: params.status } : {}),
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
        },
      });
    },
  });

  ciRunGet = $tool({
    name: "ci_run_get",
    description:
      "Get a Lore CI run by UUID or #runNumber, including its DAG jobs and per-step summaries.",
    schema: {
      params: ciRunGetParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return this.runs.getCiRun({
        params: { ...target, runRef: params.run },
      });
    },
  });

  ciJobLogs = $tool({
    name: "ci_job_logs",
    description:
      "Read logs for a Lore CI job, with optional step filtering on ::group:: markers and tail line limit.",
    schema: {
      params: ciJobLogsParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      const raw = await this.runs.getCiJobLogs({
        params: { ...target, jobId: params.job },
        query: {},
      });
      const filtered = this.filterLogOutput(raw.stdout, {
        step: params.step,
        tail: params.tail,
      });
      return {
        job: raw.job,
        stdout: filtered.text,
        stderr: raw.stderr,
        truncated: filtered.truncated,
      };
    },
  });

  ciRun = $tool({
    name: "ci_run",
    description:
      "For an active autonomous agent job (ak_lorejob_*): spawn or promote a child Lore CI run for an enabled pull_request pipeline on the job's non-default branch inside its own write slot. Non-blocking or bounded wait (<= 30s); poll with ci_run_get.",
    schema: {
      params: ciRunParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const jobKey = await this.jobKeys.current();
      if (!jobKey) {
        throw new ForbiddenError(
          "ci_run is only available to active autonomous agent jobs (ak_lorejob_*); use ci_dispatch instead.",
        );
      }
      if (this.jobKeys.chatCall()) {
        throw new ForbiddenError(
          "ci_run is not available from chat; use ci_dispatch instead.",
        );
      }
      const target = await this.target(params);
      if (jobKey.projectId !== target.projectId) {
        throw new ForbiddenError(
          "ci_run may only target the job's own project.",
        );
      }

      let detail = await this.orchestrator.runChild({
        projectId: target.projectId,
        pipelineSlug: params.pipeline,
        ref: params.ref,
        sha: params.sha,
        parentJobId: jobKey.jobId,
      });

      const waitSec = Math.min(
        Math.max(0, params.waitSeconds ?? 0),
        CiTools.MAX_WAIT_SECONDS,
      );
      if (waitSec > 0 && this.isLive(detail.status)) {
        const deadline = this.dt.nowMillis() + waitSec * 1000;
        let status: CiRunStatus | undefined = detail.status;
        // Longer between two reads the longer the run lasts: 8 reads in the
        // longest wait, under the 10 of `db.repeated-query` (#Q6061).
        for (let tick = 1; status && this.isLive(status); tick++) {
          const left = deadline - this.dt.nowMillis();
          if (left <= 0) break;
          await this.dt.wait(
            Math.min(left, Math.min(tick, CiTools.MAX_TICK_SECONDS) * 1000),
          );
          status = await this.orchestrator.getRunStatus(detail.id);
        }
        detail = await this.orchestrator.getRun(target.projectId, detail.id);
      }

      const done = !this.isLive(detail.status);
      return { run: detail, done };
    },
  });

  ciDispatch = $tool({
    name: "ci_dispatch",
    description:
      "Manually dispatch an enabled Lore CI pipeline that declares a dispatch trigger. An agent job starts only the pipeline its prompt names, on the default branch, its args filling the inputs of the same name; follow the run with ci_run_get and ci_job_logs.",
    schema: {
      params: ciDispatchParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return this.runs.dispatchCiPipeline({
        params: { ...target, pipelineSlug: params.pipeline },
        body: {
          ...(params.ref ? { ref: params.ref } : {}),
          ...(params.inputs ? { inputs: params.inputs } : {}),
        },
      });
    },
  });

  ciCancel = $tool({
    name: "ci_cancel",
    description: "Cancel a queued or running Lore CI run and its active jobs.",
    schema: {
      params: ciCancelParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return this.runs.cancelCiRun({
        params: { ...target, runRef: params.run },
      });
    },
  });

  ciRerun = $tool({
    name: "ci_rerun",
    description:
      "Rerun a Lore CI run (all jobs fresh, or only failed/timed_out/cancelled/skipped jobs when failed=true).",
    schema: {
      params: ciRerunParamsSchema,
      result: this.anything,
    },
    handler: async ({ params }) => {
      const target = await this.target(params);
      return this.runs.rerunCiRun({
        params: { ...target, runRef: params.run },
        body: { failedOnly: Boolean(params.failed) },
      });
    },
  });
}
