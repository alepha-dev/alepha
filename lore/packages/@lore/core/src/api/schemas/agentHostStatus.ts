import type { HostJobTool } from "./hostInventoryJobsSchema.ts";

/**
 * An Agent host's status (#Q4636), derived from the agent CLIs its last
 * inventory reported, with no check job: the sign-in is the job's agent
 * account now, so a one-line prompt proved nothing about the host.
 *
 * - `checking`: an Agent host that has not reported its tools yet;
 * - `available`: an agent CLI found, answering its version command;
 * - `unavailable`: none, with the version command's error when one says why.
 *
 * Browser-loadable: the host page and the server read the same answer.
 */
export interface AgentHostStatus {
  status?: "checking" | "available" | "unavailable";
  error?: string;
}

export const agentHostStatusOf = (host: {
  agentHost?: boolean | null;
  jobsTools?: HostJobTool[] | null;
}): AgentHostStatus => {
  if (!host.agentHost) return {};
  if (!host.jobsTools) return { status: "checking" };
  const agents = host.jobsTools.filter((tool) => tool.kind === "agent");
  if (agents.some((tool) => tool.found && !tool.error)) {
    return { status: "available" };
  }
  const error =
    agents.find((tool) => tool.error)?.error ??
    "No agent CLI answers on this host: install Claude Code for its jobs";
  return { status: "unavailable", error };
};
