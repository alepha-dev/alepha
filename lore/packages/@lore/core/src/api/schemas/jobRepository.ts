/**
 * The repository a read or write agent job is prepared from (#E173, any git
 * remote since #Q4644): the project's repository URL, as Bay clones it.
 *
 * - **GitHub** answers `https://github.com/<owner>/<name>`, whatever form a
 *   member typed (a trailing slash, a `.git` suffix, `www.`, an ssh
 *   `git@github.com:owner/name.git`): the form Lore's GitHub integration
 *   names, and the one its job token and pull request refs work with.
 * - **Any other git remote** (GitLab, TFS, a server of one's own) is kept as
 *   typed: `https://host/path`, `ssh://[user@]host[:port]/path` or scp-like
 *   `user@host:path`. Bay clones it with its jobs user's own credentials.
 *
 * Undefined for anything else: a `file://` URL, an `ext::` transport, a
 * local path, a value that starts with a dash, a password in a URL.
 */
export interface JobRepositoryOptions {
  provider?: string | null;
  origin?: string;
}

export const jobRepositoryOf = (
  repositoryUrl: string | null | undefined,
  options?: JobRepositoryOptions,
): string | undefined => {
  const raw = repositoryUrl?.trim();
  if (!raw) return undefined;
  return (
    githubRepositoryOf(raw) ??
    gitRemoteOf(raw) ??
    loreSameOriginHttpRemoteOf(raw, options)
  );
};

const HTTP_REMOTE =
  /^http:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::[0-9]{1,5})?\/[A-Za-z0-9._~%+/-]{1,400}$/;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Allows an `http://` remote ONLY when the project is connected to Lore Git
 * and either the URL shares the exact origin of the Lore instance or (when no
 * request `origin` is in scope, e.g. capability/form checks) it targets
 * loopback (for local HTTP E2E); arbitrary `http://` remotes stay refused
 * (#Q5378).
 */
const loreSameOriginHttpRemoteOf = (
  raw: string,
  options?: JobRepositoryOptions,
): string | undefined => {
  if (options?.provider !== "lore") return undefined;
  const value = raw.trim().replace(/\/+$/, "");
  if (value.includes("..") || value.includes("::")) return undefined;
  if (!HTTP_REMOTE.test(value)) return undefined;
  try {
    const remoteUrl = new URL(value);
    if (remoteUrl.protocol !== "http:") return undefined;
    if (remoteUrl.username || remoteUrl.password) return undefined;
    if (options.origin) {
      const originUrl = new URL(options.origin);
      if (
        originUrl.protocol === "http:" &&
        remoteUrl.host.toLowerCase() === originUrl.host.toLowerCase()
      ) {
        return value;
      }
      return undefined;
    }
    if (LOOPBACK_HOSTS.has(remoteUrl.hostname.toLowerCase())) {
      return value;
    }
  } catch {
    return undefined;
  }
  return undefined;
};

/**
 * Whether a job's repository is GitHub's: where the integration's token, `gh`
 * and `pull/<n>/head` refs work. Anything else is cloned with the machine's own
 * git credentials.
 */
export const isGitHubRepository = (repository: string): boolean =>
  repository.startsWith("https://github.com/");

const GIT_REMOTE_PATTERNS = [
  /^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::[0-9]{1,5})?\/[A-Za-z0-9._~%+/-]{1,400}$/,
  /^ssh:\/\/(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::[0-9]{1,5})?\/[A-Za-z0-9._~%+/-]{1,400}$/,
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@[A-Za-z0-9][A-Za-z0-9.-]{0,252}:[A-Za-z0-9._~%+/][A-Za-z0-9._~%+/-]{0,400}$/,
];

/**
 * A git remote that is not GitHub's, as Bay takes it (its `validRepository`
 * holds the same patterns), or undefined.
 */
export const gitRemoteOf = (raw: string): string | undefined => {
  const value = raw.trim().replace(/\/+$/, "");
  if (value.includes("..") || value.includes("::")) return undefined;
  if (/^https:\/\/(?:www\.)?github\.com\//i.test(value)) return undefined;
  return GIT_REMOTE_PATTERNS.some((pattern) => pattern.test(value))
    ? value
    : undefined;
};

const githubRepositoryOf = (raw: string): string | undefined => {
  const ssh = /^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(raw);
  let owner: string | undefined;
  let name: string | undefined;
  if (ssh) {
    [, owner, name] = ssh;
  } else {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return undefined;
    }
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (host !== "github.com" || !["https:", "http:"].includes(url.protocol)) {
      return undefined;
    }
    const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    if (parts.length !== 2) return undefined;
    [owner, name] = parts;
    name = name?.replace(/\.git$/i, "");
  }
  if (
    !owner ||
    !name ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) ||
    !/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(name) ||
    name.includes("..")
  ) {
    return undefined;
  }
  return `https://github.com/${owner}/${name}`;
};
