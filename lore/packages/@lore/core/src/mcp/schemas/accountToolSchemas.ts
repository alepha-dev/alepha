import { z } from "alepha";

import { accountResourceSchema } from "../../api/schemas/accountResourceSchema.ts";
import { projectParamsSchema } from "./projectParamsSchema.ts";

/**
 * The `account_*` tools' params (#Q4961, epic #E206). None carries a
 * secret: an account is created or rotated with `lore account create` or
 * `rotate` in a terminal, or on Settings > Accounts.
 */
const name = z
  .text({ maxLength: 64 })
  .describe("The account, by its name in the project, or its id.");

const capability = z
  .text({ maxLength: 32 })
  .describe("A capability: agent, deploy or ingress.");

const otherProject = z
  .text({ maxLength: 100 })
  .describe("The other project, by slug or id.");

export const accountListParamsSchema = projectParamsSchema.extend({
  provider: z
    .text({ maxLength: 32 })
    .describe("Only this provider's accounts: cloudflare, claude, copilot.")
    .optional(),
  capability: capability
    .describe("Only the accounts that serve this capability here.")
    .optional(),
});

export const accountNameParamsSchema = projectParamsSchema.extend({ name });

export const accountUpdateParamsSchema = projectParamsSchema.extend({
  name,
  new_name: z.text({ maxLength: 64 }).describe("Its new name.").optional(),
  capabilities: z
    .array(capability)
    .describe(
      "The capabilities it serves, among those of its provider; replaces the list.",
    )
    .optional(),
});

export const accountDefaultParamsSchema = projectParamsSchema.extend({
  name,
  capability: capability.describe(
    "agent or ingress: deploy takes no default, a copy names its account.",
  ),
});

export const accountLendParamsSchema = projectParamsSchema.extend({
  name,
  to: otherProject,
  capabilities: z
    .array(capability)
    .describe("Lend only these of its capabilities; all of them when omitted.")
    .optional(),
});

/**
 * `account_move` and `account_unlend`: an account and the other project.
 */
export const accountOtherProjectParamsSchema = projectParamsSchema.extend({
  name,
  to: otherProject,
});

export const accountListResultSchema = z.object({
  accounts: z.array(accountResourceSchema),
});

export const accountOkSchema = z.object({ ok: z.boolean() });
