import type { ChatAgentController } from "@lore/chat/api";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  sideRead,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useState } from "react";

import {
  readAssistantAgent,
  rememberAssistantAgent,
} from "./assistantAgentChoice.ts";

/**
 * Built-in `Job` bot id (#E236, #Q5597).
 */
export const JOB_AGENT_ID = "job";

/**
 * A project chat agent (or the built-in `Job` worker) the panel may talk to
 * (#Q4827, #E236).
 */
export interface AssistantAgent {
  id: string;
  name: string;
  avatarId?: string;
  builtin?: "lore" | "job";
}

export interface UseAssistantAgentsOptions {
  /**
   * Whether the built-in `Lore` / custom chat bots are available to this
   * caller (`chat` capability + `chat:read` + `ai:chat`).
   */
  chatAllowed?: boolean;
  /**
   * Whether the built-in `Job` bot is available (`prompts` capability +
   * `machine:read`).
   */
  jobsAllowed?: boolean;
}

export interface UseAssistantAgents {
  /**
   * The project's own custom chat agents, built-ins (`Lore` and `Job`) aside.
   */
  agents: AssistantAgent[];
  /**
   * The agent picked, or `undefined` for Lore: the remembered pick, while
   * it still exists (or the built-in `Job` bot when selected / prompts-only).
   */
  selected?: AssistantAgent;
  /**
   * The active agent id (`undefined` for Lore, `"job"` for Job, or a custom
   * bot UUID), keeping the picked id while `listChatAgents` is still loading
   * so direct URL reloads of a project-bot session do not briefly bounce to
   * Lore and wipe the loaded conversation (#Q5579).
   */
  effectiveAgentId?: string;
  select: (agentId: string | undefined) => void;
}

/**
 * Who the assistant's panel talks to (#Q4827, #E236): Lore, Job (in Agents
 * mode when Prompts is on), or one of the project's chat agents, the pick
 * remembered per project in this browser.
 */
export const useAssistantAgents = (
  options?: UseAssistantAgentsOptions,
): UseAssistantAgents => {
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const api = useClient<ChatAgentController>();
  const chatCap =
    !!project &&
    hasCapability(project, "chat") &&
    canInProject(project, "chat:read");
  const chatAllowed = options?.chatAllowed ?? chatCap;
  const jobsAllowed =
    options?.jobsAllowed ??
    (!!project &&
      hasCapability(project, "prompts") &&
      canInProject(project, "machine:read"));
  const { data } = useQuery(
    {
      // The key chat's own reads use, so a saved agent refreshes both.
      key: ["chat-agents", projectId],
      enabled: chatCap && projectId > 0,
      // A side read (#Q5153): in the page's batch it held the dashboard for
      // 478 ms, and the panel is closed when the page opens.
      handler: () => api.listChatAgents({ params: { projectId } }, sideRead),
    },
    [api, projectId, chatCap],
  );
  // The picks made since the page loaded, per project; a project not
  // picked in yet reads the remembered one. On the server nothing is
  // remembered, and no agent is listed either, so nothing is selected.
  const [picks, setPicks] = useState<Record<number, string | undefined>>({});
  const rawPicked =
    projectId in picks ? picks[projectId] : readAssistantAgent(projectId);

  const agents: AssistantAgent[] =
    chatCap && data?.enabled
      ? data.items
          .filter((agent) => !agent.builtin)
          .map((agent) => ({
            id: agent.id,
            name: agent.name,
            ...(agent.avatarId ? { avatarId: agent.avatarId } : {}),
          }))
      : [];
  const loading = chatCap && projectId > 0 && data === undefined;

  const jobAgent: AssistantAgent = {
    id: JOB_AGENT_ID,
    name: "Job",
    builtin: "job",
  };

  let selected: AssistantAgent | undefined;
  let effectiveAgentId: string | undefined;
  if (rawPicked === JOB_AGENT_ID && jobsAllowed) {
    selected = jobAgent;
    effectiveAgentId = JOB_AGENT_ID;
  } else if (!chatAllowed && jobsAllowed) {
    // Prompts-only project or member without `chat:read`/`ai:chat`: default to Job.
    selected = jobAgent;
    effectiveAgentId = JOB_AGENT_ID;
  } else {
    selected = agents.find((agent) => agent.id === rawPicked);
    effectiveAgentId =
      selected?.id ??
      (loading && rawPicked !== JOB_AGENT_ID ? rawPicked : undefined);
  }

  return {
    agents,
    selected,
    effectiveAgentId,
    select: (agentId) => {
      if (projectId <= 0) return;
      setPicks((current) => ({ ...current, [projectId]: agentId }));
      rememberAssistantAgent(projectId, agentId);
    },
  };
};
