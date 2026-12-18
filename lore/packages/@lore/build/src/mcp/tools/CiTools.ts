import { JobKeyService } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { $inject, AlephaError, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $tool } from "alepha/mcp";
import { ForbiddenError } from "alepha/server";

import { CiPipelineController } from "../../api/controllers/CiPipelineController.ts";
import { CiRunController } from "../../api/controllers/CiRunController.ts";
import { GitRepositoryController } from "../../api/controllers/GitRepositoryController.ts";
import { CiOrchestratorService } from "../../api/services/CiOrchestratorService.ts";
import {
  ciCancelParamsSchema,
  ciDispatchParamsSchema,
  ciJobLogsParamsSchema,
  ciPipelineListParamsSchema,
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

  protected readonly pipelines = $inject(CiPipelineController);
  protected readonly runs = $inject(CiRunController);
  protected readonly orchestrator = $inject(CiOrchestratorService);
  protected readonly repositories = $inject(GitRepositoryController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly dt = $inject(DateTimeProvider);

  protected readonly anything = z.record(z.text(), z.any());

  protected async target(params: {
    project?: number;
    project_name?: string;
    repo?: string;
  }): Promise<{ projectId: number; slug: string }> {
    const projectId = await this.projects.resolveProjectId(
      params.project,
      params.project_name,
    );
    if (params.repo) return { projectId, slug: params.repo };
    const { repositories } = await this.repositories.listGitRepositories({
      params: { projectId },
      query: {},
    });
    const found =
      repositories.find((it) => {
        try {
          return new URL(it.cloneUrl).pathname === `/${it.slug}.git`;
        } catch {
          return false;
        }
      }) ?? (repositories.length === 1 ? repositories[0] : undefined);
    if (!found) {
      throw new AlephaError(
        repositories.length === 0
          ? "This project has no repository yet."
          : `Name the repository: ${repositories.map((it) => it.slug).join(", ")}.`,
      );
    }
    return { projectId, slug: found.slug };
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
        repoSlug: target.slug,
        pipelineSlug: params.pipeline,
        ref: params.ref,
        sha: params.sha,
        parentJobId: jobKey.jobId,
      });

      const waitSec = Math.min(
        Math.max(0, params.waitSeconds ?? 0),
        CiTools.MAX_WAIT_SECONDS,
      );
      if (
        waitSec > 0 &&
        (detail.status === "queued" || detail.status === "running")
      ) {
        const deadline = this.dt.nowMillis() + waitSec * 1000;
        while (
          this.dt.nowMillis() < deadline &&
          (detail.status === "queued" || detail.status === "running")
        ) {
          await this.dt.wait([1, "second"]);
          detail = await this.orchestrator.getRun(
            target.projectId,
            target.slug,
            detail.id,
          );
        }
      }

      const done = detail.status !== "queued" && detail.status !== "running";
      return { run: detail, done };
    },
  });

  ciDispatch = $tool({
    name: "ci_dispatch",
    description:
      "Manually dispatch an enabled Lore CI pipeline that declares a dispatch trigger.",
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
