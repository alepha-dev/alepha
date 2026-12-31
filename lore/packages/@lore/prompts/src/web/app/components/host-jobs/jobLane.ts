import type { HostJobResource } from "@lore/core/schemas";

export type JobLane = "write" | "read" | "chat";

/**
 * The lane a job runs in, as the server sorts it (`HostJobService.laneOf`).
 */
export const laneOf = (job: HostJobResource): JobLane => {
  if (job.kind !== "agent") return "read";
  if (job.input.lane) return job.input.lane;
  return job.input.source?.mode === "write" ? "write" : "read";
};

/**
 * A job tied to its machine, which the server never moves: a chat's turn,
 * a resumed conversation, a write continued in the worktree it kept. A
 * landing run (`disposable`) rebuilds its worktree, so it moves (#Q6755).
 */
export const tiedToMachine = (job: HostJobResource): boolean =>
  laneOf(job) === "chat" ||
  !!job.input.session?.resume ||
  (!!job.input.source?.resume && !job.input.source.disposable);

/**
 * Where a job's machine name goes (#Q6755): its machine, else `auto` (the
 * word "Auto") for a job that named none and waits in the shared queue.
 */
export const jobMachineOf = (
  job: Pick<HostJobResource, "machineSlug" | "shared">,
  auto: string,
): string | undefined => job.machineSlug ?? (job.shared ? auto : undefined);
