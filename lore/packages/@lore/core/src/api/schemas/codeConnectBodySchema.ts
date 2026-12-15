import { type Infer, z } from "alepha";

/**
 * Connect a project to a repository through one of its code accounts
 * (#Q4971): the account by id or name, and the repository by its numeric
 * id or its full path (`group/subgroup/project` on GitLab).
 */
export const codeConnectBodySchema = z.object({
  account: z.string().trim().min(1).max(64),
  repositoryId: z.integer().min(1).optional(),
  fullPath: z.string().trim().min(1).max(1000).optional(),
});

export type CodeConnectBody = Infer<typeof codeConnectBodySchema>;
