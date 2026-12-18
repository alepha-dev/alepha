import type { HttpVirtualClient } from "alepha/server/links";

import type { HostJobController } from "../../../../api/controllers/HostJobController.ts";
import type { MachineResource } from "../../../../api/schemas/machineResourceSchema.ts";

/**
 * One of the last jobs the Machines side panel lists (#Q5277). `readable`
 * false is another project's job: its project, status and times alone.
 */
export interface MachinePanelJob {
  id: string;
  kind: string;
  status: string;
  readable: boolean;
  projectTitle: string;
  projectSlug?: string;
  prompt?: string;
  seconds?: number;
  reason?: string;
  killedBy?: "memory";
  sessionRoomId?: string;
  ciRunTarget?: { repoSlug: string; runId: string };
}

const seconds = (job: { startedAt?: string; endedAt?: string }) =>
  job.startedAt && job.endedAt
    ? (Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 1000
    : undefined;

/**
 * A machine's last five jobs. On a machine of this project, every job it
 * ran, through the machine's own list, which keeps another project's half
 * back. On a borrowed one, the home's list is not this project's to read:
 * this project's own jobs there.
 */
export const machinePanelJobs = async (
  api: HttpVirtualClient<HostJobController>,
  machine: MachineResource,
  project: { id: number; title: string; slug?: string },
): Promise<MachinePanelJob[]> => {
  if (machine.home) {
    const { items } = await api.listHostJobs({
      params: { machineId: machine.id },
      query: { limit: 5 },
    });
    return items.map((job) => ({
      id: job.id,
      kind: job.kind,
      status: job.status,
      readable: job.readable,
      projectTitle: job.project.title,
      ...(job.project.slug ? { projectSlug: job.project.slug } : {}),
      ...(job.prompt ? { prompt: job.prompt } : {}),
      ...(seconds(job) !== undefined ? { seconds: seconds(job) } : {}),
      ...(job.reason ? { reason: job.reason } : {}),
      ...(job.killedBy ? { killedBy: job.killedBy } : {}),
      ...(job.sessionRoomId ? { sessionRoomId: job.sessionRoomId } : {}),
      ...(job.ciRunTarget ? { ciRunTarget: job.ciRunTarget } : {}),
    }));
  }
  const { items } = await api.listProjectJobs({
    params: { projectId: project.id },
    query: { limit: 5, brief: true, machineId: machine.id },
  });
  return items.map((job) => ({
    id: job.id,
    kind: job.kind,
    status: job.status,
    readable: true,
    projectTitle: project.title,
    ...(project.slug ? { projectSlug: project.slug } : {}),
    ...(job.prompt ? { prompt: job.prompt } : {}),
    ...(seconds(job) !== undefined ? { seconds: seconds(job) } : {}),
    ...(job.reason ? { reason: job.reason } : {}),
    ...(job.killedBy ? { killedBy: job.killedBy } : {}),
    ...(job.sessionRoomId ? { sessionRoomId: job.sessionRoomId } : {}),
    ...(job.ciRunTarget ? { ciRunTarget: job.ciRunTarget } : {}),
  }));
};
