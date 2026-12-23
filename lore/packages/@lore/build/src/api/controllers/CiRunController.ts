import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $action, BadRequestError } from "alepha/server";

import { ciChildRunSchema } from "../schemas/ciChildRunSchema.ts";
import { ciDispatchSchema } from "../schemas/ciDispatchSchema.ts";
import { ciJobSchema } from "../schemas/ciJobSchema.ts";
import { ciPipelineSlugSchema } from "../schemas/ciPipelineSlugSchema.ts";
import { ciRunDetailSchema } from "../schemas/ciRunDetailSchema.ts";
import { ciRunSummarySchema } from "../schemas/ciRunSummarySchema.ts";
import {
  CI_RUN_EVENTS,
  CI_RUN_SORTS,
  CI_RUN_STATUSES,
  type CiRunStatus,
} from "../schemas/ciRunValues.ts";
import { CiOrchestratorService } from "../services/CiOrchestratorService.ts";

/**
 * REST endpoints for inspecting and controlling Lore CI runs and job logs
 * (#E231, #Q5507, #Q5694). Reads require `code:read`; dispatch/cancel/rerun
 * require `ci:run`.
 */
export class CiRunController {
  protected readonly orchestrator = $inject(CiOrchestratorService);

  protected readGate = () =>
    $ownsProject({
      param: "projectId",
      requires: "code:read",
      capability: { key: "build", action: "read CI runs" },
    });

  protected runGate = (action: string) =>
    $ownsProject({
      param: "projectId",
      requires: "ci:run",
      capability: { key: "build", action },
    });

  listChildCiRuns = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/ci/runs/by-parent",
    description:
      "List child Lore CI runs spawned by one or more parent agent host job IDs (#E236, #Q5599).",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        parentJobIds: z.string().min(1).max(1200),
      }),
      response: z.object({ runs: z.array(ciChildRunSchema) }),
    },
    handler: async ({ params, query }) => {
      const ids = query.parentJobIds
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      if (ids.length === 0 || ids.length > 25) {
        throw new BadRequestError("Provide between 1 and 25 parent job IDs");
      }
      const uuidPattern =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      for (const id of ids) {
        if (!uuidPattern.test(id)) {
          throw new BadRequestError(`Invalid parentJobId: ${id}`);
        }
      }
      return {
        runs: await this.orchestrator.listRunsByParent(params.projectId, ids),
      };
    },
  });

  listCiRuns = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/ci/runs",
    description:
      "List Lore CI runs for the project's repository, newest first. With `page`, one page of them and the `total` the filters match.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        pipeline: ciPipelineSlugSchema.optional(),
        ref: z.string().max(255).optional(),
        event: z.enum(CI_RUN_EVENTS).optional(),
        // One status, or several separated by commas.
        status: z
          .string()
          .regex(
            new RegExp(
              `^(${CI_RUN_STATUSES.join("|")})(,(${CI_RUN_STATUSES.join("|")}))*$`,
            ),
          )
          .optional(),
        search: z.string().max(255).optional(),
        limit: z.integer().min(1).max(100).optional(),
        page: z.integer().min(0).max(1_000_000).optional(),
        sort: z.enum(CI_RUN_SORTS).optional(),
      }),
      response: z.object({
        runs: z.array(ciRunSummarySchema),
        // Only with `page`: a caller that lists the latest runs, as the CLI
        // and MCP do, keeps the answer it had.
        total: z.integer().optional(),
      }),
    },
    handler: async ({ params, query }) => {
      const filters = {
        pipelineSlug: query.pipeline,
        ref: query.ref,
        event: query.event,
        status: query.status?.split(",") as CiRunStatus[] | undefined,
        search: query.search,
        limit: query.limit,
      };
      if (query.page === undefined) {
        return {
          runs: await this.orchestrator.listRuns(params.projectId, filters),
        };
      }
      return this.orchestrator.pageRuns(params.projectId, {
        ...filters,
        page: query.page,
        sort: query.sort,
      });
    },
  });

  getCiRun = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/ci/runs/:runRef",
    description: "Get one Lore CI run (by UUID or run number) and its jobs.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        runRef: z.string().min(1).max(64),
      }),
      response: ciRunDetailSchema,
    },
    handler: async ({ params }) =>
      this.orchestrator.getRun(params.projectId, params.runRef),
  });

  getCiJobLogs = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/code/ci/jobs/:jobId/logs",
    description: "Read live or archived step logs for one Lore CI job.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        jobId: z.uuid(),
      }),
      query: z.object({
        stdoutOffset: z.integer().min(0).optional(),
        stderrOffset: z.integer().min(0).optional(),
      }),
      response: z.object({
        job: ciJobSchema,
        stdout: z.string(),
        stderr: z.string(),
        next: z.object({
          stdout: z.integer(),
          stderr: z.integer(),
        }),
      }),
    },
    handler: async ({ params, query }) =>
      this.orchestrator.getJobLogs(params.projectId, params.jobId, {
        stdout: query.stdoutOffset,
        stderr: query.stderrOffset,
      }),
  });

  dispatchCiPipeline = $action({
    use: [this.runGate("dispatch a CI pipeline")],
    method: "POST",
    path: "/projects/:projectId/code/ci/pipelines/:pipelineSlug/dispatch",
    description: "Manually dispatch a Lore CI pipeline.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        pipelineSlug: ciPipelineSlugSchema,
      }),
      body: ciDispatchSchema,
      response: ciRunDetailSchema,
    },
    handler: async ({ params, body, user }) =>
      this.orchestrator.dispatch(
        params.projectId,
        params.pipelineSlug,
        body,
        user,
      ),
  });

  cancelCiRun = $action({
    use: [this.runGate("cancel a CI run")],
    method: "POST",
    path: "/projects/:projectId/code/ci/runs/:runRef/cancel",
    description: "Cancel a queued or running Lore CI run.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        runRef: z.string().min(1).max(64),
      }),
      response: ciRunDetailSchema,
    },
    handler: async ({ params, user }) =>
      this.orchestrator.cancel(params.projectId, params.runRef, user),
  });

  rerunCiRun = $action({
    use: [this.runGate("rerun a CI run")],
    method: "POST",
    path: "/projects/:projectId/code/ci/runs/:runRef/rerun",
    description: "Rerun all jobs or only failed jobs of a Lore CI run.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        runRef: z.string().min(1).max(64),
      }),
      body: z.object({ failedOnly: z.boolean().optional() }),
      response: ciRunDetailSchema,
    },
    handler: async ({ params, body, user }) =>
      this.orchestrator.rerun(
        params.projectId,
        params.runRef,
        { failedOnly: body.failedOnly },
        user,
      ),
  });
}
