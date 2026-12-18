/**
 * Where a project's commits and pull requests live on its forge (#Q4217),
 * built from the one repository URL a project names
 * (`projects.repositoryUrl`).
 *
 * One entry per forge, found from the URL's host, or named by the project's
 * connected repository (`projects.repositoryProvider`, #E208): a
 * self-hosted GitLab's host says nothing, so the provider is passed in, never
 * guessed. Forges differ only by the paths a commit and a pull request take
 * under the repository's root, so adding one (Azure DevOps' `/commit/` and
 * `/pullrequest/`) is a row here, never a branch in a component. GitHub and
 * GitLab are the ones implemented; on any other host commits and pull
 * requests link nothing, since a link that 404s is worse than none (quest
 * #1571). The repository's own page (`repositoryWebUrl`) is the URL itself,
 * so it is linked on any forge.
 *
 * ⚠️ Relative imports only, none at all today: the api and the web both
 * import this file.
 */
export interface RepositoryForge {
  /**
   * The forge's name, for a reader of the code: never shown.
   */
  name: string;
  /**
   * Whether a repository URL is on this forge.
   */
  matches: (url: URL) => boolean;
  /**
   * The repository's web root URL, when it differs from the clone URL with
   * trailing `/` and `.git` stripped (e.g., Lore Git's `/<project>/code/<repo>`).
   */
  webRoot?: (url: URL) => string;
  commitPath: (sha: string) => string;
  pullRequestPath: (number: number) => string;
}

const defaultWebRoot = (url: URL): string =>
  `${url.origin}${url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "")}`;

export const REPOSITORY_FORGES: RepositoryForge[] = [
  {
    name: "github",
    matches: (url) => url.hostname.toLowerCase() === "github.com",
    commitPath: (sha) => `/commit/${sha}`,
    pullRequestPath: (number) => `/pull/${number}`,
  },
  {
    name: "gitlab",
    matches: (url) => url.hostname.toLowerCase() === "gitlab.com",
    commitPath: (sha) => `/-/commit/${sha}`,
    pullRequestPath: (number) => `/-/merge_requests/${number}`,
  },
  {
    name: "lore",
    matches: () => false,
    webRoot: (url) => {
      const clean = url.pathname
        .replace(/^\/+|\/+$/g, "")
        .replace(/\.git$/i, "");
      const parts = clean.split("/").filter(Boolean);
      if (parts.length === 1) {
        return `${url.origin}/${parts[0]}/code/${parts[0]}`;
      }
      if (parts.length === 2) {
        return `${url.origin}/${parts[0]}/code/${parts[1]}`;
      }
      if (parts.length === 3 && parts[1] === "code") {
        return `${url.origin}/${parts[0]}/code/${parts[2]}`;
      }
      return defaultWebRoot(url);
    },
    commitPath: (sha) => `/commit/${sha}`,
    pullRequestPath: (number) => `/pulls/${number}`,
  },
];

/**
 * The number a recorded pull request URL ends in: GitHub's `/pull/<n>`, a
 * GitLab merge request's `/-/merge_requests/<iid>`, or Lore Git's
 * `/code/<repo>/pulls/<n>`, on any host, or undefined.
 */
export const pullRequestNumberInUrl = (url: string): number | undefined => {
  const match =
    /(?:\/pull|\/-\/merge_requests|\/code\/[^/]+\/pulls)\/(\d+)(?:[/?#]|$)/.exec(
      url.trim(),
    );
  return match ? Number(match[1]) : undefined;
};

/**
 * The repository a recorded pull request URL is of: the URL up to its
 * `/pull/<n>`, `/-/merge_requests/<iid>`, or `/pulls/<n>`.
 */
export const pullRequestRepositoryUrl = (url: string): string =>
  url.replace(/(?:\/pull|\/-\/merge_requests|\/pulls)\/\d+.*$/, "");

/**
 * The links of a repository on its forge, or `undefined` when the URL is
 * absent, not a URL, or on a forge Lore does not know.
 */
export interface RepositoryLinks {
  forge: string;
  commit: (sha: string) => string;
  pullRequest: (number: number) => string;
}

/**
 * The page a reader opens for the repository itself (#Q4794): its root on
 * the web, for any forge, or `undefined` when the URL leads to no page.
 *
 * - An `http(s)` URL, on any host, is its own page: a trailing slash and a
 *   `.git` suffix are dropped, since the clone URL GitLab and GitHub both
 *   print ends in `.git`.
 * - GitHub's ssh forms, `git@github.com:owner/name.git` and
 *   `ssh://git@github.com/owner/name.git`, are its https page.
 * - Any other ssh remote has no page Lore can name (a server of one's own
 *   may serve its web on another host or port), so nothing: a link that
 *   404s is worse than none.
 */
export const repositoryWebUrl = (
  repositoryUrl: string | null | undefined,
  provider?: string | null,
): string | undefined => {
  const raw = repositoryUrl?.trim();
  if (!raw) return undefined;
  const ssh =
    /^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(
      raw,
    );
  if (ssh) return `https://github.com/${ssh[1]}/${ssh[2]}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  // The clone URL Bitbucket and Azure DevOps print carries a user name
  // (`https://user@host/...`): the page is the same without it, and a
  // password in the URL never reaches a link a page draws.
  const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
  if (!path) return undefined;
  const forge = provider
    ? REPOSITORY_FORGES.find((entry) => entry.name === provider)
    : REPOSITORY_FORGES.find((entry) => entry.matches(url));
  return forge?.webRoot ? forge.webRoot(url) : `${url.origin}${path}`;
};

export const repositoryLinks = (
  repositoryUrl: string | null | undefined,
  provider?: string | null,
): RepositoryLinks | undefined => {
  if (!repositoryUrl) return undefined;
  let url: URL;
  try {
    url = new URL(repositoryUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const forge = provider
    ? REPOSITORY_FORGES.find((entry) => entry.name === provider)
    : REPOSITORY_FORGES.find((entry) => entry.matches(url));
  if (!forge) return undefined;
  const root = forge.webRoot ? forge.webRoot(url) : defaultWebRoot(url);
  return {
    forge: forge.name,
    commit: (sha) => `${root}${forge.commitPath(sha)}`,
    pullRequest: (number) => `${root}${forge.pullRequestPath(number)}`,
  };
};
