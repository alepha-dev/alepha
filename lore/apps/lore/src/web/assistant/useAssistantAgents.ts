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
 * A project chat agent the panel may talk to (#Q4827).
 */
export interface AssistantAgent {
  id: string;
  name: string;
  avatarId?: string;
}

export interface UseAssistantAgents {
  /**
   * The project's own agents, `@lore` aside: none outside a project with
   * Chat on, for a reader who may not mention one (`chat:write`), or with
   * AI off.
   */
  agents: AssistantAgent[];
  /**
   * The agent picked, or `undefined` for Lore: the remembered pick, while
   * it still exists.
   */
  selected?: AssistantAgent;
  /**
   * The active agent id, keeping the picked id while `listChatAgents` is still
   * loading so direct URL reloads of a project-bot session do not briefly
   * bounce to Lore and wipe the loaded conversation (#Q5579).
   */
  effectiveAgentId?: string;
  select: (agentId: string | undefined) => void;
}

/**
 * Who the assistant's panel talks to (#Q4827): Lore, or one of the
 * project's chat agents, the pick remembered per project in this browser.
 * A remembered agent that was deleted, or that this reader may no longer
 * talk to, falls back to Lore.
 */
export const useAssistantAgents = (): UseAssistantAgents => {
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const api = useClient<ChatAgentController>();
  const allowed =
    !!project &&
    hasCapability(project, "chat") &&
    canInProject(project, "chat:read");
  const { data } = useQuery(
    {
      // The key chat's own reads use, so a saved agent refreshes both.
      key: ["chat-agents", projectId],
      enabled: allowed && projectId > 0,
      // A side read (#Q5153): in the page's batch it held the dashboard for
      // 478 ms, and the panel is closed when the page opens.
      handler: () => api.listChatAgents({ params: { projectId } }, sideRead),
    },
    [api, projectId, allowed],
  );
  // The picks made since the page loaded, per project; a project not
  // picked in yet reads the remembered one. On the server nothing is
  // remembered, and no agent is listed either, so nothing is selected.
  const [picks, setPicks] = useState<Record<number, string | undefined>>({});
  const picked =
    projectId in picks ? picks[projectId] : readAssistantAgent(projectId);

  const agents: AssistantAgent[] =
    allowed && data?.enabled
      ? data.items
          .filter((agent) => !agent.builtin)
          .map((agent) => ({
            id: agent.id,
            name: agent.name,
            ...(agent.avatarId ? { avatarId: agent.avatarId } : {}),
          }))
      : [];
  const loading = allowed && projectId > 0 && data === undefined;
  const selected = agents.find((agent) => agent.id === picked);
  const effectiveAgentId = selected?.id ?? (loading ? picked : undefined);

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
