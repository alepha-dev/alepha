import { ProjectRoster } from "@lore/core/api";
import { AttachmentContentService, ProjectTools } from "@lore/core/mcp";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError, NotFoundError } from "alepha/server";

import { ChatAgentController } from "../../api/controllers/ChatAgentController.ts";
import { ChatMessageController } from "../../api/controllers/ChatMessageController.ts";
import { ChatRoomController } from "../../api/controllers/ChatRoomController.ts";
import {
  CHAT_AGENT_SOURCES,
  type ChatAgentResource,
} from "../../api/schemas/chatAgentResourceSchema.ts";

/**
 * Chat from an agent (#E161, #Q3933): the rooms, a room's messages, a
 * message sent as the caller, and the project's chat agents (#E170,
 * #Q4200). Each pairs with a `lore chat ...` command.
 *
 * They call the API's own actions, so its rules are theirs: a private room
 * the caller is not in does not exist here either, and a sent `@lore` starts
 * a run with the caller's rights, under the same pin and limits as the web.
 */
export class ChatTools {
  protected readonly rooms = $inject(ChatRoomController);
  protected readonly messages = $inject(ChatMessageController);
  protected readonly agents = $inject(ChatAgentController);
  protected readonly projectTools = $inject(ProjectTools);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly attachmentContent = $inject(AttachmentContentService);

  protected readonly projectParams = {
    project: z
      .integer()
      .describe("Project ID. Required if project_name is not provided.")
      .optional(),
    project_name: z
      .string()
      .describe("Project name (case-insensitive). Alternative to `project`.")
      .optional(),
  };

  chat_room_list = $tool({
    description:
      "List the chat rooms of a project you can see: open rooms and the private rooms you are in, with how many messages and mentions of you are unread in each.",
    title: "List chat rooms",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({ ...this.projectParams }),
      result: z.object({
        rooms: z.array(
          z.object({
            name: z.text(),
            private: z.boolean(),
            archived: z.boolean(),
            joined: z.boolean(),
            unread: z.integer(),
            mentions: z.integer(),
            direct: z.text().optional(),
          }),
        ),
      }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      const [rooms, unread] = await Promise.all([
        this.rooms.listChatRooms({ params: { projectId } }),
        this.messages.getChatUnreadCounts({ params: { projectId } }),
      ]);
      const counts = new Map(unread.items.map((row) => [row.roomId, row]));
      return {
        rooms: rooms.items.map((room) => ({
          name: room.name,
          private: room.private,
          archived: !!room.archivedAt,
          joined: room.joined,
          unread: counts.get(room.id)?.unread ?? 0,
          mentions: counts.get(room.id)?.mentions ?? 0,
          ...(room.direct
            ? { direct: room.direct.handle ?? room.direct.userId }
            : {}),
        })),
      };
    },
  });

  chat_message_list = $tool({
    description:
      "Read a chat room's or direct message's latest messages, newest first. Pass either `room` or `to` (a member's handle). Pass `before` (a message id from the last page) for the page before it.",
    title: "Read chat messages",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({
        room: z
          .string()
          .describe("The room's name, as chat_room_list gives it: `general`.")
          .optional(),
        to: z
          .string()
          .describe(
            "A project member's handle (e.g. `alice` or `@alice`) to read your direct messages with them, in place of `room`.",
          )
          .optional(),
        before: z
          .string()
          .describe("A message id: return the messages older than it.")
          .optional(),
        limit: z
          .integer()
          .min(1)
          .max(100)
          .describe("How many, 50 by default.")
          .optional(),
        ...this.projectParams,
      }),
      result: z.object({
        messages: z.array(
          z.object({
            id: z.text(),
            author: z.text(),
            // A message, not a label: `z.text()` caps at 255 (#Q4334).
            body: z.text({ size: "rich" }),
            createdAt: z.text(),
            edited: z.boolean(),
            deleted: z.boolean(),
          }),
        ),
        hasMore: z.boolean(),
      }),
    },
    handler: async ({ params }) => {
      const target = await this.roomOrDirect(params, false);
      if (!target) {
        return { messages: [], hasMore: false };
      }
      const { projectId, roomId } = target;
      const page = await this.messages.listChatMessages({
        params: { projectId, roomId },
        query: {
          ...(params.before ? { before: params.before } : {}),
          ...(params.limit ? { limit: params.limit } : {}),
        },
      });
      return {
        messages: page.items.map((message) => ({
          id: message.id,
          author:
            message.agentName ??
            message.agent ??
            message.authorId ??
            "a removed member",
          body: message.body,
          createdAt: message.createdAt,
          edited: !!message.editedAt,
          deleted: !!message.deletedAt,
        })),
        hasMore: page.hasMore,
      };
    },
  });

  /**
   * Open a file attached to a chat message (#Q5160): what a chat agent
   * calls to look at the image a member sent it. Allowed in every chat
   * (`ChatToolPolicy.ATTACHMENT_TOOL`).
   */
  chat_attachment_get = $tool({
    description:
      "Open a file attached to a chat message in a room you can see, by its id. An image comes back inline as an image you can look at, a text-like file (txt, csv, json, markdown) decoded, anything else as a note naming it. A chat turn names the files the member attached with their ids.",
    title: "Get chat attachment",
    annotations: { readOnlyHint: true, idempotentHint: true },
    rules: {
      "response.too-large": {
        limit: 16 * 1024 * 1024,
        reason:
          "Chat attachments up to 10 MiB are returned inline as base64 MCP content blocks (~13.3 MiB plus JSON-RPC envelope)",
      },
    },
    schema: {
      params: z.object({
        file: z
          .string()
          .describe("The file's id, as the message or the turn names it."),
        ...this.projectParams,
      }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      const file = await this.messages.getChatAttachment({
        params: { projectId, fileId: params.file },
      });
      return this.attachmentContent.render(file);
    },
  });

  chat_message_send = $tool({
    description:
      "Post a message in a chat room or direct message, as you. Pass either `room` or `to` (a member's handle; opens the direct room on first send). Markdown, 4000 characters at most. `@name` mentions a member who can see the room and notifies them; `@lore`, or a project agent's handle (chat_agent_list), asks that agent, which answers in the room with your rights. `#Q12` references link.",
    title: "Send a chat message",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: z.object({
        room: z.string().describe("The room's name: `general`.").optional(),
        to: z
          .string()
          .describe(
            "A project member's handle (e.g. `alice` or `@alice`) to send a direct message to, in place of `room`.",
          )
          .optional(),
        body: z.string().describe("The message, in Markdown."),
        ...this.projectParams,
      }),
      result: z.object({ id: z.text() }),
    },
    handler: async ({ params }) => {
      const target = await this.roomOrDirect(params, true);
      const { projectId, roomId } = target!;
      const sent = await this.messages.sendChatMessage({
        params: { projectId, roomId },
        body: { body: params.body },
      });
      return { id: sent.id };
    },
  });

  protected readonly agentSchema = z.object({
    handle: z.text(),
    name: z.text(),
    builtin: z.boolean(),
    host_id: z.uuid().optional(),
    host: z.text().optional(),
    agent_account_id: z.uuid().optional(),
    agent_account: z.text().optional(),
    model: z.text().optional(),
    source: z.enum(CHAT_AGENT_SOURCES).optional(),
    avatar: z.boolean(),
    tools: z.array(z.text()).optional(),
    pre_prompt: z.text({ size: "rich" }).optional(),
  });

  /**
   * What `tools` is on a create and on an update, in one wording.
   */
  protected static readonly TOOLS =
    "The tools it uses, by name, from `tools` in chat_agent_list: a run then sends those definitions alone instead of every tool, which is cheaper and leaves it more rounds. It is still offered only those the member who mentions it may use.";

  chat_agent_list = $tool({
    description:
      "List the project's chat agents a message can mention: the built-in `lore` (when AI is on) and the project's own, each with its handle, name, model (none means the instance default) and the tools it declares (none means every tool the member who mentions it may be offered). `enabled` is false when AI is off: no agent answers then. `tools` is every tool name an agent may declare.",
    title: "List chat agents",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({ ...this.projectParams }),
      result: z.object({
        agents: z.array(this.agentSchema),
        enabled: z.boolean(),
        tools: z.array(z.text()),
      }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      const page = await this.agents.listChatAgents({ params: { projectId } });
      return {
        agents: page.items.map((agent) => this.toAgent(agent)),
        enabled: page.enabled,
        tools: page.tools,
      };
    },
  });

  chat_agent_get = $tool({
    description:
      "Read one of the project's chat agents by its handle, its pre-prompt (persona and playbook) included.",
    title: "Read a chat agent",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({
        handle: z.string().describe("The agent's handle: `jarvis`."),
        ...this.projectParams,
      }),
      result: this.agentSchema,
    },
    handler: async ({ params }) => {
      const { projectId, agentId } = await this.agent(params);
      return this.toAgent(
        await this.agents.getChatAgent({ params: { projectId, agentId } }),
      );
    },
  });

  chat_agent_create = $tool({
    description:
      "Create a chat agent in the project (needs chat:agent): a handle members mention (2 to 32 lowercase letters, digits or dashes, not `lore`, not a member's), a display name, its pre-prompt (Markdown: what it does and how it answers, added after Lore's own instructions; every chat reader can read it, so keep secrets out), optional host (Agent host slug or id; omit for the project default), optional agent_account (account name or id; omit for the project default), optional model id (omit for the agent's default), optional source (`read` for read-only repository access at ./src, or `none`; defaults to `read` when the project has a git repository, else `none`; never `write`), and optionally the tools it uses (`tools`; none means every tool the member may be offered). An avatar is uploaded with `lore chat agent create --avatar <image>`: MCP carries no file.",
    title: "Create a chat agent",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: z.object({
        handle: z.string().describe("What a message mentions: `jarvis`."),
        name: z.string().describe("The display name: `Jarvis`."),
        pre_prompt: z
          .string()
          .describe("The persona and its playbook, in Markdown.")
          .optional(),
        host: z
          .string()
          .describe("Agent host slug or id; omit for the project default.")
          .optional(),
        agent_account: z
          .string()
          .describe("Agent account name or id; omit for the project default.")
          .optional(),
        model: z
          .string()
          .describe("A model id; omit for the account agent's default.")
          .optional(),
        source: z
          .enum(CHAT_AGENT_SOURCES)
          .describe(
            "Source code access: `read` (read-only ./src) or `none`. Omit for the default (`read` with a repository, else `none`).",
          )
          .optional(),
        tools: z
          .array(z.string())
          .describe(`${ChatTools.TOOLS} Omit for every tool.`)
          .optional(),
        ...this.projectParams,
      }),
      result: this.agentSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.toAgent(
        await this.agents.createChatAgent({
          params: { projectId },
          body: {
            handle: params.handle,
            name: params.name,
            prePrompt: params.pre_prompt ?? "",
            ...(params.host ? { host: params.host } : {}),
            ...(params.agent_account
              ? { agentAccount: params.agent_account }
              : {}),
            ...(params.model ? { model: params.model } : {}),
            ...(params.source ? { source: params.source } : {}),
            ...(params.tools ? { tools: params.tools } : {}),
          },
        }),
      );
    },
  });

  chat_agent_update = $tool({
    description:
      "Edit a chat agent by its handle (needs chat:agent): only the fields given change. `new_handle` renames what members mention; `host`, `agent_account`, or `model` set to an empty string goes back to the default; `source` is `read` or `none`; `tools` REPLACES the tools it declares, and an empty list goes back to every tool the member may be offered. The avatar changes with `lore chat agent update --avatar <image>` or `--no-avatar`.",
    title: "Edit a chat agent",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: z.object({
        handle: z.string().describe("The agent's current handle: `jarvis`."),
        new_handle: z.string().describe("Its new handle.").optional(),
        name: z.string().describe("Its new display name.").optional(),
        pre_prompt: z
          .string()
          .describe("Its new persona and playbook, in Markdown.")
          .optional(),
        host: z
          .string()
          .describe("Agent host slug or id, or empty string for the default.")
          .optional(),
        agent_account: z
          .string()
          .describe(
            "Agent account name or id, or empty string for the default.",
          )
          .optional(),
        model: z
          .string()
          .describe("A model id, or an empty string for the default.")
          .optional(),
        source: z
          .enum(CHAT_AGENT_SOURCES)
          .describe("Source code access: `read` or `none`.")
          .optional(),
        tools: z
          .array(z.string())
          .describe(
            `${ChatTools.TOOLS} REPLACES the whole list: pass every tool it should keep, or [] for every tool.`,
          )
          .optional(),
        ...this.projectParams,
      }),
      result: this.agentSchema,
    },
    handler: async ({ params }) => {
      const { projectId, agentId } = await this.agent(params);
      return this.toAgent(
        await this.agents.updateChatAgent({
          params: { projectId, agentId },
          body: {
            ...(params.new_handle ? { handle: params.new_handle } : {}),
            ...(params.name ? { name: params.name } : {}),
            ...(params.pre_prompt !== undefined
              ? { prePrompt: params.pre_prompt }
              : {}),
            ...(params.host !== undefined
              ? { host: params.host.trim() ? params.host : null }
              : {}),
            ...(params.agent_account !== undefined
              ? {
                  agentAccount: params.agent_account.trim()
                    ? params.agent_account
                    : null,
                }
              : {}),
            ...(params.model !== undefined
              ? { model: params.model.trim() ? params.model : null }
              : {}),
            ...(params.source !== undefined ? { source: params.source } : {}),
            ...(params.tools !== undefined ? { tools: params.tools } : {}),
          },
        }),
      );
    },
  });

  chat_agent_delete = $tool({
    description:
      "Delete a chat agent by its handle (needs chat:agent). Its past answers keep showing with its name and avatar, and its handle is free for another agent.",
    title: "Delete a chat agent",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: z.object({
        handle: z.string().describe("The agent's handle: `jarvis`."),
        ...this.projectParams,
      }),
      result: z.object({ ok: z.boolean() }),
    },
    handler: async ({ params }) => {
      const { projectId, agentId } = await this.agent(params);
      await this.agents.deleteChatAgent({ params: { projectId, agentId } });
      return { ok: true };
    },
  });

  protected toAgent(agent: ChatAgentResource) {
    return {
      handle: agent.handle,
      name: agent.name,
      builtin: agent.builtin,
      ...(agent.hostId ? { host_id: agent.hostId } : {}),
      ...(agent.hostSlug ? { host: agent.hostSlug } : {}),
      ...(agent.agentAccountId
        ? { agent_account_id: agent.agentAccountId }
        : {}),
      ...(agent.agentAccountName
        ? { agent_account: agent.agentAccountName }
        : {}),
      ...(agent.model ? { model: agent.model } : {}),
      ...(agent.source ? { source: agent.source } : {}),
      avatar: !!agent.avatarId,
      ...(agent.tools?.length ? { tools: agent.tools } : {}),
      ...(agent.prePrompt !== undefined ? { pre_prompt: agent.prePrompt } : {}),
    };
  }

  /**
   * A project's own agent by its handle; the built-in `lore` is not one.
   */
  protected async agent(params: {
    handle: string;
    project?: number;
    project_name?: string;
  }): Promise<{ projectId: number; agentId: string }> {
    const projectId = await this.projectTools.resolveProjectId(
      params.project,
      params.project_name,
    );
    const wanted = params.handle.replace(/^@/, "").toLowerCase();
    const page = await this.agents.listChatAgents({ params: { projectId } });
    const agent = page.items.find((it) => !it.builtin && it.handle === wanted);
    if (!agent) {
      throw new NotFoundError(
        `No agent @${wanted} in this project: chat_agent_list gives their handles.`,
      );
    }
    return { projectId, agentId: agent.id };
  }

  /**
   * Resolve either a named room or a direct message with a member handle
   * (`to`). When `createIfMissing` is true (send), opens the direct room on
   * first send; when false (list), returns `undefined` if no direct room exists
   * yet so read-only calls create nothing.
   */
  protected async roomOrDirect(
    params: {
      room?: string;
      to?: string;
      project?: number;
      project_name?: string;
    },
    createIfMissing: boolean,
  ): Promise<{ projectId: number; roomId: string } | undefined> {
    if (params.room && params.to) {
      throw new BadRequestError("Pass either `room` or `to`, not both.");
    }
    if (!params.room && !params.to) {
      throw new BadRequestError("Pass `room` or `to`.");
    }
    if (params.room) {
      return this.room({
        room: params.room,
        project: params.project,
        project_name: params.project_name,
      });
    }
    const projectId = await this.projectTools.resolveProjectId(
      params.project,
      params.project_name,
    );
    const wanted = params.to!.trim().replace(/^@/, "").toLowerCase();
    const roster = await this.roster.of(projectId);
    const member = roster.find(
      (it) =>
        it.name.toLowerCase() === wanted ||
        it.userId.toLowerCase() === wanted ||
        it.label.toLowerCase() === wanted,
    );
    if (!member) {
      throw new NotFoundError(`Member "${params.to}" not found`);
    }
    if (createIfMissing) {
      const direct = await this.rooms.openDirectChatRoom({
        params: { projectId },
        body: { userId: member.userId },
      });
      return { projectId, roomId: direct.id };
    }
    const rooms = await this.rooms.listChatRooms({ params: { projectId } });
    const existing = rooms.items.find(
      (it) => it.direct?.userId === member.userId,
    );
    if (!existing) {
      return undefined;
    }
    return { projectId, roomId: existing.id };
  }

  /**
   * A room by its name, among those the caller can see: a private room they
   * are not in is as unknown here as it is everywhere.
   */
  protected async room(params: {
    room: string;
    project?: number;
    project_name?: string;
  }): Promise<{ projectId: number; roomId: string }> {
    const projectId = await this.projectTools.resolveProjectId(
      params.project,
      params.project_name,
    );
    const rooms = await this.rooms.listChatRooms({ params: { projectId } });
    const room = rooms.items.find(
      (it) => it.name === params.room.replace(/^#/, "").toLowerCase(),
    );
    if (!room) {
      throw new NotFoundError(
        `No room named "${params.room}" here that you can see: chat_room_list gives their names.`,
      );
    }
    return { projectId, roomId: room.id };
  }
}
