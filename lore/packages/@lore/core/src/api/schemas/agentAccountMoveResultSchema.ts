import { type Infer, z } from "alepha";

import { agentAccountResourceSchema } from "./agentAccountResourceSchema.ts";

/**
 * What moving an agent account answers (#Q4672): the account as its new home
 * reads it (its `lentTo` are the loans that stayed), the home it left, and
 * whether it was that project's default (`wasDefault`), whose jobs now fall
 * to its next account: a home never borrows its own account, so the move
 * leaves it no loan to use it through. Every other loan stays.
 */
export const agentAccountMoveResultSchema = z.object({
  account: agentAccountResourceSchema,
  from: z.object({
    id: z.integer(),
    title: z.string(),
    slug: z.string().optional(),
  }),
  wasDefault: z.boolean(),
});

export type AgentAccountMoveResult = Infer<typeof agentAccountMoveResultSchema>;
