import { type Infer, z } from "alepha";

import {
  AGENT_ACCOUNT_AGENTS,
  AGENT_ACCOUNT_KINDS,
} from "../entities/agentAccounts.ts";

/**
 * An agent account as a member of a project that holds it reads it (#Q4635):
 * its own, or one lent to it. Built field by field in `AgentAccountService`,
 * so a column added to `agent_accounts` has to be a decision to show it.
 *
 * ⚠️ The secret is never here. `hint` is its last four characters, enough to
 * tell two tokens apart.
 */
export const agentAccountResourceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  agent: z.enum(AGENT_ACCOUNT_AGENTS),
  kind: z.enum(AGENT_ACCOUNT_KINDS),
  hint: z.string(),
  createdAt: z.string(),
  createdBy: z.object({ id: z.uuid(), name: z.string().optional() }).optional(),
  lastUsedAt: z.string().optional(),
  revokedAt: z.string().optional(),
  /**
   * The project that holds it, and whether that is the project read from.
   */
  home: z.object({
    id: z.integer(),
    title: z.string(),
    slug: z.string().optional(),
  }),
  isHome: z.boolean(),
  /**
   * The project's default account (#Q4636): what a run that names none
   * takes.
   */
  isDefault: z.boolean(),
  /**
   * The projects it is lent to: on a home project's own accounts only.
   */
  lentTo: z
    .array(
      z.object({
        id: z.integer(),
        title: z.string(),
        slug: z.string().optional(),
      }),
    )
    .optional(),
});

export type AgentAccountResource = Infer<typeof agentAccountResourceSchema>;

/**
 * A new account: its name, its agent and kind, and the secret, written once
 * and never read back.
 */
export const createAgentAccountBodySchema = z.object({
  name: z.string().trim().min(1).max(64),
  agent: z.enum(AGENT_ACCOUNT_AGENTS).optional(),
  kind: z.enum(AGENT_ACCOUNT_KINDS),
  secret: z.string().trim().min(16).max(4096),
});

export type CreateAgentAccountBody = Infer<typeof createAgentAccountBodySchema>;
