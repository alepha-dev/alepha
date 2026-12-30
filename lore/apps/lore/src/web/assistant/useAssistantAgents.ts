import type { BotController } from "@lore/chat/api";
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
 * Built-in `Runner` bot id (#E236, #Q5597): the job-mode bot a prompt naming
 * none runs as, and the one offered while the bot list is not read yet.
 */
export const RUNNER_AGENT_ID = "runner";

/**
 * A project bot (or a built-in job-mode bot, `Runner` and the others the
 * server registers, #E240) the panel may talk to (#Q4827, #E236).
 */
export interface AssistantAgent {
  id: string;
  name: string;
  /**
   * Its pixel sprite (#Q5811), as the bot list answers it.
   */
  sprite?: string;
  /**
   * A built-in's handle (`runner`, ...), which `BotAvatar` draws by.
   */
  builtin?: string;
  /**
   * `job` for a job-mode built-in: its sessions are project-shared agent
   * jobs started from the prompt launcher.
   */
  mode?: "interactive" | "job";
}

/**
 * The built-in `Runner` as offered before the bot list is read (#E240).
 */
export const DEFAULT_RUNNER_AGENT: AssistantAgent = {
  id: RUNNER_AGENT_ID,
  name: "Runner",
  builtin: RUNNER_AGENT_ID,
  mode: "job",
  sprite: "runner",
};

export interface UseAssistantAgentsOptions {
  /**
   * Whether the built-in `Lore` / custom chat bots are listed for this
   * caller (`project:read` + `ai:chat`; Chat on or off, #Q5697), an engine
   * answering or not (#Q6607).
   */
  chatAllowed?: boolean;
  /**
   * Whether job-mode bots are available (`prompts` capability +
   * `machine:read`); each is further gated by its own `needs`, which the
   * server applies to the list.
   */
  jobsAllowed?: boolean;
}

export interface UseAssistantAgents {
  /**
   * The project's own custom bots, built-ins aside.
   */
  agents: AssistantAgent[];
  /**
   * The job-mode built-ins (#E240): `Job` first, then the modules' own,
   * as the server lists them; `Job` alone while the list loads. Empty
   * without `jobsAllowed`.
   */
  jobAgents: AssistantAgent[];
  /**
   * The bot that answers now, or `undefined` for Lore: the open session's,
   * else the remembered pick, while it still exists (or a job-mode bot when
   * selected / prompts-only).
   */
  selected?: AssistantAgent;
  /**
   * The active agent id (`undefined` for Lore, a job-mode bot's handle, or
   * a custom bot UUID), keeping the picked id while `listBots` is still
   * loading so direct URL reloads of a project-bot session do not briefly
   * bounce to Lore and wipe the loaded conversation (#Q5579).
   */
  effectiveAgentId?: string;
  /**
   * The bot a new session is with (#Q5958): the member's pick, whatever bot
   * the open session is with. `selected` and `effectiveAgentId` are the open
   * session's.
   */
  picked?: AssistantAgent;
  /**
   * Picks the bot of the next session, and leaves the open one's.
   */
  select: (agentId: string | undefined) => void;
  /**
   * Follows the bot of a session being opened (`undefined` for Lore), and
   * leaves the pick as it is.
   */
  follow: (agentId: string | undefined) => void;
  /**
   * Back to the pick: no session is open any more.
   */
  unfollow: () => void;
}

/**
 * Who the assistant's panel talks to (#Q4827, #E236, #E240): Lore, a
 * job-mode bot (in Agents mode when Prompts is on), or one of the project's
 * bots, the pick remembered per project in this browser.
 */
export const useAssistantAgents = (
  options?: UseAssistantAgentsOptions,
): UseAssistantAgents => {
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const api = useClient<BotController>();
  const botsCap = !!project && canInProject(project, "project:read");
  const chatAllowed = options?.chatAllowed ?? botsCap;
  const jobsAllowed =
    options?.jobsAllowed ??
    (!!project &&
      hasCapability(project, "prompts") &&
      canInProject(project, "machine:read"));
  const { data } = useQuery(
    {
      // The key chat's own reads use, so a saved agent refreshes both.
      key: ["bots", projectId],
      enabled: botsCap && projectId > 0,
      // A side read (#Q5153): in the page's batch it held the dashboard for
      // 478 ms, and the panel is closed when the page opens.
      handler: () => api.listBots({ params: { projectId } }, sideRead),
    },
    [api, projectId, botsCap],
  );
  // The picks made since the page loaded, per project; a project not
  // picked in yet reads the remembered one. On the server nothing is
  // remembered, and no agent is listed either, so nothing is selected.
  const [picks, setPicks] = useState<Record<number, string | undefined>>({});
  const rawPicked =
    projectId in picks ? picks[projectId] : readAssistantAgent(projectId);
  // The open session's bot, while it was opened from the list or a URL.
  const [followed, setFollowed] = useState<{
    projectId: number;
    agentId: string | undefined;
  }>();

  const agents: AssistantAgent[] =
    botsCap && data?.enabled
      ? data.items
          .filter((agent) => !agent.builtin)
          .map((agent) => ({
            id: agent.id,
            name: agent.name,
            sprite: agent.sprite,
          }))
      : [];
  const loading = botsCap && projectId > 0 && data === undefined;

  const listedJobAgents: AssistantAgent[] = (data?.items ?? [])
    .filter((agent) => agent.builtin && agent.mode === "job")
    .map((agent) => ({
      id: agent.handle,
      name: agent.name,
      builtin: agent.handle,
      mode: "job" as const,
      sprite: agent.sprite,
    }));
  const jobAgents: AssistantAgent[] = !jobsAllowed
    ? []
    : listedJobAgents.length > 0
      ? listedJobAgents
      : [DEFAULT_RUNNER_AGENT];
  const resolve = (
    raw: string | undefined,
  ): { agent?: AssistantAgent; id?: string } => {
    const jobAgent = jobAgents.find((agent) => agent.id === raw);
    if (jobAgent) return { agent: jobAgent, id: jobAgent.id };
    // A member without `ai:chat`: default to a job bot.
    if (!chatAllowed && jobAgents[0]) {
      return { agent: jobAgents[0], id: jobAgents[0].id };
    }
    const agent = agents.find((it) => it.id === raw);
    return {
      agent,
      id: agent?.id ?? (loading && raw !== RUNNER_AGENT_ID ? raw : undefined),
    };
  };
  const picked = resolve(rawPicked);
  const active =
    followed?.projectId === projectId ? resolve(followed.agentId) : picked;

  return {
    agents,
    jobAgents,
    selected: active.agent,
    effectiveAgentId: active.id,
    picked: picked.agent,
    follow: (agentId) => setFollowed({ projectId, agentId }),
    unfollow: () => setFollowed(undefined),
    select: (agentId) => {
      if (projectId <= 0) return;
      setFollowed(undefined);
      setPicks((current) => ({ ...current, [projectId]: agentId }));
      rememberAssistantAgent(projectId, agentId);
    },
  };
};

/**
 * Whether `id` is a job-mode bot's (#E240): `job`, or one of `jobAgents`.
 * A job-mode bot's sessions are project-shared agent jobs.
 */
export const isJobAgentId = (
  jobAgents: AssistantAgent[],
  id: string | undefined,
): boolean =>
  !!id &&
  (id === RUNNER_AGENT_ID || jobAgents.some((agent) => agent.id === id));
