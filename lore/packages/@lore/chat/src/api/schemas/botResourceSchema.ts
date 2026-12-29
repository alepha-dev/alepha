import { BUILTIN_BOT_MODES, CAPABILITY_KEYS } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * Source modes a bot may take (#E202, #Q4891): read-only repository at
 * `./src`, or none. Bots never take `write`.
 */
export const BOT_SOURCES = ["read", "none"] as const;

export type BotSource = (typeof BOT_SOURCES)[number];

/**
 * Source modes a session runs with: its bot's, or `write` when its member
 * picked Read-write for that one conversation (#E262).
 */
export type ChatSource = BotSource | "write";

/**
 * A bot as the API answers it (#E170): a built-in registered on core's
 * `BuiltinBotRegistry` (id and handle its handle, `builtin`, with its
 * `mode` and `needs`, #E240) or one of the project's own.
 */
export const botResourceSchema = z.object({
  /**
   * The row's uuid, or the built-in's handle.
   */
  id: z.text(),
  /**
   * Its name in lowercase (#Q5857): what a mention matches, in any case.
   */
  handle: z.text(),
  name: z.text(),
  builtin: z.boolean(),
  /**
   * A built-in's mode (#E240): `interactive` answers in conversations and
   * mentions, `job` runs prompts as agent jobs in Agents mode and is never
   * mentioned. Absent on a project bot, which is interactive.
   */
  mode: z.enum(BUILTIN_BOT_MODES).optional(),
  /**
   * The pixel sprite it is drawn with (#Q5811): a built-in's own
   * (`BotSprites.BUILTIN`), or a project bot's pick from the gallery.
   */
  sprite: z.text(),
  /**
   * The capability (and option) a built-in needs, as a built-in prompt's,
   * and whether it needs a connected repository.
   */
  needs: z
    .object({
      capability: z.enum(CAPABILITY_KEYS),
      option: z.text().optional(),
      repository: z.boolean().optional(),
    })
    .optional(),
  /**
   * Whether the project changed a built-in's settings (#E240): "Reset to
   * defaults" deletes them.
   */
  overridden: z.boolean().optional(),
  /**
   * The Agent host this agent runs on (#Q4891); absent means the project's
   * default Agent host.
   */
  hostId: z.uuid().optional(),
  hostSlug: z.text().optional(),
  /**
   * The agent account this agent uses (#Q4891); absent means the project's
   * default agent account.
   */
  agentAccountId: z.uuid().optional(),
  agentAccountName: z.text().optional(),
  /**
   * Host-signed-in agent CLI (`antigravity`, etc.) used without an agent
   * account (#Q5418). Mutually exclusive with `agentAccountId`.
   */
  agent: z.text({ maxLength: 32 }).optional(),
  /**
   * Its model id; none means the account agent's default.
   */
  model: z.text().optional(),
  /**
   * Source mode (`read` or `none`, #Q4891). Resolved by the default rule for
   * `@lore` and legacy rows without an explicit value.
   */
  source: z.enum(BOT_SOURCES).optional(),
  /**
   * The tools it declares; absent means every tool the member who mentions
   * it may be offered.
   */
  tools: z.array(z.text()).optional(),
  /**
   * The folio it remembers in (#Q4612), and its short id for the link.
   */
  memoryFolioId: z.uuid().optional(),
  memoryFolioShortId: z.integer().optional(),
  createdBy: z.uuid().optional(),
  createdAt: z.datetime().optional(),
  deletedAt: z.datetime().optional(),
  /**
   * The persona and playbook, on a single agent's read.
   */
  prePrompt: z.text({ size: "rich" }).optional(),
});

export type BotResource = Infer<typeof botResourceSchema>;

/**
 * What creates an agent, and (every field optional) edits one.
 */
export const botBodySchema = z.object({
  /**
   * What a message mentions it by, in any case (#Q5857): `Jarvis` is
   * `@Jarvis` and `@jarvis`. 2 to 32 letters, digits or dashes; its
   * lowercase is the bot's `handle`, unique in the project.
   */
  name: z.text({ minLength: 2, maxLength: 32 }),
  /**
   * Its sprite, a name of the gallery (`BotSprites.NAMES`); omitted on
   * create, one is picked from the name. Any other name is refused.
   */
  sprite: z.text({ maxLength: 32 }).optional(),
  /**
   * Agent host slug or uuid (#Q4891); empty or `null` uses the project's
   * default Agent host.
   */
  host: z.text({ maxLength: 64 }).nullable().optional(),
  /**
   * Agent account name or uuid (#Q4891); empty or `null` uses the project's
   * default agent account. Mutually exclusive with `agent`.
   */
  agentAccount: z.text({ maxLength: 64 }).nullable().optional(),
  /**
   * Host-signed-in agent CLI (`antigravity`, `claude`, `copilot`, #Q5418);
   * empty or `null` clears it. Mutually exclusive with `agentAccount`.
   */
  agent: z.text({ maxLength: 32 }).nullable().optional(),
  /**
   * A model id; empty or `null` uses the account agent's default.
   */
  model: z.text({ maxLength: 120 }).nullable().optional(),
  /**
   * Source mode (`read` or `none`, #Q4891). Omitted on create defaults to
   * `read` when the project has a git repository, else `none`.
   */
  source: z.enum(BOT_SOURCES).nullable().optional(),
  /**
   * The tools it uses, by name, so a run sends those definitions alone. An
   * empty list is every tool the member may be offered. A name the assistant
   * does not have is refused.
   */
  tools: z.array(z.text({ maxLength: 100 })).optional(),
  /**
   * Markdown: the persona and its playbook.
   */
  prePrompt: z.text({ size: "rich" }).optional(),
});

export type BotBody = Infer<typeof botBodySchema>;
