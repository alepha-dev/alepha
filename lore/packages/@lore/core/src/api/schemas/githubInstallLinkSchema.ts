import { type Infer, z } from "alepha";

/**
 * The App's install page for one project, with Lore's signed state
 * (#Q4362), and GitHub's user authorization page carrying the same state
 * (#Q4651), for an account or organization that already has the App
 * installed. Either sends the member back to `/github/connect`, and the
 * state is used once, whichever is opened.
 */
export const githubInstallLinkSchema = z.object({
  url: z.string(),
  authorizeUrl: z.string().optional(),
});

export type GitHubInstallLink = Infer<typeof githubInstallLinkSchema>;
