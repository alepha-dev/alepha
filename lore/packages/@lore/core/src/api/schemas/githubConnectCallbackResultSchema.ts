import { type Infer, z } from "alepha";

import { projectGitHubConnectionSchema } from "./projectGitHubConnectionSchema.ts";

/**
 * What the install callback came to (#Q4362): connected at once (the
 * installation holds one repository the member reaches), a choice among
 * several (with a one-time `pick` that remembers which ones were proven), or
 * a request an organization owner has to approve. Under an `account-install`
 * state (#Q4970), the GitHub code accounts it created or found (`account`).
 */
export const githubConnectCallbackResultSchema = z.object({
  outcome: z.enum(["connected", "choose", "requested", "account"]),
  projectId: z.integer(),
  projectSlug: z.string(),
  connection: projectGitHubConnectionSchema.optional(),
  pick: z.string().optional(),
  repositories: z
    .array(
      z.object({
        id: z.integer(),
        fullName: z.string(),
        private: z.boolean(),
        /**
         * The installation holding it, when the choice spans several
         * (#Q4651): sent back with the pick.
         */
        installationId: z.integer().optional(),
      }),
    )
    .optional(),
  /**
   * The GitHub code accounts an `account-install` return holds, one per
   * installation it proved (#Q4970).
   */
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
