import { type Infer, z } from "alepha";

import { codeProviderSchema } from "./codeProviderSchema.ts";

/**
 * Connect a project to a repository through one of its code accounts
 * (#Q4971) or through an account-less forge (`provider: "lore"`, #Q5378):
 * the account by id or name (optional when `provider` needs no account), and
 * the repository by its numeric id or its full path.
 */
export const codeConnectBodySchema = z.object({
  account: z.string().trim().min(1).max(64).optional(),
  provider: codeProviderSchema.optional(),
  repositoryId: z.integer().min(1).optional(),
  fullPath: z.string().trim().min(1).max(1000).optional(),
});

export type CodeConnectBody = Infer<typeof codeConnectBodySchema>;
