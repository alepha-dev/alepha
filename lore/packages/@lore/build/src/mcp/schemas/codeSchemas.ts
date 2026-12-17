import { projectParamsSchema } from "@lore/core/schemas";
import { z } from "alepha";

import { gitRepositorySchema } from "../../api/schemas/gitRepositorySchema.ts";
import { gitRepositorySlugSchema } from "../../api/schemas/gitRepositorySlugSchema.ts";

/**
 * Params and results for the `code_repo_*` MCP tools (#Q3934, #Q5377),
 * matching `lore code repo list|create|delete` 1:1.
 */
export const codeRepoListParamsSchema = projectParamsSchema.strict();

export const codeRepoListResultSchema = z.object({
  repositories: z.array(gitRepositorySchema),
});

export const codeRepoCreateParamsSchema = projectParamsSchema
  .extend({
    slug: gitRepositorySlugSchema.describe(
      "The repository's name in its clone URL, [a-z0-9-]. Named like the project, it is cloned from /<project>.git.",
    ),
    default_branch: z
      .string()
      .min(1)
      .max(255)
      .describe("The branch HEAD names. Defaults to main.")
      .optional(),
  })
  .strict();

export const codeRepoDeleteParamsSchema = projectParamsSchema
  .extend({
    slug: gitRepositorySlugSchema.describe("The repository to delete."),
  })
  .strict();

export const codeRepoDeleteResultSchema = z.object({ ok: z.boolean() });
