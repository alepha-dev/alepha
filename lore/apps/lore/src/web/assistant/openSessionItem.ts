import type { AssistantSessionResource } from "@lore/chat/schemas";

import type { AgentSessionListItem } from "./groupAgentSessions.ts";

export interface OpenSessionItemOptions {
  id: string;
  session: AssistantSessionResource;
  title?: string;
  /**
   * When its last message was sent, which dates a chat in the list.
   */
  lastAt?: string;
}

/**
 * The open session as a row of the sidebar (#Q6855), for one the list leaves
 * out: past its first page, or an automated run that ended well. Undefined
 * until its date is known, which says its group. Never pinned: the list holds
 * every pinned session.
 */
export const openSessionItem = (
  options: OpenSessionItemOptions,
): AgentSessionListItem | undefined => {
  const { id, session, title, lastAt } = options;
  const job = session.hostJob;
  const updatedAt = job
    ? (job.endedAt ?? job.startedAt ?? job.queuedAt)
    : lastAt;
  if (!updatedAt) return undefined;
  return {
    id,
    ...(title ? { title } : {}),
    updatedAt,
    agent: session.agent ?? "lore",
    status: session.activeStatus,
    warm: session.warm,
    pinned: false,
    ...(job
      ? {
          hostJobId: job.id,
          jobStatus: job.awaitsMachine ? "queued" : job.status,
          ...(job.prompt ? { prompt: job.prompt } : {}),
        }
      : {}),
  };
};
