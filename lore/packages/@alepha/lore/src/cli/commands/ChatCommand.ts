import type {
  ChatAgentController,
  ChatAgentResource,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import type { ProjectController } from "@lore/core/api";
import { $inject, AlephaError, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";
import { FileSystemProvider } from "alepha/system";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { AttachmentUploader } from "../services/AttachmentUploader.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore chat` (#E161, #Q3933): a project's chat rooms from a terminal or a
 * script. The pairs of `chat_room_list`, `chat_message_list` and
 * `chat_message_send`, of `chat_attachment_get` (`lore chat attachment get`,
 * #Q5160), and since #E170 (#Q4200) of the `chat_agent_*` tools, `lore chat agent ...`, which also uploads an agent's avatar: MCP
 * carries no file.
 */
export class ChatCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly render = $inject(LoreOutput);
  protected readonly rooms = $client<ChatRoomController>(this.client.scope());
  protected readonly messages = $client<ChatMessageController>(
    this.client.scope(),
  );
  protected readonly agents = $client<ChatAgentController>(this.client.scope());
  protected readonly projectApi = $client<ProjectController>(
    this.client.scope(),
  );
  protected readonly uploader = $inject(AttachmentUploader);
  protected readonly fs = $inject(FileSystemProvider);

  public readonly roomList = $command({
    name: "list",
    description:
      "The rooms you can see, open and private, with what is unread in each",
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const [rooms, unread] = await Promise.all([
        this.rooms.listChatRooms({ params: { projectId } }),
        this.messages.getChatUnreadCounts({ params: { projectId } }),
      ]);
      const counts = new Map(unread.items.map((row) => [row.roomId, row]));
      const rows = rooms.items.map((room) => ({
        name: room.name,
        private: room.private,
        archived: !!room.archivedAt,
        joined: room.joined,
        unread: counts.get(room.id)?.unread ?? 0,
        mentions: counts.get(room.id)?.mentions ?? 0,
        ...(room.direct
          ? { direct: room.direct.handle ?? room.direct.userId }
          : {}),
      }));
      if (flags.output === "json") {
        this.render.json(print, { rooms: rows });
        return;
      }
      this.render.list(
        print,
        rows.map((room) => ({
          handle: room.direct ? `@${room.direct}` : `#${room.name}`,
          title: room.direct ? "direct" : room.private ? "private" : "open",
          fields: [
            room.unread ? `${room.unread} unread` : undefined,
            room.mentions ? `${room.mentions} mentioning you` : undefined,
          ],
        })),
        undefined,
        "No room you can see.",
      );
    },
  });

  public readonly messageList = $command({
    name: "list",
    description: "A room's or direct message's latest messages, newest first",
    args: z
      .text({ title: "room", description: "The room's name: general." })
      .optional(),
    use: [$projectFlag()],
    flags: z.object({
      to: z
        .text({
          description:
            "A project member's handle to read your direct messages with them, in place of a room.",
        })
        .optional(),
      before: z
        .text({ description: "A message id: the messages older than it." })
        .optional(),
      limit: z
        .integer()
        .min(1)
        .max(100)
        .describe("How many, 50 by default, 100 at most.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const target = await this.resolveRoomOrDirect(
        args,
        flags.to,
        flags.project,
        false,
      );
      if (!target) {
        if (flags.output === "json") {
          this.render.json(print, { messages: [], hasMore: false });
        }
        return;
      }
      const { projectId, roomId } = target;
      const page = await this.messages.listChatMessages({
        params: { projectId, roomId },
        query: {
          ...(flags.before ? { before: flags.before } : {}),
          ...(flags.limit ? { limit: flags.limit } : {}),
        },
      });
      const rows = page.items.map((message) => ({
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
      }));
      if (flags.output === "json") {
        this.render.json(print, { messages: rows, hasMore: page.hasMore });
        return;
      }
      for (const row of rows.toReversed()) {
        print(
          `${row.createdAt}  ${row.author}: ${row.deleted ? "(deleted)" : row.body}`,
        );
      }
      if (page.hasMore) {
        print(`Older: --before ${rows.at(-1)?.id}`);
      }
    },
  });

  public readonly messageSend = $command({
    name: "send",
    description:
      "Post a message as you. Pass <room> <text>, or --to <member> <text> for a direct message. @name notifies a member; @lore or an agent's handle asks that agent, with your rights",
    args: z.tuple([
      z.text({
        title: "room",
        description: "The room's name (or the message when --to is passed).",
        size: "rich",
      }),
      // A message, not a label: a bare `z.text()` caps at 255 (#Q4334).
      z
        .text({
          title: "text",
          description: "The message, in Markdown.",
          size: "rich",
        })
        .optional(),
    ]),
    use: [$projectFlag()],
    flags: z.object({
      to: z
        .text({
          description:
            "A project member's handle to send a direct message to, in place of a room.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const [first, second] = args;
      let roomName: string | undefined;
      let text: string;
      if (flags.to) {
        if (second !== undefined) {
          throw new UsageError(
            "Pass either `<room> <text>` or `--to <member> <text>`, not both.",
          );
        }
        text = first;
      } else {
        if (second === undefined) {
          throw new UsageError(
            "Pass `<room> <text>`, or `--to <member> <text>` for a direct message.",
          );
        }
        roomName = first;
        text = second;
      }
      const target = await this.resolveRoomOrDirect(
        roomName,
        flags.to,
        flags.project,
        true,
      );
      const { projectId, roomId } = target!;
      const sent = await this.messages.sendChatMessage({
        params: { projectId, roomId },
        body: { body: text },
      });
      this.render.written(
        print,
        flags.output,
        { id: sent.id },
        flags.to
          ? `Sent to @${flags.to.replace(/^@/, "")}`
          : `Sent to #${roomName}`,
      );
    },
  });

  protected async resolveRoomOrDirect(
    roomName: string | undefined,
    to: string | undefined,
    project: string | undefined,
    createIfMissing: boolean,
  ): Promise<{ projectId: number; roomId: string } | undefined> {
    if (roomName && to) {
      throw new UsageError("Pass either a room name or --to, not both.");
    }
    if (!roomName && !to) {
      throw new UsageError("Pass a room name or --to <member>.");
    }
    if (roomName) {
      return this.resolveRoom(roomName, project);
    }
    const { projectId } = await this.projects.named(project);
    const members = await this.projectApi.getProjectUsers({
      params: { id: projectId },
    });
    const wanted = to!.trim().replace(/^@/, "").toLowerCase();
    const member = members.find(
      (it) =>
        it.username?.toLowerCase() === wanted ||
        it.id.toLowerCase() === wanted ||
        it.email?.split("@")[0]?.toLowerCase() === wanted,
    );
    if (!member) {
      throw new UsageError(
        `No member named "${to}" in this project (lore project info lists them).`,
      );
    }
    if (createIfMissing) {
      const direct = await this.rooms.openDirectChatRoom({
        params: { projectId },
        body: { userId: member.id },
      });
      return { projectId, roomId: direct.id };
    }
    const rooms = await this.rooms.listChatRooms({ params: { projectId } });
    const existing = rooms.items.find((it) => it.direct?.userId === member.id);
    if (!existing) {
      return undefined;
    }
    return { projectId, roomId: existing.id };
  }

  /**
   * A room by its name, among those the caller can see: a private room they
   * are not in is as unknown here as in the app.
   */
  protected async resolveRoom(
    name: string,
    project: string | undefined,
  ): Promise<{ projectId: number; roomId: string }> {
    const { projectId } = await this.projects.named(project);
    const rooms = await this.rooms.listChatRooms({ params: { projectId } });
    const wanted = name.replace(/^#/, "").toLowerCase();
    const room = rooms.items.find((it) => it.name === wanted);
    if (!room) {
      throw new AlephaError(
        `No room named "${name}" here that you can see: lore chat room list gives their names.`,
      );
    }
    return { projectId, roomId: room.id };
  }

  protected static readonly TEXT_LIKE = /^(text\/|application\/(json|csv))/;

  /**
   * `lore chat attachment get <file>`, the pair of `chat_attachment_get`
   * (#Q5160): text is printed, `--out` saves anything.
   */
  public readonly attachmentGet = $command({
    name: "get",
    description:
      "Read a file attached to a chat message: text is printed, --out saves anything",
    args: z.text({
      title: "file",
      description: "The file's id, as the message names it.",
    }),
    use: [$projectFlag()],
    flags: z.object({
      out: z
        .text({ description: "Save the file here instead of printing it." })
        .optional(),
    }),
    handler: async ({ args, flags, print, root }) => {
      const { projectId } = await this.projects.named(flags.project);
      const file = await this.messages.getChatAttachment({
        params: { projectId, fileId: args },
      });
      const bytes = Buffer.from(file.data, "base64");
      if (flags.out) {
        const path = this.fs.resolve(root, flags.out);
        await this.fs.writeFile(path, bytes);
        this.render.write(print, `Saved ${file.name} to ${path}`);
        return;
      }
      if (ChatCommand.TEXT_LIKE.test(file.mimeType)) {
        print(bytes.toString("utf8"));
        return;
      }
      throw new UsageError(
        `${file.name} is ${file.mimeType} (${file.size} bytes), which does not print. Pass --out <path> to save it.`,
      );
    },
  });

  public readonly attachment = $command({
    name: "attachment",
    description: "A chat message's files: read one",
    children: [this.attachmentGet],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly room = $command({
    name: "room",
    description: "A project's chat rooms: list them",
    children: [this.roomList],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly message = $command({
    name: "message",
    description: "A room's messages: read them, send one",
    children: [this.messageList, this.messageSend],
    handler: async ({ help }) => {
      help();
    },
  });

  protected static readonly SOURCES = ["read", "none"] as const;

  protected static readonly HANDLE_ARG = z.text({
    title: "handle",
    description: "The agent's handle: jarvis.",
  });

  protected static readonly AGENT_FLAGS = {
    name: z.text({ description: "The display name: Jarvis." }).optional(),
    "pre-prompt": z
      .text({
        size: "rich",
        atFile: true,
        description:
          "The persona and its playbook, in Markdown: inline, @playbook.md for a file, or @- for stdin.",
      })
      .optional(),
    host: z
      .text({
        description:
          "Agent host slug or id; empty string goes back to the project default.",
      })
      .optional(),
    "agent-account": z
      .text({
        description:
          "Agent account name or id; empty string goes back to the project default.",
      })
      .optional(),
    model: z
      .text({
        description:
          "A model id; empty string goes back to the account agent's default.",
      })
      .optional(),
    source: z
      .enum(ChatCommand.SOURCES)
      .describe(
        "Source code access: read (read-only ./src) or none. Defaults to read when the project has a git repository, else none.",
      )
      .optional(),
    tool: z
      .array(z.text())
      .describe(
        "A tool it uses, repeated for each: a run then sends those definitions alone. REPLACES the whole list; '[]' is every tool the member may be offered. lore chat agent list --output json names them.",
      )
      .optional(),
    avatar: z
      .text({ description: "An image to upload as its avatar, 2 MB at most." })
      .optional(),
  };

  public readonly agentList = $command({
    name: "list",
    description:
      "The agents a message can mention here: lore and the project's own",
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const page = await this.agents.listChatAgents({
        params: { projectId },
      });
      const rows = page.items.map((agent) => this.toAgent(agent));
      if (flags.output === "json") {
        this.render.json(print, {
          agents: rows,
          enabled: page.enabled,
          tools: page.tools,
        });
        return;
      }
      if (!page.enabled) {
        print("AI is off on this Lore: no agent answers until it is on.");
      }
      this.render.list(
        print,
        rows.map((agent) => ({
          handle: `@${agent.handle}`,
          title: agent.name,
          fields: [
            agent.builtin ? "built-in" : (agent.model ?? "default model"),
          ],
        })),
        undefined,
        "No agent here.",
      );
    },
  });

  public readonly agentGet = $command({
    name: "get",
    description: "One agent, its persona and playbook included",
    args: ChatCommand.HANDLE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId, agentId } = await this.resolveAgent(
        args,
        flags.project,
      );
      const agent = this.toAgent(
        await this.agents.getChatAgent({ params: { projectId, agentId } }),
      );
      if (flags.output === "json") {
        this.render.json(print, agent);
        return;
      }
      print(`@${agent.handle}  ${agent.name}`);
      print(`host: ${agent.host ?? "project default"}`);
      print(`agent-account: ${agent.agent_account ?? "project default"}`);
      print(`model: ${agent.model ?? "agent default"}`);
      print(`source: ${agent.source ?? "default"}`);
      print(
        `tools: ${agent.tools?.join(", ") ?? "every tool the member may be offered"}`,
      );
      print("");
      print(agent.pre_prompt ?? "");
    },
  });

  public readonly agentCreate = $command({
    name: "create",
    description:
      "Create an agent (needs chat:agent): its handle, name, playbook, model, tools and avatar",
    use: [$projectFlag()],
    flags: z.object({
      handle: z.text({
        description:
          "What a message mentions: 2 to 32 lowercase letters, digits or dashes.",
      }),
      ...ChatCommand.AGENT_FLAGS,
      name: z.text({ description: "The display name: Jarvis." }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print, root }) => {
      const { projectId } = await this.projects.named(flags.project);
      const avatar = flags.avatar
        ? await this.upload(projectId, root, flags.avatar)
        : undefined;
      const agent = await this.agents.createChatAgent({
        params: { projectId },
        body: {
          handle: flags.handle,
          name: flags.name,
          prePrompt: flags["pre-prompt"] ?? "",
          ...(flags.host ? { host: flags.host } : {}),
          ...(flags["agent-account"]
            ? { agentAccount: flags["agent-account"] }
            : {}),
          ...(flags.model ? { model: flags.model } : {}),
          ...(flags.source ? { source: flags.source } : {}),
          ...(flags.tool ? { tools: flags.tool } : {}),
          ...(avatar ? { avatar } : {}),
        },
      });
      this.render.written(
        print,
        flags.output,
        this.toAgent(agent),
        `Created @${agent.handle}`,
      );
    },
  });

  public readonly agentUpdate = $command({
    name: "update",
    description:
      "Edit an agent (needs chat:agent): only the flags given change",
    args: ChatCommand.HANDLE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      "new-handle": z.text({ description: "Its new handle." }).optional(),
      ...ChatCommand.AGENT_FLAGS,
      "no-avatar": z
        .boolean()
        .describe("Remove its avatar: initials on a colour instead.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print, root }) => {
      if (flags.avatar && flags["no-avatar"]) {
        throw new AlephaError("Pass --avatar or --no-avatar, not both.");
      }
      const { projectId, agentId } = await this.resolveAgent(
        args,
        flags.project,
      );
      const avatar = flags.avatar
        ? await this.upload(projectId, root, flags.avatar)
        : flags["no-avatar"]
          ? null
          : undefined;
      const agent = await this.agents.updateChatAgent({
        params: { projectId, agentId },
        body: {
          ...(flags["new-handle"] ? { handle: flags["new-handle"] } : {}),
          ...(flags.name ? { name: flags.name } : {}),
          ...(flags["pre-prompt"] !== undefined
            ? { prePrompt: flags["pre-prompt"] }
            : {}),
          ...(flags.host !== undefined
            ? { host: flags.host.trim() ? flags.host : null }
            : {}),
          ...(flags["agent-account"] !== undefined
            ? {
                agentAccount: flags["agent-account"].trim()
                  ? flags["agent-account"]
                  : null,
              }
            : {}),
          ...(flags.model !== undefined
            ? { model: flags.model.trim() ? flags.model : null }
            : {}),
          ...(flags.source !== undefined ? { source: flags.source } : {}),
          ...(flags.tool !== undefined ? { tools: flags.tool } : {}),
          ...(avatar !== undefined ? { avatar } : {}),
        },
      });
      this.render.written(
        print,
        flags.output,
        this.toAgent(agent),
        `Updated @${agent.handle}`,
      );
    },
  });

  public readonly agentDelete = $command({
    name: "delete",
    description:
      "Delete an agent (needs chat:agent): its past answers stay, its handle is freed",
    args: ChatCommand.HANDLE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId, agentId } = await this.resolveAgent(
        args,
        flags.project,
      );
      await this.agents.deleteChatAgent({ params: { projectId, agentId } });
      this.render.written(
        print,
        flags.output,
        { ok: true },
        `Deleted @${args.replace(/^@/, "")}`,
      );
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

  protected async upload(
    projectId: number,
    root: string,
    path: string,
  ): Promise<string> {
    const { fileId } = await this.uploader.pushChatAgentAvatar({
      projectId,
      filePath: this.fs.resolve(root, path),
    });
    return fileId;
  }

  /**
   * A project's own agent by its handle; the built-in lore is not one.
   */
  protected async resolveAgent(
    handle: string,
    project: string | undefined,
  ): Promise<{ projectId: number; agentId: string }> {
    const { projectId } = await this.projects.named(project);
    const wanted = handle.replace(/^@/, "").toLowerCase();
    const page = await this.agents.listChatAgents({ params: { projectId } });
    const agent = page.items.find((it) => !it.builtin && it.handle === wanted);
    if (!agent) {
      throw new AlephaError(
        `No agent @${wanted} in this project: lore chat agent list gives their handles.`,
      );
    }
    return { projectId, agentId: agent.id };
  }

  public readonly agent = $command({
    name: "agent",
    description: "A project's chat agents: list, read, create, edit, delete",
    children: [
      this.agentList,
      this.agentGet,
      this.agentCreate,
      this.agentUpdate,
      this.agentDelete,
    ],
    handler: async ({ help }) => {
      help();
    },
  });

  public readonly chat = $command({
    name: "chat",
    description: "A project's chat: rooms, messages and agents",
    children: [this.room, this.message, this.agent, this.attachment],
    handler: async ({ help }) => {
      help();
    },
  });
}
