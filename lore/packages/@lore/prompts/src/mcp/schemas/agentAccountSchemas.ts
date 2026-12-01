import {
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
});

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
