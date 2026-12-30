import type { AgentSessionListItem } from "./groupAgentSessions.ts";

/**
 * What the bolt on a job session's bot says (#Q6118).
 */
export type JobSessionState =
  | "queued"
  | "running"
  | "waiting"
  | "silent"
  | "done"
  | "failed"
  | "cancelled";

/**
 * A job session's state. A question the job asked comes first, since the job
 * itself still reads `running` while it waits on a person. A session whose job
 * is no longer listed says only whether it runs.
 */
export const jobSessionState = (
  session: Pick<AgentSessionListItem, "status" | "jobStatus">,
): JobSessionState => {
  if (session.status === "paused") return "waiting";
  switch (session.jobStatus) {
    case "queued":
      return "queued";
    case "failed":
    case "timed_out":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "succeeded":
      return "done";
    default:
      return session.status === "running" ? "running" : "done";
  }
};
