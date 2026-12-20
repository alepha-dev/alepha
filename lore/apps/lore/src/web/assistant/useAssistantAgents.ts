import type { BotController } from "@lore/chat/api";
import type { BuiltinBotTone } from "@lore/core/schemas";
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
 * Built-in `Job` bot id (#E236, #Q5597): the job-mode bot a prompt naming
 * none runs as, and the one offered while the bot list is not read yet.
 */
export const JOB_AGENT_ID = "job";

/**
 * A project bot (or a built-in job-mode bot, `Job` and the others the
 * server registers, #E240) the panel may talk to (#Q4827, #E236).
 */
export interface AssistantAgent {
  id: string;
  name: string;
  avatarId?: string;
  /**
   * A built-in's handle (`job`, ...), which `BotAvatar` draws by.
   */
  builtin?: string;
  /**
   * `job` for a job-mode built-in: its sessions are project-shared agent
   * jobs started from the prompt launcher.
   */
  mode?: "interactive" | "job";
  icon?: string;
  tone?: BuiltinBotTone;
}

/**
 * The built-in `Job` as offered before the bot list is read (#E240).
 */
export const DEFAULT_JOB_AGENT: AssistantAgent = {
  id: JOB_AGENT_ID,
  name: "Job",
  builtin: JOB_AGENT_ID,
  mode: "job",
  icon: "square-terminal",
  tone: "muted",
};

export interface UseAssistantAgentsOptions {
  /**
   * Whether the built-in `Lore` / custom chat bots are available to this
   * caller (`project:read` + `ai:chat`; Chat on or off, #Q5697).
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
   * The agent picked, or `undefined` for Lore: the remembered pick, while
   * it still exists (or a job-mode bot when selected / prompts-only).
   */
  selected?: AssistantAgent;
  /**
   * The active agent id (`undefined` for Lore, a job-mode bot's handle, or
   * a custom bot UUID), keeping the picked id while `listBots` is still
   * loading so direct URL reloads of a project-bot session do not briefly
   * bounce to Lore and wipe the loaded conversation (#Q5579).
   */
  effectiveAgentId?: string;
  select: (agentId: string | undefined) => void;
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

  const agents: AssistantAgent[] =
    botsCap && data?.enabled
      ? data.items
          .filter((agent) => !agent.builtin)
          .map((agent) => ({
            id: agent.id,
            name: agent.name,
            ...(agent.avatarId ? { avatarId: agent.avatarId } : {}),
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
      ...(agent.icon ? { icon: agent.icon } : {}),
      ...(agent.tone ? { tone: agent.tone } : {}),
    }));
  const jobAgents: AssistantAgent[] = !jobsAllowed
    ? []
    : listedJobAgents.length > 0
      ? listedJobAgents
      : [DEFAULT_JOB_AGENT];
  const pickedJobAgent = jobAgents.find((agent) => agent.id === rawPicked);

  let selected: AssistantAgent | undefined;
  let effectiveAgentId: string | undefined;
  if (pickedJobAgent) {
    selected = pickedJobAgent;
    effectiveAgentId = pickedJobAgent.id;
  } else if (!chatAllowed && jobAgents[0]) {
    // No bot engine, or a member without `ai:chat`: default to Job.
    selected = jobAgents[0];
    effectiveAgentId = jobAgents[0].id;
  } else {
    selected = agents.find((agent) => agent.id === rawPicked);
    effectiveAgentId =
      selected?.id ??
      (loading && rawPicked !== JOB_AGENT_ID ? rawPicked : undefined);
  }

  return {
    agents,
    jobAgents,
    selected,
    effectiveAgentId,
    select: (agentId) => {
      if (projectId <= 0) return;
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
  !!id && (id === JOB_AGENT_ID || jobAgents.some((agent) => agent.id === id));
