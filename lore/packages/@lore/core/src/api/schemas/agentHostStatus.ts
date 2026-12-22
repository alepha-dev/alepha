import { agentSpecOf } from "./agentRegistry.ts";
import type { HostJobTool } from "./hostInventoryJobsSchema.ts";

/**
 * An Agent host's status (#Q4636, #Q4878), derived from the agent CLIs its
 * last inventory reported, with no check job:
 *
 * - `checking`: an Agent host that has not reported its tools yet;
 * - `available`: at least one ready agent CLI — found, answering its version
 *   command, and not a host-only agent (`antigravity`, `codex`) that reports
 *   `signedIn === false` (dual agents such as Claude/Copilot stay available
 *   even when locally signed out because they run with project accounts);
 * - `unavailable`: none ready, with the host-only sign-out hint or version
 *   command error when one says why.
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
  const ready = agents.some(
    (tool) =>
      tool.found &&
      !tool.error &&
      !(agentSpecOf(tool.name)?.hostOnly && tool.signedIn === false),
  );
  if (ready) {
    return { status: "available" };
  }
  const signedOutHostOnly = agents.find(
    (tool) =>
      tool.found &&
      !tool.error &&
      agentSpecOf(tool.name)?.hostOnly &&
      tool.signedIn === false,
  );
  if (signedOutHostOnly) {
    const spec = agentSpecOf(signedOutHostOnly.name)!;
    return {
      status: "unavailable",
      error: `${spec.name} is signed out on this host: run ${spec.signInCommand ?? signedOutHostOnly.name}`,
    };
  }
  const error =
    agents.find((tool) => tool.error)?.error ??
    "No agent CLI answers on this host: install Claude Code, Copilot CLI, Antigravity or Codex for its jobs";
  return { status: "unavailable", error };
};
