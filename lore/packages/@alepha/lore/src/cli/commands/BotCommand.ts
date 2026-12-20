import type { BotController, BotResource } from "@lore/chat/api";
import { $inject, AlephaError, z } from "alepha";
import { $command } from "alepha/command";
import { $client } from "alepha/server/links";
import { FileSystemProvider } from "alepha/system";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { AttachmentUploader } from "../services/AttachmentUploader.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";

/**
 * `lore bot` (#E170, #Q4200): a project's bots from a terminal or a script,
 * the pairs of the `bot_*` tools, `lore bot reset` for a built-in's
 * defaults (#E240) included. It also uploads a bot's avatar
 * (`--avatar`), which MCP cannot: MCP carries no file.
 */
export class BotCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly render = $inject(LoreOutput);

  /**
   * ⚠️ Declared after `client`: a field initializer reading a field declared
   * below it sees `undefined`.
   */
  protected readonly api = $client<BotController>(this.client.scope());
  protected readonly uploader = $inject(AttachmentUploader);
  protected readonly fs = $inject(FileSystemProvider);

  protected static readonly SOURCES = ["read", "none"] as const;

  protected static readonly HANDLE_ARG = z.text({
    title: "handle",
    description: "The bot's handle: jarvis.",
  });

  protected static readonly BOT_FLAGS = {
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
      .enum(BotCommand.SOURCES)
      .describe(
        "Source code access: read (read-only ./src) or none. Defaults to read when the project has a git repository, else none.",
      )
      .optional(),
    tool: z
      .array(z.text())
      .describe(
        "A tool it uses, repeated for each: a run then sends those definitions alone. REPLACES the whole list; '[]' is every tool the member may be offered. lore bot list --output json names them.",
      )
      .optional(),
    avatar: z
      .text({ description: "An image to upload as its avatar, 2 MB at most." })
      .optional(),
  };

  public readonly list = $command({
    name: "list",
    description:
      "The bots here: the built-ins (lore, job, ...) and the project's own",
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const page = await this.api.listBots({
        params: { projectId },
      });
      const rows = page.items.map((bot) => this.toBot(bot));
      if (flags.output === "json") {
        this.render.json(print, {
          bots: rows,
          enabled: page.enabled,
          tools: page.tools,
        });
        return;
      }
      if (!page.enabled) {
        print("AI is off on this Lore: no bot answers until it is on.");
      }
      this.render.list(
        print,
        rows.map((bot) => ({
          handle: `@${bot.handle}`,
          title: bot.name,
          fields: [
            bot.builtin
              ? `built-in${bot.mode === "job" ? " job bot" : ""}${bot.overridden ? ", changed" : ""}`
              : (bot.model ?? "default model"),
          ],
        })),
        undefined,
        "No bot here.",
      );
    },
  });

  public readonly get = $command({
    name: "get",
    description: "One bot, its persona and playbook included",
    args: BotCommand.HANDLE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId, botId } = await this.resolveBot(args, flags.project);
      const bot = this.toBot(
        await this.api.getBot({ params: { projectId, botId } }),
      );
      if (flags.output === "json") {
        this.render.json(print, bot);
        return;
      }
      print(`@${bot.handle}  ${bot.name}`);
      print(`host: ${bot.host ?? "project default"}`);
      print(`agent-account: ${bot.agent_account ?? "project default"}`);
      print(`model: ${bot.model ?? "bot default"}`);
      print(`source: ${bot.source ?? "default"}`);
      print(
        `tools: ${bot.tools?.join(", ") ?? "every tool the member may be offered"}`,
      );
      print("");
      print(bot.pre_prompt ?? "");
    },
  });

  public readonly create = $command({
    name: "create",
    description:
      "Create a bot (needs bot:manage): its handle, name, playbook, model, tools and avatar",
    use: [$projectFlag()],
    flags: z.object({
      handle: z.text({
        description:
          "What a message mentions: 2 to 32 lowercase letters, digits or dashes.",
      }),
      ...BotCommand.BOT_FLAGS,
      name: z.text({ description: "The display name: Jarvis." }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print, root }) => {
      const { projectId } = await this.projects.named(flags.project);
      const avatar = flags.avatar
        ? await this.upload(projectId, root, flags.avatar)
        : undefined;
      const bot = await this.api.createBot({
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
        this.toBot(bot),
        `Created @${bot.handle}`,
      );
    },
  });

  public readonly update = $command({
    name: "update",
    description: "Edit a bot (needs bot:manage): only the flags given change",
    args: BotCommand.HANDLE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      "new-handle": z.text({ description: "Its new handle." }).optional(),
      ...BotCommand.BOT_FLAGS,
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
      const { projectId, botId } = await this.resolveBot(args, flags.project);
      const avatar = flags.avatar
        ? await this.upload(projectId, root, flags.avatar)
        : flags["no-avatar"]
          ? null
          : undefined;
      const bot = await this.api.updateBot({
        params: { projectId, botId },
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
        this.toBot(bot),
        `Updated @${bot.handle}`,
      );
    },
  });

  public readonly delete = $command({
    name: "delete",
    description:
      "Delete a bot (needs bot:manage): its past answers stay, its handle is freed",
    args: BotCommand.HANDLE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId, botId } = await this.resolveBot(args, flags.project);
      await this.api.deleteBot({ params: { projectId, botId } });
      this.render.written(
        print,
        flags.output,
        { ok: true },
        `Deleted @${args.replace(/^@/, "")}`,
      );
    },
  });

  public readonly reset = $command({
    name: "reset",
    description:
      "Reset a built-in bot (lore, job, ...) to its defaults (needs bot:manage): its host, account, model, playbook and tools",
    args: BotCommand.HANDLE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId, botId } = await this.resolveBot(args, flags.project);
      const bot = await this.api.resetBot({ params: { projectId, botId } });
      this.render.written(
        print,
        flags.output,
        this.toBot(bot),
        `Reset @${bot.handle} to its defaults`,
      );
    },
  });

  protected toBot(bot: BotResource) {
    return {
      handle: bot.handle,
      name: bot.name,
      builtin: bot.builtin,
      ...(bot.mode ? { mode: bot.mode } : {}),
      ...(bot.builtin ? { overridden: !!bot.overridden } : {}),
      ...(bot.hostId ? { host_id: bot.hostId } : {}),
      ...(bot.hostSlug ? { host: bot.hostSlug } : {}),
      ...(bot.agentAccountId ? { agent_account_id: bot.agentAccountId } : {}),
      ...(bot.agentAccountName ? { agent_account: bot.agentAccountName } : {}),
      ...(bot.model ? { model: bot.model } : {}),
      ...(bot.source ? { source: bot.source } : {}),
      avatar: !!bot.avatarId,
      ...(bot.tools?.length ? { tools: bot.tools } : {}),
      ...(bot.prePrompt !== undefined ? { pre_prompt: bot.prePrompt } : {}),
    };
  }

  protected async upload(
    projectId: number,
    root: string,
    path: string,
  ): Promise<string> {
    const { fileId } = await this.uploader.pushBotAvatar({
      projectId,
      filePath: this.fs.resolve(root, path),
    });
    return fileId;
  }

  /**
   * A bot by its handle: a project's own, or a built-in the project lists
   * (#E240).
   */
  protected async resolveBot(
    handle: string,
    project: string | undefined,
  ): Promise<{ projectId: number; botId: string }> {
    const { projectId } = await this.projects.named(project);
    const wanted = handle.replace(/^@/, "").toLowerCase();
    const page = await this.api.listBots({ params: { projectId } });
    const bot = page.items.find((it) => it.handle === wanted);
    if (!bot) {
      throw new AlephaError(
        `No bot @${wanted} in this project: lore bot list gives their handles.`,
      );
    }
    return { projectId, botId: bot.id };
  }

  public readonly bot = $command({
    name: "bot",
    description:
      "A project's bots: list, read, create, edit, delete, reset a built-in",
    children: [
      this.list,
      this.get,
      this.create,
      this.update,
      this.delete,
      this.reset,
    ],
    handler: async ({ help }) => {
      help();
    },
  });
}
