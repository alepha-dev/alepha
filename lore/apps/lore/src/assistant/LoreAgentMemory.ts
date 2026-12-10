import { ChatAgentMemory, ChatAgentRunner, chatAgents } from "@lore/chat/api";
import { McpProjectScope, ProjectSecurityService } from "@lore/core/api";
import { FolioController, FolioDirectoryService } from "@lore/remember/api";
import { folios } from "@lore/remember/schemas";
import { $inject, Alepha } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError } from "alepha/server";

/**
 * A project chat agent's memory (#Q4612): a text folio named after the
 * agent, in the project's `agents` directory, read into every run after its
 * playbook and rewritten by its own `memory_update`.
 *
 * A folio by design: versioned text with a history, which a member reads
 * and edits by hand. Every write goes through `FolioController`, as the
 * member whose run it is, so the folio's gate, revision log and search text
 * are the folio's own, and the History tab shows each change.
 *
 * `@lore` has no memory: only a project agent's run carries the agent
 * (`ChatAgentRunner.agentOfRun`), and the write reaches that agent's folio
 * and no other, whatever the model passes.
 */
export class LoreAgentMemory {
  /**
   * The directory memory folios live in, at the root of the folio tree.
   */
  public static readonly DIRECTORY = "agents";

  /**
   * The most a memory holds, in characters: past it the agent compacts.
   */
  public static readonly CAP = 8000;

  protected readonly alepha = $inject(Alepha);
  protected readonly chatMemory = $inject(ChatAgentMemory);
  protected readonly runner = $inject(ChatAgentRunner);
  protected readonly scope = $inject(McpProjectScope);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly folios = $repository(folios);
  protected readonly agents = $repository(chatAgents);

  constructor() {
    this.chatMemory.create = (input) =>
      this.create(input.projectId, input.name, input.user);
    this.chatMemory.shortIds = (projectId, folioIds) =>
      this.shortIds(projectId, folioIds);
    this.chatMemory.read = (projectId, folioId) =>
      this.read(projectId, folioId);
  }

  /**
   * The memory's text, or nothing: no folio yet, one deleted since, or a
   * folio no longer readable as text (made a table, or protected by hand).
   */
  public async read(
    projectId: number,
    folioId: string | undefined,
  ): Promise<{ shortId: number; content: string } | undefined> {
    const folio = await this.live(projectId, folioId);
    if (!folio || folio.type !== "text" || folio.protected) return undefined;
    return { shortId: folio.shortId, content: folio.content };
  }

  /**
   * Rewrite the memory of the agent whose run this is, as `user`: refused
   * outside a project agent's run, and past {@link CAP}. A memory with no
   * folio (created before #Q4612, or deleted since) gets one first.
   */
  public async write(
    content: string,
    user: UserAccountToken,
  ): Promise<{ id: string; shortId: number; length: number }> {
    const agentId = this.runner.agentOfRun();
    const projectId = this.scope.pinnedProject();
    if (!agentId || projectId === undefined) {
      throw new BadRequestError(
        "memory_update is a chat agent's own: it runs only in that agent's answer in a room.",
      );
    }
    if (content.length > LoreAgentMemory.CAP) {
      throw new BadRequestError(
        `That memory is ${content.length} characters, past the ${LoreAgentMemory.CAP} it may hold. Compact it: merge what repeats, drop what matters least, and call memory_update again with the whole of it.`,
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
    let folio = await this.live(projectId, agent.memoryFolioId);
    if (!folio) {
      const created = await this.create(projectId, agent.name, user);
      await this.agents.updateById(agent.id, { memoryFolioId: created });
      folio = await this.live(projectId, created);
    }
    if (!folio || folio.type !== "text" || folio.protected) {
      throw new BadRequestError(
        "This agent's memory folio is not a plain text folio any more: a member can make it one again, or remove it so a new one is created.",
      );
    }
    const saved = await this.alepha
      .inject(FolioController)
      .update.run({ params: { id: folio.id }, body: { content } }, { user });
    return { id: saved.id, shortId: saved.shortId, length: content.length };
  }

  /**
   * Create a memory folio named `name` in the `agents` directory, made at
   * the root if missing and reused after, as `user` (who needs
   * `folio:write`, and Remember on).
   */
  protected async create(
    projectId: number,
    name: string,
    user: UserAccountToken,
  ): Promise<string> {
    const folio = this.alepha.inject(FolioController);
    const saved = await folio.create.run(
      {
        body: {
          projectId,
          title: name,
          directoryId: await this.directory(projectId),
          content: "",
          summary: `What the chat agent ${name} remembers between conversations: read into each of its runs, rewritten by it.`,
        },
      },
      { user },
    );
    return saved.id;
  }

  /**
   * The id of the project's `agents` directory, at the root, created when
   * missing. Matched as the tree's badges are: trimmed, any case.
   */
  protected async directory(projectId: number): Promise<string> {
    const directories = this.alepha.inject(FolioDirectoryService);
    const root = await directories.listChildren(projectId, undefined);
    const found = root.find(
      (it) => it.name.trim().toLowerCase() === LoreAgentMemory.DIRECTORY,
    );
    if (found) return found.id;
    const created = await directories.create({
      projectId,
      name: LoreAgentMemory.DIRECTORY,
    });
    return created.id;
  }

  /**
   * The links' short ids: none while Remember is off, whose folio pages
   * are off with it.
   */
  protected async shortIds(
    projectId: number,
    folioIds: string[],
  ): Promise<Record<string, number>> {
    const enabled = await this.security.capabilitiesOf(projectId);
    if (!("remember" in enabled)) return {};
    const rows = await this.folios.findMany({
      where: { id: { inArray: folioIds }, projectId: { eq: projectId } },
    });
    return Object.fromEntries(rows.map((it) => [it.id, it.shortId]));
  }

  /**
   * The folio, when it is still there and in `projectId`.
   */
  protected async live(projectId: number, folioId: string | undefined) {
    if (!folioId) return undefined;
    const folio = await this.folios.findOne({
      where: { id: { eq: folioId }, projectId: { eq: projectId } },
    });
    return folio ?? undefined;
  }
}
