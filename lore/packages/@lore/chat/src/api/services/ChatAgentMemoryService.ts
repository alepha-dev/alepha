import {
  AgentMemoryFolioPort,
  JobKeyService,
  McpProjectScope,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { chatAgents } from "../entities/chatAgents.ts";
import { ChatAgentMemory } from "./ChatAgentMemory.ts";
import { ChatAgentRunner } from "./ChatAgentRunner.ts";

/**
 * A project chat agent's memory (#Q4612, #Q4897): a text folio named after the
 * agent, in the project's `agents` directory, read into every session preamble
 * after its playbook and rewritten by `memory_update`.
 *
 * Lives in `@lore/chat/api` and reaches Remember folios strictly through
 * `@lore/core`'s `AgentMemoryFolioPort` (preserving package boundaries).
 *
 * `@lore` has no memory: only a project agent's chat job key (`chatAgentId`
 * set at job launch in #Q4895) — or, until #Q4899 removes Alepha AI, an
 * in-process `ChatAgentRunner.agentOfRun()` — may write its own agent's
 * memory folio, never taking an agent id from tool arguments.
 */
export class ChatAgentMemoryService {
  /**
   * The directory memory folios live in, at the root of the folio tree.
   */
  public static readonly DIRECTORY = "agents";

  /**
   * The most a memory holds, in characters: past it the agent compacts.
   */
  public static readonly CAP = 8000;

  protected readonly folios = $inject(AgentMemoryFolioPort);
  protected readonly chatMemory = $inject(ChatAgentMemory);
  protected readonly keys = $inject(JobKeyService);
  protected readonly runner = $inject(ChatAgentRunner);
  protected readonly scope = $inject(McpProjectScope);
  protected readonly agents = $repository(chatAgents);

  constructor() {
    this.chatMemory.create = (input) =>
      this.create(input.projectId, input.name, input.user);
    this.chatMemory.shortIds = (projectId, folioIds) =>
      this.folios.shortIds(projectId, folioIds);
    this.chatMemory.read = (projectId, folioId) =>
      this.read(projectId, folioId);
  }

  /**
   * Reads the memory folio text and shortId, or `undefined` when missing,
   * deleted, protected, or not a text folio.
   */
  public async read(
    projectId: number,
    folioId: string | undefined,
  ): Promise<{ shortId: number; content: string } | undefined> {
    if (!folioId) return undefined;
    return this.folios.readText(projectId, folioId);
  }

  /**
   * Creates a memory folio in the `agents` directory as `user`.
   */
  public async create(
    projectId: number,
    name: string,
    user: UserAccountToken,
  ): Promise<string | undefined> {
    return this.folios.createInDirectory({
      projectId,
      directory: ChatAgentMemoryService.DIRECTORY,
      title: name,
      summary: `What the chat agent ${name} remembers between conversations: read into each of its runs, rewritten by it.`,
      user,
    });
  }

  /**
   * Rewrites the memory of the project chat agent bound to the active chat
   * job key (`chatAgentId`), or (until #Q4899) an active in-process project
   * agent run. Refuses non-chat job keys, member tokens, and `@lore`.
   */
  public async write(
    content: string,
    user: UserAccountToken | undefined,
  ): Promise<{ id: string; shortId: number; length: number }> {
    if (!user) {
      throw new ForbiddenError(
        "memory_update requires an authenticated chat agent session.",
      );
    }

    const key = await this.keys.current();
    let projectId: number | undefined;
    let agentId: string | undefined;

    if (key) {
      if (!key.chatSessionId) {
        throw new ForbiddenError(
          "memory_update is only available to a chat session, not a non-chat agent job.",
        );
      }
      if (!key.chatAgentId) {
        throw new ForbiddenError(
          "memory_update is a chat agent's own: @lore has no memory folio.",
        );
      }
      projectId = key.projectId;
      agentId = key.chatAgentId;
    } else {
      // Legacy Alepha AI in-process run path (removed in #Q4899).
      agentId = this.runner.agentOfRun();
      projectId = this.scope.pinnedProject();
      if (!agentId || projectId === undefined) {
        throw new ForbiddenError(
          "memory_update is a chat agent's own: it runs only in a project chat agent's session, not with a member token.",
        );
      }
    }

    if (content.length > ChatAgentMemoryService.CAP) {
      throw new BadRequestError(
        `That memory is ${content.length} characters, past the ${ChatAgentMemoryService.CAP} it may hold. Compact it: merge what repeats, drop what matters least, and call memory_update again with the whole of it.`,
      );
    }

    const agent = await this.agents.findOne({
      where: {
        id: { eq: agentId },
        projectId: { eq: projectId },
        deletedAt: { isNull: true },
      },
    });
    if (!agent) {
      throw new BadRequestError("This agent no longer exists.");
    }

    let folioId = agent.memoryFolioId;
    const existing = folioId
      ? await this.folios.readText(projectId, folioId)
      : undefined;
    if (!existing) {
      // Missing folio (created before #Q4612, or deleted since): create one first.
      // If `folioId` still points to a non-text/protected folio, `updateText`
      // refuses it below instead of silently replacing it.
      if (!folioId) {
        const created = await this.create(projectId, agent.name, user);
        if (!created) {
          throw new BadRequestError(
            "Agent memory folios require the Remember capability.",
          );
        }
        await this.agents.updateById(agent.id, { memoryFolioId: created });
        folioId = created;
      } else {
        // Check if it was deleted vs protected/table: updateText will check live status.
        try {
          const saved = await this.folios.updateText({
            projectId,
            folioId,
            content,
            user,
          });
          return {
            id: saved.id,
            shortId: saved.shortId,
            length: content.length,
          };
        } catch (error) {
          // If the old folio was deleted, create a replacement; if protected/non-text, rethrow.
          const shortMap = await this.folios.shortIds(projectId, [folioId]);
          if (folioId in shortMap) {
            throw error;
          }
          const created = await this.create(projectId, agent.name, user);
          if (!created) {
            throw new BadRequestError(
              "Agent memory folios require the Remember capability.",
            );
          }
          await this.agents.updateById(agent.id, { memoryFolioId: created });
          folioId = created;
        }
      }
    }

    if (!folioId) {
      throw new BadRequestError(
        "Agent memory folios require the Remember capability.",
      );
    }

    const saved = await this.folios.updateText({
      projectId,
      folioId,
      content,
      user,
    });
    return { id: saved.id, shortId: saved.shortId, length: content.length };
  }
}
