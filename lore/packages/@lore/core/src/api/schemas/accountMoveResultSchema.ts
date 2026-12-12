import { type Infer, z } from "alepha";

import { accountResourceSchema } from "./accountResourceSchema.ts";

/**
 * What moving an account to another home answers (#E206): the account as
 * its new home reads it, the project it left, and the capabilities it was
 * that project's default for, which it no longer is.
 */
export const accountMoveResultSchema = z.object({
  account: accountResourceSchema,
  from: z.object({
    id: z.integer(),
    title: z.string(),
    slug: z.string().optional(),
  }),
  wasDefaultFor: z.array(z.string()),
});

export type AccountMoveResult = Infer<typeof accountMoveResultSchema>;
