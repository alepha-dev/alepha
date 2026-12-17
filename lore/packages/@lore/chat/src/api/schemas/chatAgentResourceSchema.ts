import { type Infer, z } from "alepha";

/**
 * Source modes a chat agent may take (#E202, #Q4891): read-only repository at
 * `./src`, or none. Chat agents never take `write`.
 */
export const CHAT_AGENT_SOURCES = ["read", "none"] as const;

export type ChatAgentSource = (typeof CHAT_AGENT_SOURCES)[number];

/**
 * A chat agent as the API answers it (#E170): the built-in `lore` (id and
 * handle `lore`, `builtin`) or one of the project's own.
 */
export const chatAgentResourceSchema = z.object({
  /**
   * The row's uuid, or the built-in's handle.
   */
  id: z.text(),
  handle: z.text(),
  name: z.text(),
  builtin: z.boolean(),
  avatarId: z.uuid().optional(),
  avatarUrl: z.text().optional(),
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
  source: z.enum(CHAT_AGENT_SOURCES).optional(),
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

export type ChatAgentResource = Infer<typeof chatAgentResourceSchema>;

/**
 * What creates an agent, and (every field optional) edits one.
 */
export const chatAgentBodySchema = z.object({
  handle: z.text({ maxLength: 32 }),
  name: z.text({ minLength: 1, maxLength: 60 }),
  /**
   * An image uploaded to the `chat-agent-avatars` bucket; `null` removes it.
   */
  avatar: z.uuid().nullable().optional(),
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
  source: z.enum(CHAT_AGENT_SOURCES).nullable().optional(),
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

export type ChatAgentBody = Infer<typeof chatAgentBodySchema>;
