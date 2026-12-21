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
 * a resumed conversation, a write continued in the worktree it kept.
 */
export const tiedToMachine = (job: HostJobResource): boolean =>
  laneOf(job) === "chat" ||
  !!job.input.session?.resume ||
  !!job.input.source?.resume;
