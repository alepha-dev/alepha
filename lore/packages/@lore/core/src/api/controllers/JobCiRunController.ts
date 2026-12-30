import { $inject, z } from "alepha";
import { $action } from "alepha/server";

import { JOB_CI_PROVIDERS, jobCiRunSchema } from "../schemas/jobCiRunSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { JobCiRunRegistry } from "../services/JobCiRunRegistry.ts";

/**
 * The CI runs a project's agent jobs started (#E266), for a job's session
 * and the lists. Gated as the jobs are, and each CI asks its own permission
 * on top.
 */
export class JobCiRunController {
  /**
   * How many of a session's jobs, its latest, are looked up.
   */
  public static readonly MAX_JOBS = 25;

  protected readonly runs = $inject(JobCiRunRegistry);

  protected readGate = () =>
    $ownsProject({ param: "projectId", requires: "machine:read" });

  listJobCiRuns = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/job-ci-runs",
    description:
      "The CI runs started by the given agent jobs, on Lore CI and on GitHub, with their jobs and steps. Without `jobIds`, those of any job that have not ended.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        /**
         * Separated by commas.
         */
        jobIds: z
          .string()
          .regex(/^[0-9a-f-]{36}(,[0-9a-f-]{36}){0,24}$/i)
          .optional(),
      }),
      response: z.object({ runs: z.array(jobCiRunSchema) }),
    },
    handler: async ({ params, query, user }) => ({
      runs: await this.runs.list(
        params.projectId,
        query.jobIds ? { jobIds: query.jobIds.split(",") } : {},
        user!,
      ),
    }),
  });

  getJobCiStepLog = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/job-ci-runs/log",
    description:
      "The last lines of one step of a CI job, or of one task of it, by its place.",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        ci: z.enum(JOB_CI_PROVIDERS),
        ciJobId: z.uuid(),
        step: z.integer().min(0),
        task: z.integer().min(0).optional(),
      }),
      response: z.object({ lines: z.array(z.string()) }),
    },
    handler: async ({ params, query, user }) => ({
      lines: await this.runs.stepLog(params.projectId, query.ci, query, user!),
    }),
  });
}
