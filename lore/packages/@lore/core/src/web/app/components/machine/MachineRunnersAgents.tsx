import { Badge, Button } from "@alepha/ui";
import { SettingsHeading } from "@alepha/ui/settings";
import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import type { MachineTool } from "../../../../machine/schemas/machineRunnersInventorySchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { AgentQuotaBar } from "../shared/AgentQuotaBar.tsx";

export interface MachineRunnersAgentsProps {
  agents: MachineTool[];
}

/**
 * The agent CLIs a machine's jobs user has (#Q5300): one row each, with
 * its version, whether it is signed in and as whom, its quota as one
 * `AgentQuotaBar` per group (reset times on hover), and its models as a
 * count that unfolds.
 */
const MachineRunnersAgents = (props: MachineRunnersAgentsProps) => {
  const { tr } = useI18n<I18n, "en">();
  const [open, setOpen] = useState<string | undefined>();
  const groups = (agent: MachineTool) => {
    const quota = agent.quota ?? [];
    const names = [...new Set(quota.map((it) => it.group ?? ""))];
    return names.map((name) => ({
      name,
      quota: quota.filter((it) => (it.group ?? "") === name),
    }));
  };
  return (
    <div className="flex flex-col gap-2">
      <SettingsHeading title={tr("machine.runners.agents")} />
      <div className="bg-card overflow-x-auto rounded-xl border">
        <table className="w-full text-sm" data-testid="machine-agents">
          <thead className="text-muted-foreground text-xs">
            <tr className="border-b">
              <th className="px-4 py-2 text-start font-medium">
                {tr("machine.runners.col.agent")}
              </th>
              <th className="px-4 py-2 text-start font-medium">
                {tr("machine.runners.col.version")}
              </th>
              <th className="px-4 py-2 text-start font-medium">
                {tr("machine.runners.col.signedIn")}
              </th>
              <th className="px-4 py-2 text-start font-medium">
                {tr("machine.runners.col.quota")}
              </th>
              <th className="px-4 py-2 text-start font-medium">
                {tr("machine.runners.col.models")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {props.agents.map((agent) => (
              <tr key={agent.name} data-testid={`machine-agent-${agent.name}`}>
                <td className="px-4 py-2 font-medium">{agent.name}</td>
                <td className="text-muted-foreground px-4 py-2 font-mono text-xs">
                  {agent.found === false
                    ? tr("machine.runners.notFound")
                    : (agent.version ?? "")}
                </td>
                <td className="px-4 py-2">
                  {agent.found === false ? null : agent.signedIn === true ? (
                    <Badge variant="secondary" className="text-success-text">
                      {agent.account || tr("machine.runners.signedIn")}
                    </Badge>
                  ) : agent.signedIn === false ? (
                    <Badge variant="outline" className="text-danger-text">
                      {tr("machine.runners.signedOut")}
                    </Badge>
                  ) : (
                    <Badge variant="outline">
                      {tr("machine.runners.signedInUnknown")}
                    </Badge>
                  )}
                </td>
                <td className="px-4 py-2">
                  <div className="flex flex-col gap-1">
                    {groups(agent).map((group) => (
                      <span
                        key={group.name}
                        className="inline-flex items-center gap-2"
                      >
                        {group.name && (
                          <span className="text-muted-foreground text-xs">
                            {group.name}
                          </span>
                        )}
                        <AgentQuotaBar quota={group.quota} />
                      </span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-2">
                  {agent.models?.length ? (
                    <div className="flex flex-col items-start gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="minimal"
                        aria-expanded={open === agent.name}
                        onClick={() =>
                          setOpen(open === agent.name ? undefined : agent.name)
                        }
                      >
                        {tr("machine.runners.models", {
                          args: [String(agent.models.length)],
                        })}
                      </Button>
                      {open === agent.name && (
                        <ul
                          className="text-muted-foreground font-mono text-xs"
                          data-testid={`machine-agent-${agent.name}-models`}
                        >
                          {agent.models.map((model) => (
                            <li key={model.id}>{model.label ?? model.id}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default MachineRunnersAgents;
