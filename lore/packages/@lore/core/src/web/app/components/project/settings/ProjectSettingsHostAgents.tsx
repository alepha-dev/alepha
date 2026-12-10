import { Badge, Button, useToast } from "@alepha/ui";
import { useAction, useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Star } from "lucide-react";
import { useState } from "react";

import type { AgentHostController } from "../../../../../api/controllers/AgentHostController.ts";
import type { ProjectAgentAccountController } from "../../../../../api/controllers/ProjectAgentAccountController.ts";
import { agentSpecOf } from "../../../../../api/schemas/agentRegistry.ts";
import type { I18n } from "../../../services/I18n.ts";
import { AgentAvatar } from "../../shared/AgentAvatar.tsx";
import { AgentQuotaBar } from "../../shared/AgentQuotaBar.tsx";

export interface ProjectSettingsHostAgentsProps {
  projectId: number;
  /**
   * The host agent the project defaults to, from the account list.
   */
  defaultAgent?: string;
  canManage: boolean;
  /**
   * The account list's query key: a new default moves its Default badge.
   */
  accountsKey: unknown[];
}

/**
 * The agents signed in on the project's default Agent host (#Q4914), under
 * its agent accounts: each as `<Agent> (host)`, with its quota, run on the
 * host's own sign-in with no project account. **Set as default** makes one
 * the project's default in place of any account; the Default badge says
 * which is. Nothing when the project has no Agent host, or its default one
 * has no agent signed in.
 */
const ProjectSettingsHostAgents = (props: ProjectSettingsHostAgentsProps) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const hostsApi = useClient<AgentHostController>();
  const accountsApi = useClient<ProjectAgentAccountController>();
  const hosts = useQuery(
    {
      key: ["project-agent-hosts", props.projectId],
      handler: () =>
        hostsApi.listProjectAgentHosts({
          params: { projectId: props.projectId },
        }),
      onError: () => {},
    },
    [hostsApi, props.projectId],
  );
  const label = (agent: string) =>
    tr("agents.hostOption", { args: [agentSpecOf(agent)?.name ?? agent] });
  // The row whose Set as default was pressed: that one spins.
  const [pressed, setPressed] = useState<string>();
  const setDefault = useAction<[agent: string], void>(
    {
      handler: async (_ctx, agent) => {
        await accountsApi.setDefaultHostAgent({
          params: { projectId: props.projectId },
          body: { agent },
        });
        toaster.success(
          tr("agentAccounts.toast.default", { args: [label(agent)] }),
        );
      },
      invalidates: [props.accountsKey],
    },
    [accountsApi, props.projectId],
  );

  const items = hosts.data?.items ?? [];
  const host = items.find((it) => it.default) ?? items[0];
  const tools = (host?.tools ?? []).filter(
    (tool) =>
      tool.kind === "agent" &&
      tool.found &&
      !tool.error &&
      tool.signedIn === true &&
      agentSpecOf(tool.name) !== undefined,
  );
  // The default, signed out on this host: still said, so the page never
  // hides what runs take.
  const missing =
    props.defaultAgent && !tools.some((it) => it.name === props.defaultAgent)
      ? props.defaultAgent
      : undefined;
  if (!host || (tools.length === 0 && !missing)) return null;

  return (
    <section
      className="flex flex-col gap-2 px-4 pb-4 md:px-6"
      data-testid="host-agents"
    >
      <header className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium">
          {tr("agentAccounts.hostAgents.title", { args: [host.slug] })}
        </h3>
        <p className="text-muted-foreground text-xs">
          {tr("agentAccounts.hostAgents.description")}
        </p>
      </header>
      <ul className="divide-border flex flex-col divide-y rounded-md border">
        {tools.map((tool) => {
          const isDefault = props.defaultAgent === tool.name;
          return (
            <li
              key={tool.name}
              className="flex flex-wrap items-center gap-3 px-3 py-2"
              data-testid="host-agent-row"
              data-agent={tool.name}
            >
              <AgentAvatar agent={tool.name} className="size-6" />
              <span className="text-sm font-medium">{label(tool.name)}</span>
              {isDefault && (
                <Badge variant="secondary" data-testid="host-agent-default">
                  {tr("agentAccounts.default")}
                </Badge>
              )}
              <span className="ms-auto flex items-center gap-3">
                <AgentQuotaBar quota={tool.quota} />
                {props.canManage && !isDefault && (
                  <Button
                    size="sm"
                    variant="minimal"
                    loading={setDefault.loading && pressed === tool.name}
                    onClick={() => {
                      setPressed(tool.name);
                      void setDefault.run(tool.name);
                    }}
                    data-testid="host-agent-set-default"
                  >
                    <Star className="size-3.5" />
                    {tr("agentAccounts.action.setDefault")}
                  </Button>
                )}
              </span>
            </li>
          );
        })}
        {missing && (
          <li
            className="flex flex-wrap items-center gap-3 px-3 py-2"
            data-testid="host-agent-row"
            data-agent={missing}
          >
            <AgentAvatar agent={missing} className="size-6 opacity-60" />
            <span className="text-sm font-medium">{label(missing)}</span>
            <Badge variant="secondary" data-testid="host-agent-default">
              {tr("agentAccounts.default")}
            </Badge>
            <span
              className="text-muted-foreground ms-auto text-xs"
              data-testid="host-agent-signed-out"
            >
              {tr("agentAccounts.hostAgents.signedOut", { args: [host.slug] })}
            </span>
          </li>
        )}
      </ul>
    </section>
  );
};

export default ProjectSettingsHostAgents;
