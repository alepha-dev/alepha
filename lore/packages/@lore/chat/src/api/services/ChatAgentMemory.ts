import type { UserAccountToken } from "alepha/security";

/**
 * Where a project's chat agent remembers (#Q4612): a folio of its own, in
 * the project's `agents` directory. Chat holds the agent and its
 * `memoryFolioId`; folios are Remember's, which chat does not import, so
 * `ChatAgentMemoryService` wires these hooks through `@lore/core`'s
 * `AgentMemoryFolioPort` (#Q4897).
 *
 * Both are best effort for chat: an agent is saved whether or not its folio
 * could be created (the app creates a missing one on the agent's first
 * run), and a row with no link is drawn without one.
 */
export class ChatAgentMemory {
  /**
   * Creates the agent's memory folio as `user`, and answers its id, or
   * nothing when it could not (Remember off, no `folio:write`).
   */
  public create?: (input: {
    projectId: number;
    agentId: string;
    name: string;
    user: UserAccountToken;
  }) => Promise<string | undefined>;

  /**
   * The short ids of memory folios, by id, for the link on the agents page.
   * A folio deleted since is left out.
   */
  public shortIds?: (
    projectId: number,
    folioIds: string[],
  ) => Promise<Record<string, number>>;

  /**
   * Reads a single agent's memory folio text and shortId for its session
   * preamble (#Q4895). Replaced by core's `AgentMemoryFolioPort` in #Q4897.
   */
  public read?: (
    projectId: number,
    folioId: string,
  ) => Promise<{ shortId: number; content: string } | undefined>;
}
