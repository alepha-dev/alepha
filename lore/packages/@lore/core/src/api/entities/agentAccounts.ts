import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { projects } from "./projects.ts";

/**
 * The agent CLIs an account signs in (#E187): Claude Code, and GitHub
 * Copilot CLI since #E188.
 */
export const AGENT_ACCOUNT_AGENTS = ["claude", "copilot"] as const;

export type AgentAccountAgent = (typeof AGENT_ACCOUNT_AGENTS)[number];

/**
 * What an account holds: a subscription token from `claude setup-token` or
 * an Anthropic API key (Claude Code), or a fine-grained GitHub token with the
 * Copilot permission (Copilot CLI, #Q4648).
 */
export const AGENT_ACCOUNT_KINDS = [
  "subscription",
  "api_key",
  "github_token",
] as const;

export type AgentAccountKind = (typeof AGENT_ACCOUNT_KINDS)[number];

/**
 * An agent account (#Q4635, epic #E187): what an agent CLI needs to sign in
 * on an Agent host, held by Lore instead of the host. One environment
 * variable, given to the agent's process by Bay and to nothing else.
 *
 * Modelled on hosts: a project owns N (`projectId`, its home), and may lend
 * them to other projects (`agent_account_projects`). Lending an account
 * hands its token to the borrower's jobs, on hosts the borrower trusts.
 *
 * ⚠️ `secret` is sealed with `CredentialSealService` under
 * `AGENT_ACCOUNT_PURPOSE`, and is never returned: no schema, response, event
 * or log carries it, to its creator neither. A resource carries `hint` at
 * most, the last four characters. It is opened only into the spec a host
 * pulls for a job (#Q4636).
 *
 * A revoked account is kept as a record (`revokedAt`), and never usable
 * again. Separate from the Anthropic key Lore's own AI uses.
 */
export const agentAccounts = $entity({
  name: "agent_accounts",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    createdBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    name: z.string().min(1).max(64),
    agent: z.enum(AGENT_ACCOUNT_AGENTS).meta({ mode: "text" }),
    kind: z.enum(AGENT_ACCOUNT_KINDS).meta({ mode: "text" }),
    secret: z.string().max(16_384),
    secretKeyVersion: z.integer(),
    hint: z.string().max(8),
    lastUsedAt: z.string().optional(),
    revokedAt: z.string().optional(),
  }),
  indexes: [{ columns: ["projectId", "name"], unique: true }],
});

export type AgentAccount = Infer<typeof agentAccounts.schema>;
