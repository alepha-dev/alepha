import {
  AGENT_IDS,
  agentAccountMoveResultSchema as agentAccountMoveResultBaseSchema,
  agentAccountResourceSchema,
  projectParamsSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

// -----------------------------------------------------------------------------
// agent_account_* (#Q4638): by name only, never a secret either way.
// -----------------------------------------------------------------------------

const name = z
  .text({ maxLength: 64 })
  .describe("The agent account's name, as agent_account_list shows it.");

const borrower = z
  .text({ maxLength: 120 })
  .describe("The other project, by slug or id.");

export const agentAccountListParamsSchema = projectParamsSchema;

export const agentAccountListResultSchema = z.object({
  accounts: z.array(agentAccountResourceSchema),
  defaultAgent: z
    .string()
    .optional()
    .describe(
      "The host-signed-in agent the project defaults to, `<Agent> (host)` (#Q4914): set, no account is the default.",
    ),
});

/**
 * agent_account_set_default (#Q4914): an account by `name`, or a
 * host-signed-in agent by `agent`, exactly one.
 */
export const agentAccountSetDefaultParamsSchema = projectParamsSchema.extend({
  name: name.optional(),
  agent: z
    .enum(AGENT_IDS)
    .optional()
    .describe(
      "A host-signed-in agent, `<Agent> (host)`, as the default instead of an account: runs take it on their Agent host's own sign-in.",
    ),
});

/**
 * The account made the default, or `{ defaultAgent }` for a host agent.
 */
export const agentAccountSetDefaultResultSchema = agentAccountResourceSchema
  .partial()
  .extend({ defaultAgent: z.string().optional() });

export const agentAccountNameParamsSchema = projectParamsSchema.extend({
  name,
});

export const agentAccountRenameParamsSchema = projectParamsSchema.extend({
  name,
  new_name: z.text({ maxLength: 64 }).describe("Its new name."),
});

export const agentAccountLendParamsSchema = projectParamsSchema.extend({
  name,
  to: borrower,
});

export const agentAccountMoveParamsSchema = projectParamsSchema.extend({
  name,
  to: z
    .text({ maxLength: 120 })
    .describe("The project that becomes its home, by slug or id."),
});

export const agentAccountResultSchema = agentAccountResourceSchema;

export const agentAccountMoveResultSchema = agentAccountMoveResultBaseSchema;

export const agentAccountOkSchema = z.object({ ok: z.boolean() });
