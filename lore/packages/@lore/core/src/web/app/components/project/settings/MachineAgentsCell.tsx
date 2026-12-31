import { useI18n } from "alepha/react/i18n";
import { TriangleAlert } from "lucide-react";

import type { AgentHostToolSignIn } from "../../../../../api/schemas/agentHostToolSignIn.ts";
import {
  AGENT_IDS,
  agentSpecOf,
} from "../../../../../api/schemas/agentRegistry.ts";
import { AgentAvatar } from "../../shared/AgentAvatar.tsx";

export interface MachineAgentsCellProps {
  /**
   * The machine's tools as `listProjectAgentHosts` reads them, each with
   * where a job gets its sign-in; absent when the machine runs no jobs.
   */
  tools?: ReadonlyArray<{
    name: string;
    found: boolean;
    signIn?: AgentHostToolSignIn;
    projectAccount?: string;
  }>;
  /**
   * The agents to mark, by id: those at least one machine of the project
   * has, so the marks of every row line up (#Q6757).
   */
  installed: ReadonlySet<string>;
}

/**
 * The Machines table's Agents cell (#Q5288): one mark per agent CLI one
 * of the project's machines has, read from where a job gets its sign-in (`signIn`), never from
 * the host's own `signedIn`. The mark is hollow when this machine lacks it, and
 * a warning sits beside it only when a host-only agent needs a sign-in on
 * the host: Claude and Copilot are signed in per job by an account.
 */
const MachineAgentsCell = (props: MachineAgentsCellProps) => {
  const { tr } = useI18n();
  // A report that lists no tool says nothing of what is installed.
  if (!props.tools?.length) return null;
  const tools = props.tools;
  const shown = AGENT_IDS.filter((id) => props.installed.has(id));
  if (shown.length === 0) return null;
  const labelOf = (
    name: string,
    tool: (typeof tools)[number] | undefined,
  ): string => {
    if (!tool?.found) return tr("machines.agents.missing", { args: [name] });
    switch (tool.signIn) {
      case "host":
        return tr("machines.agents.host", { args: [name] });
      case "account":
        return tool.projectAccount
          ? tr("machines.agents.account", {
              args: [name, tool.projectAccount],
            })
          : tr("machines.agents.anAccount", { args: [name] });
      case "token":
        return tr("machines.agents.token", { args: [name] });
      case "needed":
        return agentSpecOf(tool.name)?.hostOnly
          ? tr("machines.agents.needed", {
              args: [name, agentSpecOf(tool.name)?.signInCommand ?? ""],
            })
          : tr("machines.agents.noAccount", { args: [name] });
      default:
        return tr("machines.agents.installed", { args: [name] });
    }
  };
  return (
    <span className="flex items-center gap-1.5" data-testid="machine-agents">
      {shown.map((id) => {
        const spec = agentSpecOf(id)!;
        const tool = tools.find((it) => it.name === id);
        const found = Boolean(tool?.found);
        const warn = found && spec.hostOnly && tool?.signIn === "needed";
        const label = labelOf(spec.name, tool);
        return (
          <span
            key={id}
            className="flex items-center gap-0.5"
            title={label}
            aria-label={label}
            role="img"
            data-testid="machine-agent"
            data-agent={id}
            data-state={found ? (tool?.signIn ?? "installed") : "missing"}
          >
            {found ? (
              <AgentAvatar agent={id} className="size-5 rounded-[6px]" />
            ) : (
              <span className="border-muted-foreground/40 size-5 rounded-[6px] border border-dashed" />
            )}
            {warn && (
              <TriangleAlert
                className="text-warning-text size-3.5 shrink-0"
                aria-hidden="true"
                data-testid="machine-agent-warning"
              />
            )}
          </span>
        );
      })}
    </span>
  );
};

export default MachineAgentsCell;
