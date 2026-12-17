import { z } from "alepha";

/**
 * The forges a project's repository may live on (#E208): a `code` account's
 * provider, and the `codeProvider` of a connected repository and of a pull
 * request row. A GitLab merge request is a pull request here.
 *
 * ⚠️ Relative imports only: the api and the web both import this file.
 */
export const CODE_PROVIDERS = ["github", "gitlab", "lore"] as const;

export type CodeProvider = (typeof CODE_PROVIDERS)[number];

export const codeProviderSchema = z.enum(CODE_PROVIDERS);

/**
 * The capability a forge account serves (#E208): a repository a project
 * connects through it.
 */
export const CODE_CAPABILITY = "code";

/**
 * The `baseUrl` of a repository on github.com, the only GitHub Lore knows:
 * every row written before #E208 is one.
 */
export const GITHUB_BASE_URL = "https://github.com";

/**
 * The `baseUrl` of a repository on gitlab.com, the default GitLab.
 */
export const GITLAB_BASE_URL = "https://gitlab.com";
