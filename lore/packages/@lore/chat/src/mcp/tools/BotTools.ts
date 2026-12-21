import { ProjectTools } from "@lore/core/mcp";
import { BUILTIN_BOT_MODES } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { NotFoundError } from "alepha/server";

import { BotController } from "../../api/controllers/BotController.ts";
import {
  BOT_SOURCES,
  type BotResource,
} from "../../api/schemas/botResourceSchema.ts";
import { BotSprites } from "../../schemas/BotSprites.ts";

/**
 * A project's bots from an agent (#E170, #Q4200): list, read, create, edit
 * and delete them, and reset a built-in to its defaults (#E240). Each pairs with a `lore bot ...`
 * command.
 *
 * They call `BotController`'s actions, so its gates are theirs: reading is
 * `project:read`, writing `bot:manage`.
 */
export class BotTools {
  protected readonly controller = $inject(BotController);
  protected readonly projectTools = $inject(ProjectTools);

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

  protected readonly botSchema = z.object({
    handle: z.text(),
    name: z.text(),
    builtin: z.boolean(),
    mode: z.enum(BUILTIN_BOT_MODES).optional(),
    overridden: z.boolean().optional(),
    host_id: z.uuid().optional(),
    host: z.text().optional(),
    agent_account_id: z.uuid().optional(),
    agent_account: z.text().optional(),
    model: z.text().optional(),
    source: z.enum(BOT_SOURCES).optional(),
    sprite: z.text(),
    tools: z.array(z.text()).optional(),
    pre_prompt: z.text({ size: "rich" }).optional(),
  });

  /**
   * What `tools` is on a create and on an update, in one wording.
   */
  protected static readonly TOOLS =
    "The tools it uses, by name, from `tools` in bot_list: a run then sends those definitions alone instead of every tool, which is cheaper and leaves it more rounds. It is still offered only those the member who mentions it may use.";

  bot_list = $tool({
    description:
      "List the project's bots: the built-ins (`lore` when AI is on; `job` and the other job-mode bots, which run prompts as agent jobs and are never mentioned, when the project has their capability; `overridden` when the project changed one) and the project's own, each with its handle, name, model (none means the instance default) and the tools it declares (none means every tool the member who mentions it may be offered). `enabled` is false when AI is off: no bot answers then. `tools` is every tool name a bot may declare.",
    title: "List bots",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({ ...this.projectParams }),
      result: z.object({
        bots: z.array(this.botSchema),
        enabled: z.boolean(),
        tools: z.array(z.text()),
      }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      const page = await this.controller.listBots({ params: { projectId } });
      return {
        bots: page.items.map((bot) => this.toBot(bot)),
        enabled: page.enabled,
        tools: page.tools,
      };
    },
  });

  bot_get = $tool({
    description:
      "Read one of the project's bots by its handle, its pre-prompt (persona and playbook) included.",
    title: "Read a bot",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({
        handle: z.string().describe("The bot's handle: `jarvis`."),
        ...this.projectParams,
      }),
      result: this.botSchema,
    },
    handler: async ({ params }) => {
      const { projectId, botId } = await this.bot(params);
      return this.toBot(
        await this.controller.getBot({ params: { projectId, botId } }),
      );
    },
  });

  bot_create = $tool({
    description: `Create a bot in the project (needs bot:manage): a handle members mention (2 to 32 lowercase letters, digits or dashes, not \`lore\`, not a member's), a display name, its pre-prompt (Markdown: what it does and how it answers, added after Lore's own instructions; every chat reader can read it, so keep secrets out), optional host (Agent host slug or id; omit for the project default), optional agent_account (account name or id; omit for the project default), optional model id (omit for the agent's default), optional source (\`read\` for read-only repository access at ./src, or \`none\`; defaults to \`read\` when the project has a git repository, else \`none\`; never \`write\`), and optionally the tools it uses (\`tools\`; none means every tool the member may be offered). Optional sprite: the gallery sprite it is drawn with (${BotSprites.NAMES.join(", ")}); omit and one is picked from the handle.`,
    title: "Create a bot",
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
          .enum(BOT_SOURCES)
          .describe(
            "Source code access: `read` (read-only ./src) or `none`. Omit for the default (`read` with a repository, else `none`).",
          )
          .optional(),
        tools: z
          .array(z.string())
          .describe(`${BotTools.TOOLS} Omit for every tool.`)
          .optional(),
        sprite: z
          .string()
          .describe(
            "A gallery sprite's name; omit for one picked from the handle.",
          )
          .optional(),
        ...this.projectParams,
      }),
      result: this.botSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.toBot(
        await this.controller.createBot({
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
            ...(params.sprite ? { sprite: params.sprite } : {}),
          },
        }),
      );
    },
  });

  bot_update = $tool({
    description: `Edit a bot by its handle (needs bot:manage): only the fields given change. A built-in (\`lore\`, \`job\`, ...) keeps its handle, name and sprite: editing it stores the project's override of its host, agent account, model, playbook (\`pre_prompt\`) and tools, which bot_reset deletes. \`new_handle\` renames what members mention; \`host\`, \`agent_account\`, or \`model\` set to an empty string goes back to the default; \`source\` is \`read\` or \`none\`; \`tools\` REPLACES the tools it declares, and an empty list goes back to every tool the member may be offered. \`sprite\` picks another gallery sprite (${BotSprites.NAMES.join(", ")}).`,
    title: "Edit a bot",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: z.object({
        handle: z.string().describe("The bot's current handle: `jarvis`."),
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
          .enum(BOT_SOURCES)
          .describe("Source code access: `read` or `none`.")
          .optional(),
        tools: z
          .array(z.string())
          .describe(
            `${BotTools.TOOLS} REPLACES the whole list: pass every tool it should keep, or [] for every tool.`,
          )
          .optional(),
        sprite: z
          .string()
          .describe("Another gallery sprite's name.")
          .optional(),
        ...this.projectParams,
      }),
      result: this.botSchema,
    },
    handler: async ({ params }) => {
      const { projectId, botId } = await this.bot(params);
      return this.toBot(
        await this.controller.updateBot({
          params: { projectId, botId },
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
            ...(params.sprite !== undefined ? { sprite: params.sprite } : {}),
          },
        }),
      );
    },
  });

  bot_delete = $tool({
    description:
      "Delete a bot by its handle (needs bot:manage). Its past answers keep showing with its name and sprite, and its handle is free for another bot. A built-in is never deleted: bot_reset puts it back to its defaults.",
    title: "Delete a bot",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: z.object({
        handle: z.string().describe("The bot's handle: `jarvis`."),
        ...this.projectParams,
      }),
      result: z.object({ ok: z.boolean() }),
    },
    handler: async ({ params }) => {
      const { projectId, botId } = await this.bot(params);
      await this.controller.deleteBot({ params: { projectId, botId } });
      return { ok: true };
    },
  });

  bot_reset = $tool({
    description:
      "Reset a built-in bot (`lore`, `job`, ...) to its defaults by its handle (needs bot:manage): the project's override of its host, agent account, model, playbook and tools is deleted. A project bot is refused.",
    title: "Reset a built-in bot",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: z.object({
        handle: z.string().describe("The built-in's handle: `lore`."),
        ...this.projectParams,
      }),
      result: this.botSchema,
    },
    handler: async ({ params }) => {
      const { projectId, botId } = await this.bot(params);
      return this.toBot(
        await this.controller.resetBot({ params: { projectId, botId } }),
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
      sprite: bot.sprite,
      ...(bot.tools?.length ? { tools: bot.tools } : {}),
      ...(bot.prePrompt !== undefined ? { pre_prompt: bot.prePrompt } : {}),
    };
  }

  /**
   * A bot by its handle: a project's own, or a built-in the project lists
   * (#E240), addressed by its handle.
   */
  protected async bot(params: {
    handle: string;
    project?: number;
    project_name?: string;
  }): Promise<{ projectId: number; botId: string }> {
    const projectId = await this.projectTools.resolveProjectId(
      params.project,
      params.project_name,
    );
    const wanted = params.handle.replace(/^@/, "").toLowerCase();
    const page = await this.controller.listBots({ params: { projectId } });
    const bot = page.items.find((it) => it.handle === wanted);
    if (!bot) {
      throw new NotFoundError(
        `No bot @${wanted} in this project: bot_list gives their handles.`,
      );
    }
    return { projectId, botId: bot.id };
  }
}
