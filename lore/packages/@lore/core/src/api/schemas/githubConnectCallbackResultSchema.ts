import { type Infer, z } from "alepha";

/**
 * What the install callback came to (#Q4970): the GitHub code accounts it
 * created or found, one per installation it proved (`account`), or a
 * request an organization owner has to approve. Since #Q5298 it connects no
 * repository: that goes through a code account.
 */
export const githubConnectCallbackResultSchema = z.object({
  outcome: z.enum(["requested", "account"]),
  projectId: z.integer(),
  projectSlug: z.string(),
  accounts: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        installationId: z.integer(),
      }),
    )
    .optional(),
});

export type GitHubConnectCallbackResult = Infer<
  typeof githubConnectCallbackResultSchema
>;
