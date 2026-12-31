import {
  AGENT_MODELS,
  agentSpecOf,
  type HostJobTool,
} from "@lore/core/schemas";

export interface AgentHostItem {
  slug: string;
  agents?: string[];
  tools?: HostJobTool[];
}

export const ACCOUNT_PREFIX = "account:";
export const HOST_PREFIX = "host:";

export const accountPickValue = (name: string): string =>
  `${ACCOUNT_PREFIX}${name}`;

export const hostPickValue = (agent: string): string =>
  `${HOST_PREFIX}${agent}`;

/**
 * Decodes a unified Account select value (`account:<name>` or `host:<id>`)
 * into the mutually exclusive `(agentAccount, agent)` pair (#Q4879).
 */
export const parseAccountPick = (
  value: string | undefined,
): { agentAccount?: string; agent?: string } => {
  if (!value) return {};
  if (value.startsWith(HOST_PREFIX)) {
    const agent = value.slice(HOST_PREFIX.length);
    return agent ? { agent } : {};
  }
  if (value.startsWith(ACCOUNT_PREFIX)) {
    const agentAccount = value.slice(ACCOUNT_PREFIX.length);
    return agentAccount ? { agentAccount } : {};
  }
  return { agentAccount: value };
};

/**
 * Every registered agent CLI the host reports as found, error-free, and
 * signed in on the host itself (`signedIn === true`, #Q4879).
 */
export const signedInHostToolsOf = (
  host: AgentHostItem | undefined,
): HostJobTool[] =>
  (host?.tools ?? []).filter(
    (tool) =>
      tool.kind === "agent" &&
      tool.found &&
      !tool.error &&
      tool.signedIn === true &&
      agentSpecOf(tool.name) !== undefined,
  );

/**
 * Model select options for an agent on a host (#Q4879): uses the host's live
 * `tool.models` list when reported, falling back to static `AGENT_MODELS`.
 */
export const modelsForHostAgent = (
  agent: string | undefined,
  host: AgentHostItem | undefined,
  prefixAgent: boolean,
): Array<{ value: string; label: string }> => {
  if (!agent) return [];
  const tool = (host?.tools ?? []).find(
    (it) => it.kind === "agent" && it.name === agent && it.found && !it.error,
  );
  if (tool?.models?.length) {
    return tool.models.map((item) => ({
      value: prefixAgent ? `${agent}|${item.id}` : item.id,
      label: item.label ?? item.id,
    }));
  }
  return (AGENT_MODELS[agent] ?? []).map((choice) => ({
    value: prefixAgent ? `${agent}|${choice.model}` : choice.model,
    label: choice.alias,
  }));
};

/**
 * The machine select's value for Auto (#Q6755): a run that names no machine.
 * Never a slug, which takes no `*`.
 */
export const AUTO_HOST = "*";

/**
 * Several hosts read as one (#Q6755): on Auto, the account and model lists
 * hold what any machine Auto may take offers. Each agent CLI keeps the
 * first signed-in copy, its models joined with the others'.
 */
export const mergedHostItem = (hosts: AgentHostItem[]): AgentHostItem => {
  const tools = new Map<string, HostJobTool>();
  for (const host of hosts) {
    for (const tool of signedInHostToolsOf(host)) {
      const known = tools.get(tool.name);
      if (!known) {
        tools.set(tool.name, tool);
        continue;
      }
      const models = [...(known.models ?? [])];
      for (const model of tool.models ?? []) {
        if (!models.some((it) => it.id === model.id)) models.push(model);
      }
      tools.set(tool.name, { ...known, models });
    }
  }
  return {
    slug: AUTO_HOST,
    agents: [...new Set(hosts.flatMap((host) => host.agents ?? []))],
    tools: [...tools.values()],
  };
};
