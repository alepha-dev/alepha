import { $inject } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError, NotFoundError } from "alepha/server";

import { HostJobController } from "../../api/controllers/HostJobController.ts";
import { ProjectMachineController } from "../../api/controllers/ProjectMachineController.ts";
import {
  hostJobsParamsSchema,
  hostJobsResultSchema,
} from "../schemas/hostSchemas.ts";
import { ProjectTools } from "./ProjectTools.ts";

/**
 * The jobs that ran on a machine (#Q4524, on machines since #Q4968), for
 * agents: the twin of `lore machine jobs`. Read-only: the reading goes
 * through an action gated on `machine:read` in the machine's home project,
 * so it reads nothing of a machine whose project the caller is not in.
 * Stopping a job is job_cancel.
 */
export class HostTools {
  protected readonly jobs = $inject(HostJobController);
  protected readonly machines = $inject(ProjectMachineController);
  protected readonly projects = $inject(ProjectTools);

  host_jobs = $tool({
    title: "List a machine's jobs",
    description:
      "Every job that ran on a machine, newest first, whatever its project: agent jobs and capability checks, each with its status (queued, running, succeeded, failed, cancelled, timed_out), its times, its tokens and its project. Readable by the members of the machine's home project whose rank grants machine:read. A job of a project you hold no machine:read in comes with `readable: false` and without its prompt, args, subject, starter and reason: those are that project's. Read one readable job whole with job_get.",
    annotations: { readOnlyHint: true },
    schema: { params: hostJobsParamsSchema, result: hostJobsResultSchema },
    handler: async ({ params }) => {
      const machine = await this.named(params);
      const { items } = await this.jobs.listHostJobs({
        params: { machineId: machine.id },
        query: { limit: params.status ? 500 : (params.limit ?? 50) },
      });
      const kept = params.status
        ? items.filter((item) => item.status === params.status)
        : items;
      return { host: machine.slug, jobs: kept.slice(0, params.limit ?? 50) };
    },
  });

  /**
   * The one machine a tool names: its slug among the machines the project
   * holds or borrows.
   */
  protected async named(params: {
    host: string;
    home?: string;
    project?: number;
    project_name?: string;
  }) {
    const projectId = await this.projects.resolveProjectId(
      params.project,
      params.project_name,
    );
    const { items } = await this.machines.listMachines({
      params: { projectId },
    });
    const named = items.filter((item) => item.slug === params.host);
    // A slug is unique per home project: the project's own machine wins
    // over a borrowed one of the same slug.
    const candidates = named.some((item) => item.home)
      ? named.filter((item) => item.home)
      : named;
    if (candidates.length === 0) {
      throw new NotFoundError(
        `No machine named ${params.host} in this project`,
      );
    }
    if (candidates.length > 1) {
      throw new BadRequestError(
        `Several machines lent to this project are named ${params.host}: name it from its home project`,
      );
    }
    return candidates[0]!;
  }
}
