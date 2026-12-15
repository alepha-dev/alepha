import { type Infer, z } from "alepha";

import { projectRepositories } from "../entities/projectRepositories.ts";

/**
 * A project's repository as settings, the CLI and MCP show it (#Q4362),
 * on GitHub or GitLab (#E208): the repository, who connected it and when, and why it stopped
 * being connected when it did. Never a token.
 */
export const projectGitHubConnectionSchema = projectRepositories.schema
  .pick({
    repositoryId: true,
    installationId: true,
    codeAccountId: true,
    codeProvider: true,
    baseUrl: true,
    fullPath: true,
    owner: true,
    name: true,
    defaultBranch: true,
    connectedAt: true,
    disconnectedAt: true,
    disconnectReason: true,
  })
  .extend({
    fullName: z.string(),
    url: z.string(),
    connected: z.boolean(),
    connectedBy: z
      .object({ id: z.uuid(), name: z.string().optional() })
      .optional(),
  });

export type ProjectGitHubConnection = Infer<
  typeof projectGitHubConnectionSchema
>;
