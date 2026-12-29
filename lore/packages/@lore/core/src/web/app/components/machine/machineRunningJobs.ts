import type { HttpVirtualClient } from "alepha/server/links";

import type { HostJobController } from "../../../../api/controllers/HostJobController.ts";
import type { HostJobResource } from "../../../../api/schemas/hostJobResourceSchema.ts";
import type { MachineResource } from "../../../../api/schemas/machineResourceSchema.ts";
import type { PromptJobArg } from "../../../../api/schemas/promptJobArgSchema.ts";

export type MachineLane = "write" | "read" | "chat";

/**
 * A job running on a machine, as its Runners tab lists it under its lane
 * (#Q5300). `readable` false is another project's job: its project and
 * how long it has run, nothing else.
 */
export interface MachineRunningJob {
  id: string;
  lane: MachineLane;
  startedAt?: string;
  /** Sent, and the machine has not picked it up (#Q6536). */
  awaitsMachine?: boolean;
  readable: boolean;
  projectTitle: string;
  projectSlug?: string;
  /** The quest it works, `#Q12` and its title, from its arguments. */
  quest?: { reference: string; title?: string };
  prompt?: string;
  sessionRoomId?: string;
  ciRunTarget?: { runId: string };
}

const questOf = (
  args: PromptJobArg[] | undefined,
): MachineRunningJob["quest"] => {
  const arg = args?.find((it) => it.type === "quest");
  if (!arg) return undefined;
  return {
    reference: arg.reference ?? `#Q${arg.value}`,
    ...(arg.title ? { title: arg.title } : {}),
  };
};

/**
 * A job's lane as Lore's queue sorts it (`HostJobService.laneOf`), for a
 * project's job read, which carries the input rather than the lane.
 */
const laneOf = (job: HostJobResource): MachineLane => {
  if (job.kind !== "agent") return "read";
  if (job.input.lane) return job.input.lane;
  return job.input.source?.mode === "write" ? "write" : "read";
};

/**
 * The jobs Lore holds as running on a machine: the queue's truth, so a job
 * shows even while the machine's last report lags behind it. The lists are
 * newest first, so the last 500 jobs are read: a job running past that many
 * newer ones is missed. On a machine
 * of this project, every one through the machine's own list, another
 * project's reduced to its project; on a borrowed one, this project's own.
 */
export const machineRunningJobs = async (
  api: HttpVirtualClient<HostJobController>,
  machine: Pick<MachineResource, "id" | "home">,
  project: { id: number; title: string; slug?: string },
): Promise<MachineRunningJob[]> => {
  if (machine.home) {
    const { items } = await api.listHostJobs({
      params: { machineId: machine.id },
      query: { limit: 500 },
    });
    return items
      .filter((job) => job.status === "running")
      .map((job) => ({
        id: job.id,
        lane: job.lane ?? "read",
        ...(job.startedAt ? { startedAt: job.startedAt } : {}),
        ...(job.awaitsMachine ? { awaitsMachine: true } : {}),
        readable: job.readable,
        projectTitle: job.project.title,
        ...(job.project.slug ? { projectSlug: job.project.slug } : {}),
        ...(questOf(job.args) ? { quest: questOf(job.args) } : {}),
        ...(job.prompt ? { prompt: job.prompt } : {}),
        ...(job.sessionRoomId ? { sessionRoomId: job.sessionRoomId } : {}),
        ...(job.ciRunTarget ? { ciRunTarget: job.ciRunTarget } : {}),
      }));
  }
  const { items } = await api.listProjectJobs({
    params: { projectId: project.id },
    query: {
      limit: 500,
      brief: true,
      machineId: machine.id,
      status: "running",
    },
  });
  return items.map((job) => ({
    id: job.id,
    lane: laneOf(job),
    ...(job.startedAt ? { startedAt: job.startedAt } : {}),
    ...(job.awaitsMachine ? { awaitsMachine: true } : {}),
    readable: true,
    projectTitle: project.title,
    ...(project.slug ? { projectSlug: project.slug } : {}),
    ...(questOf(job.args) ? { quest: questOf(job.args) } : {}),
    ...(job.prompt ? { prompt: job.prompt } : {}),
    ...(job.sessionRoomId ? { sessionRoomId: job.sessionRoomId } : {}),
    ...(job.ciRunTarget ? { ciRunTarget: job.ciRunTarget } : {}),
  }));
};
