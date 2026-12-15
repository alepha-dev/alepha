import { type Infer, z } from "alepha";

/**
 * Connect one repository (#Q4362): from the install callback's choice
 * (`pick`, proven by the member's user token), or by the installation of a
 * GitHub code account this project holds, its own or lent (`installationId`,
 * the CLI's way, which has no user code, #Q4970). A pick spanning several installations
 * (#Q4651) names the chosen repository's one in `installationId` too.
 */
export const githubConnectBodySchema = z.object({
  repositoryId: z.integer().min(1),
  pick: z.string().min(1).max(200).optional(),
  installationId: z.integer().min(1).optional(),
});

export type GitHubConnectBody = Infer<typeof githubConnectBodySchema>;
