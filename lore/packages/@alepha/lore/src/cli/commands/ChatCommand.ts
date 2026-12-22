import type { ChatMessageController, ChatRoomController } from "@lore/chat/api";
import type { ProjectController } from "@lore/core/api";
import { $inject, AlephaError, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";
import { FileSystemProvider } from "alepha/system";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore chat` (#E161, #Q3933): a project's chat rooms from a terminal or a
 * script. The pairs of `chat_room_list`, `chat_message_list` and
 * `chat_message_send`, and of `chat_attachment_get` (`lore chat attachment get`,
 * #Q5160). A project's bots are `lore bot` (`BotCommand`).
 */
export class ChatCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly render = $inject(LoreOutput);
  protected readonly rooms = $client<ChatRoomController>(this.client.scope());
  protected readonly messages = $client<ChatMessageController>(
    this.client.scope(),
  );
  protected readonly projectApi = $client<ProjectController>(
    this.client.scope(),
  );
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
        // A bot's cards print as text after its words (#E249), buttons as
        // a numbered list a typed reply answers.
        body: [message.body, message.cardsText].filter(Boolean).join("\n\n"),
        createdAt: message.createdAt,
        edited: !!message.editedAt,
        deleted: !!message.deletedAt,
        ...(message.replyTo ? { replyTo: message.replyTo.id } : {}),
      }));
      if (flags.output === "json") {
        this.render.json(print, { messages: rows, hasMore: page.hasMore });
        return;
      }
      for (const row of rows.toReversed()) {
        print(
          `${row.createdAt}  ${row.author}${row.replyTo ? ` (reply to ${row.replyTo})` : ""}: ${row.deleted ? "(deleted)" : row.body}`,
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
      "reply-to": z
        .text({
          description:
            "The id of the message this one replies to, in the same room (--output json on the list gives it).",
        })
        .optional(),
      silent: z
        .boolean()
        .describe(
          "With --reply-to: do not ping the author of the message replied to. A bot replied to silently does not answer.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      if (flags.silent && !flags["reply-to"]) {
        throw new UsageError("--silent goes with --reply-to <message id>.");
      }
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
        body: {
          body: text,
          ...(flags["reply-to"]
            ? { replyTo: flags["reply-to"], ping: !flags.silent }
            : {}),
        },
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

  public readonly chat = $command({
    name: "chat",
    description: "A project's chat: rooms and messages",
    children: [this.room, this.message, this.attachment],
    handler: async ({ help }) => {
      help();
    },
  });
}
