import { ProjectRoster } from "@lore/core/api";
import { $inject } from "alepha";
import { FileService } from "alepha/api/files";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError, ValidationError } from "alepha/server";

import { type ChatAgent, chatAgents } from "../entities/chatAgents.ts";
import type {
  ChatAgentBody,
  ChatAgentResource,
} from "../schemas/chatAgentResourceSchema.ts";
import { ChatAgentMemory } from "./ChatAgentMemory.ts";
import { ChatBuckets } from "./ChatBuckets.ts";
import {
  type ChatAgentPersona,
  ChatResponderRegistry,
} from "./ChatResponderRegistry.ts";

/**
 * A project's chat agents (#E170, #Q4196): create, read, edit and delete,
 * and the handle rules.
 *
 * A handle is what a message mentions: lowercase letters, digits and `-`, 2
 * to 32 characters, unique among the project's live agents, never a
 * built-in's (`lore`), never a member's mention handle. A member who takes
 * an agent's handle later loses to the agent, as with `@lore`.
 *
 * An agent may declare the tools it uses (#Q4430), each a name the
 * assistant has (`ChatResponderRegistry.toolNames`): a typo is refused when
 * the agent is saved, not found out when a run offers nothing.
 *
 * Who may call what is the controller's (`chat:agent` for writes); this
 * checks what a row may hold.
 */
export class ChatAgentService {
  public static readonly HANDLE = /^[a-z0-9-]{2,32}$/;

  /**
   * Handles no project agent takes, whether or not AI is on: `lore` is the
   * built-in's even while it is not registered, so switching AI on never
   * finds a project agent in its place.
   */
  public static readonly RESERVED = ["lore"];

  protected readonly agents = $repository(chatAgents);
  protected readonly registry = $inject(ChatResponderRegistry);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly files = $inject(FileService);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly memory = $inject(ChatAgentMemory);
  protected readonly log = $logger();

  /**
   * Whether any agent answers: AI is on, so the engine is registered.
   */
  public enabled(): boolean {
    return !!this.registry.engine();
  }

  /**
   * `lore` (when AI is on) then the project's live agents: the one list,
   * read by the composer and the settings page alike.
   */
  public async list(projectId: number): Promise<ChatAgentResource[]> {
    const builtins = this.registry
      .builtins()
      .map((responder): ChatAgentResource => ({
        id: responder.name,
        handle: responder.name,
        name: responder.label,
        builtin: true,
      }));
    const own = await this.agents.findMany({
      where: { projectId: { eq: projectId }, deletedAt: { isNull: true } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
    });
    const shortIds = await this.memoryShortIds(projectId, own);
    return [
      ...builtins,
      ...own.map((agent) => this.toResource(agent, false, shortIds)),
    ];
  }

  /**
   * One live agent, its pre-prompt included: a playbook is no secret to the
   * members who read chat.
   */
  public async get(
    projectId: number,
    agentId: string,
  ): Promise<ChatAgentResource> {
    const agent = await this.live(projectId, agentId);
    const shortIds = await this.memoryShortIds(projectId, [agent]);
    return this.toResource(agent, true, shortIds);
  }

  /**
   * The short ids of the agents' memory folios, for their links: none when
   * the app gives no lookup or it fails.
   */
  protected async memoryShortIds(
    projectId: number,
    agents: ChatAgent[],
  ): Promise<Record<string, number>> {
    const ids = agents.flatMap((agent) =>
      agent.memoryFolioId ? [agent.memoryFolioId] : [],
    );
    if (!ids.length || !this.memory.shortIds) return {};
    try {
      return await this.memory.shortIds(projectId, ids);
    } catch (error) {
      this.log.warn("Chat agents: memory folios could not be read", error);
      return {};
    }
  }

  /**
   * Every tool name an agent may declare.
   */
  public toolNames(): string[] {
    return this.registry.toolNames();
  }

  public async create(
    projectId: number,
    user: UserAccountToken,
    body: ChatAgentBody,
  ): Promise<ChatAgentResource> {
    const handle = await this.assertHandle(projectId, body.handle);
    const tools = this.assertTools(body.tools ?? []);
    if (body.avatar) await this.assertAvatar(body.avatar, user);
    const agent = await this.agents.create({
      projectId,
      handle,
      name: body.name.trim(),
      prePrompt: body.prePrompt ?? "",
      ...(body.avatar ? { avatar: body.avatar } : {}),
      ...(body.model?.trim() ? { model: body.model.trim() } : {}),
      ...(tools.length ? { tools } : {}),
      createdBy: user.id,
    });
    // Its memory (#Q4612), created with it, as its creator: best effort,
    // since the agent's first run creates one that is missing.
    const memoryFolioId = await this.memory
      .create?.({ projectId, agentId: agent.id, name: agent.name, user })
      .catch((error: unknown) => {
        this.log.warn("Chat agent: its memory folio was not created", error);
        return undefined;
      });
    if (!memoryFolioId) return this.toResource(agent, true);
    const saved = await this.agents.updateById(agent.id, { memoryFolioId });
    return this.get(projectId, saved.id);
  }

  /**
   * Only the fields given change; `avatar` and `model` set to `null` are
   * removed, and an empty `tools` goes back to every tool.
   */
  public async update(
    projectId: number,
    agentId: string,
    user: UserAccountToken,
    body: Partial<ChatAgentBody>,
  ): Promise<ChatAgentResource> {
    const agent = await this.live(projectId, agentId);
    const patch: Record<string, unknown> = {};
    if (body.handle !== undefined && body.handle !== agent.handle) {
      patch.handle = await this.assertHandle(projectId, body.handle, agent.id);
    }
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.prePrompt !== undefined) patch.prePrompt = body.prePrompt;
    if (body.model !== undefined) {
      patch.model = body.model?.trim() ? body.model.trim() : null;
    }
    if (body.tools !== undefined) {
      const tools = this.assertTools(body.tools);
      patch.tools = tools.length ? tools : null;
    }
    let replaced: string | undefined;
    if (body.avatar !== undefined && body.avatar !== (agent.avatar ?? null)) {
      if (body.avatar) await this.assertAvatar(body.avatar, user);
      patch.avatar = body.avatar ?? null;
      replaced = agent.avatar;
    }
    const updated = Object.keys(patch).length
      ? await this.agents.updateById(agent.id, patch as never)
      : agent;
    // The old picture is nobody's any more: no answer points at a file,
    // they read the agent's current one.
    if (replaced) {
      await this.files.deleteFiles([replaced], {
        bucket: ChatBuckets.AGENT_AVATAR_BUCKET,
      });
    }
    return this.toResource(updated, true);
  }

  /**
   * A soft delete: the handle is freed and the row and its avatar kept, so
   * past answers still show the agent's name and picture.
   */
  public async remove(projectId: number, agentId: string): Promise<void> {
    const agent = await this.live(projectId, agentId);
    await this.agents.updateById(agent.id, {
      handle: null,
      deletedAt: this.dateTime.nowISOString(),
    } as never);
  }

  public toResource(
    agent: ChatAgent,
    full = false,
    memoryShortIds: Record<string, number> = {},
  ): ChatAgentResource {
    const memoryShortId = agent.memoryFolioId
      ? memoryShortIds[agent.memoryFolioId]
      : undefined;
    return {
      id: agent.id,
      handle: agent.handle ?? "",
      name: agent.name,
      builtin: false,
      ...(agent.avatar
        ? { avatarId: agent.avatar, avatarUrl: `/api/files/${agent.avatar}` }
        : {}),
      ...(agent.model ? { model: agent.model } : {}),
      ...(agent.tools?.length ? { tools: agent.tools } : {}),
      ...(agent.memoryFolioId ? { memoryFolioId: agent.memoryFolioId } : {}),
      ...(memoryShortId !== undefined
        ? { memoryFolioShortId: memoryShortId }
        : {}),
      ...(agent.createdBy ? { createdBy: agent.createdBy } : {}),
      createdAt: agent.createdAt,
      ...(agent.deletedAt ? { deletedAt: agent.deletedAt } : {}),
      ...(full ? { prePrompt: agent.prePrompt } : {}),
    };
  }

  /**
   * What a run of one live agent is (#Q4827): its name, playbook, model,
   * tools and memory, for a turn started outside a room, the assistant's
   * panel. A 404 for an agent deleted or of another project.
   */
  public async persona(
    projectId: number,
    agentId: string,
  ): Promise<ChatAgentPersona> {
    return ChatAgentService.personaOf(await this.live(projectId, agentId));
  }

  /**
   * An agent's row as a run reads it.
   */
  public static personaOf(agent: ChatAgent): ChatAgentPersona {
    return {
      id: agent.id,
      name: agent.name,
      instructions: agent.prePrompt,
      ...(agent.model ? { model: agent.model } : {}),
      ...(agent.tools?.length ? { tools: agent.tools } : {}),
      ...(agent.memoryFolioId ? { memoryFolioId: agent.memoryFolioId } : {}),
    };
  }

  protected async live(projectId: number, agentId: string): Promise<ChatAgent> {
    const agent = await this.agents.findOne({
      where: {
        id: { eq: agentId },
        projectId: { eq: projectId },
        deletedAt: { isNull: true },
      },
    });
    if (!agent) throw new NotFoundError("Agent not found");
    return agent;
  }

  /**
   * The handle, normalised, or a refusal on the `handle` field saying why.
   */
  protected async assertHandle(
    projectId: number,
    raw: string,
    selfId?: string,
  ): Promise<string> {
    const handle = raw.trim().toLowerCase();
    const refuse = (message: string) =>
      new ValidationError(
        { part: "body", issues: [{ path: "/handle", message }] },
        { message },
      );
    if (!ChatAgentService.HANDLE.test(handle)) {
      throw refuse(
        "A handle is 2 to 32 lowercase letters, digits or dashes, like jarvis",
      );
    }
    if (
      ChatAgentService.RESERVED.includes(handle) ||
      this.registry.builtins().some((it) => it.name === handle)
    ) {
      throw refuse(`@${handle} is the built-in agent`);
    }
    const taken = await this.agents.findOne({
      where: {
        projectId: { eq: projectId },
        handle: { eq: handle },
        deletedAt: { isNull: true },
      },
    });
    if (taken && taken.id !== selfId) {
      throw refuse(`Another agent here is already @${handle}`);
    }
    const members = await this.roster.of(projectId);
    if (members.some((it) => it.name.toLowerCase() === handle)) {
      throw refuse(`A member of the project is already @${handle}`);
    }
    return handle;
  }

  /**
   * The declared tools, trimmed and without repeats, in the order given, or
   * a refusal on the `tools` field naming the first one the assistant does
   * not have, with the names it does.
   */
  protected assertTools(raw: string[]): string[] {
    const tools = [...new Set(raw.map((name) => name.trim()).filter(Boolean))];
    if (!tools.length) return tools;
    const known = this.registry.toolNames();
    const unknown = tools.find((name) => !known.includes(name));
    if (unknown) {
      const message = known.length
        ? `No tool is named '${unknown}'. An agent may declare: ${known.join(", ")}`
        : `No tool is named '${unknown}': this Lore's assistant has no tools`;
      throw new ValidationError(
        { part: "body", issues: [{ path: "/tools", message }] },
        { message },
      );
    }
    return tools;
  }

  /**
   * An avatar is an image its setter uploaded to the agent avatar bucket.
   */
  protected async assertAvatar(
    fileId: string,
    user: UserAccountToken,
  ): Promise<void> {
    const found = await this.files.fileRepository.findOne({
      where: {
        id: { eq: fileId },
        creator: { eq: user.id },
        bucket: { eq: ChatBuckets.AGENT_AVATAR_BUCKET },
      },
    });
    if (!found) {
      const message = "Upload the avatar to chat-agent-avatars first";
      throw new ValidationError(
        { part: "body", issues: [{ path: "/avatar", message }] },
        { message },
      );
    }
  }
}
