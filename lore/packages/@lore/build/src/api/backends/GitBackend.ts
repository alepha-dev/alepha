import { AlephaError } from "alepha";

/**
 * Storage contract for Lore's hosted git repositories (#E162, simplified for
 * native bare repositories in #E219).
 *
 * A repository is addressed by its `ref` (`code_repositories.backendRef`, a
 * UUID). Nothing here knows a project or repository slug.
 */
export abstract class GitBackend {
  /**
   * Backend identifier.
   */
  public abstract readonly kind: "local";

  /**
   * Generate a unique backend reference for a new repository.
   */
  public abstract refFor(): string;

  /**
   * Create an empty bare repository whose HEAD names `defaultBranch`.
   */
  public abstract create(
    ref: string,
    options: { defaultBranch: string },
  ): Promise<void>;

  /**
   * Delete a repository. Deleting one that is already gone is not an error.
   */
  public abstract delete(ref: string): Promise<void>;

  /**
   * Every repository ref currently on disk.
   */
  public abstract list(): Promise<string[]>;

  /**
   * Metadata about one repository, or undefined when missing (both on disk
   * and in bundle storage).
   */
  public abstract info(ref: string): Promise<GitRepositoryInfo | undefined>;

  /**
   * The commits a ref update brought, newest first: from `to` back to, and
   * without, `from`, at most `limit` of them.
   */
  public abstract commits(
    ref: string,
    range: { from: string; to: string; limit: number },
  ): Promise<GitCommit[]>;

  /**
   * Every branch and tag tip, plus `HEAD` when it resolves. Empty for an
   * empty repository.
   */
  public abstract refs(ref: string): Promise<GitRefTip[]>;

  /**
   * The whole repository as a git bundle (v2).
   */
  public abstract bundle(
    ref: string,
    refs: GitRefTip[],
  ): Promise<ReadableStream<Uint8Array>>;

  /**
   * Resolve a revision (branch, tag, `HEAD`, or 40-char commit sha) to its
   * commit sha, or undefined.
   */
  public abstract resolve(
    ref: string,
    revision: string,
  ): Promise<string | undefined>;

  /**
   * One level of the tree at `path` in `commit` (the root when `path` is
   * empty), in git's order.
   */
  public abstract tree(
    ref: string,
    commit: string,
    path: string,
  ): Promise<GitTreeEntry[] | undefined>;

  /**
   * Every path two trees differ by, unordered and with no rename: a moved
   * file is a deletion and an addition. `undefined` is the empty tree. Read
   * whole at once, however many folders changed (#Q6730); a tree that is
   * missing is an error, never an empty one.
   */
  public abstract treeChanges(
    ref: string,
    from: string | undefined,
    to: string | undefined,
  ): Promise<GitTreeChange[]>;

  /**
   * One blob by its sha, checking size before reading into memory.
   */
  public abstract blob(
    ref: string,
    sha: string,
    options?: GitReadOptions,
  ): Promise<GitBlobResult>;

  /**
   * The blob at `path` in `commit`.
   */
  public abstract file(
    ref: string,
    commit: string,
    path: string,
    options?: GitReadOptions,
  ): Promise<GitBlobResult>;

  /**
   * One commit in full, or undefined.
   */
  public abstract commit(
    ref: string,
    sha: string,
  ): Promise<GitCommitDetail | undefined>;

  /**
   * The merge base of two commits, or undefined when unrelated.
   */
  public abstract mergeBase(
    ref: string,
    a: string,
    b: string,
    options?: { maxReads?: number },
  ): Promise<{ kind: "ok"; sha: string | undefined } | { kind: "cap" }>;

  /**
   * Whether `ancestor` is an ancestor of `tip`.
   */
  public abstract isAncestor(
    ref: string,
    ancestor: string,
    tip: string,
    options?: { maxReads?: number },
  ): Promise<{ kind: "ok"; value: boolean } | { kind: "cap" }>;

  /**
   * Count commits ahead (`head` not in `base`) and behind (`base` not in
   * `head`) between two commits (`git rev-list --left-right --count`).
   */
  public abstract revListCount(
    ref: string,
    base: string,
    head: string,
  ): Promise<{ aheadBy: number; behindBy: number }>;

  /**
   * Every file's path at a commit, in git's order, at most `limit`, and how
   * many there are: a submodule counts as one. Undefined when the commit is not there.
   */
  public abstract paths(
    ref: string,
    sha: string,
    limit: number,
  ): Promise<{ paths: string[]; total: number } | undefined>;

  /**
   * How many commits are reachable from one, itself included.
   */
  public abstract countCommits(ref: string, sha: string): Promise<number>;

  /**
   * Lines added and deleted per file between two commits (`from` undefined
   * is the empty tree), a rename read as a deletion and an addition.
   */
  public abstract lineStats(
    ref: string,
    from: string | undefined,
    to: string,
  ): Promise<GitLineStat[]>;

  /**
   * What each commit changed against its first parent, in files and lines.
   */
  public abstract commitStats(
    ref: string,
    shas: string[],
  ): Promise<Map<string, GitCommitStat>>;

  /**
   * The tags whose history holds a commit, short-named.
   */
  public abstract tagsContaining(ref: string, sha: string): Promise<string[]>;

  /**
   * A commit's files as a zip, every path under `prefix`.
   */
  public abstract archive(
    ref: string,
    sha: string,
    prefix: string,
  ): Promise<ReadableStream<Uint8Array>>;

  /**
   * Update a ref (`refs/heads/*` or `refs/pull/*`), optionally with a
   * compare-and-swap `oldSha` guard.
   */
  public abstract updateRef(
    ref: string,
    refName: string,
    newSha: string,
    oldSha?: string,
    options?: { locked?: boolean },
  ): Promise<void>;

  /**
   * Compute a three-way merge tree in the bare repository without a worktree
   * (`git merge-tree --write-tree`).
   */
  public abstract mergeTree(
    ref: string,
    baseSha: string,
    headSha: string,
  ): Promise<GitMergeTreeResult>;

  /**
   * Create a commit object in the bare repository from a tree sha and
   * parent commit(s) (`git commit-tree`).
   */
  public abstract commitTree(
    ref: string,
    input: GitCommitTreeInput,
  ): Promise<string>;

  /**
   * Delete one branch ref if it still points at `oldSha`.
   */
  public abstract deleteRef(
    ref: string,
    refName: string,
    oldSha: string,
    options?: { locked?: boolean },
  ): Promise<void>;

  /**
   * Run garbage collection on the repository under its write lock.
   */
  public abstract gc(ref: string): Promise<void>;

  /**
   * Answer one smart HTTP request: ref advertisement (`info/refs`) or RPC
   * (`git-upload-pack`, `git-receive-pack`).
   */
  public abstract serve(
    ref: string,
    rpc: GitRpcRequest,
  ): Promise<GitRpcResponse>;

  public static readonly DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
  public static readonly BINARY_PROBE_BYTES = 8000;

  /**
   * Refuse a ref update outside `refs/heads/` or `refs/pull/`, or with a
   * malformed sha.
   */
  public static assertUpdatable(
    refName: string,
    newSha: string,
    oldSha?: string,
  ): void {
    if (
      (!refName.startsWith("refs/heads/") &&
        !refName.startsWith("refs/pull/")) ||
      GitBackend.refCandidates(refName).length === 0 ||
      !GitBackend.isSha(newSha) ||
      (oldSha !== undefined && !GitBackend.isSha(oldSha))
    ) {
      throw new AlephaError(`Not a ref Lore updates: ${refName}`);
    }
  }

  /**
   * Refuse a ref deletion outside `refs/heads/` or with a malformed sha.
   */
  public static assertDeletable(refName: string, oldSha: string): void {
    if (
      !refName.startsWith("refs/heads/") ||
      GitBackend.refCandidates(refName).length === 0 ||
      !GitBackend.isSha(oldSha)
    ) {
      throw new AlephaError(`Not a branch Lore deletes: ${refName}`);
    }
  }

  public static isSha(value: string): boolean {
    return /^[0-9a-f]{40}$/.test(value);
  }

  /**
   * Full ref names a short revision may mean: itself when qualified, else a
   * branch, then a tag. Empty for names git refuses.
   */
  public static refCandidates(revision: string): string[] {
    if (
      !revision ||
      revision.startsWith("-") ||
      revision.startsWith("/") ||
      revision.endsWith("/") ||
      revision.endsWith(".lock") ||
      revision.includes("..") ||
      revision.includes("@{") ||
      revision.includes("//") ||
      GitBackend.hasRefRefusedChar(revision)
    ) {
      return [];
    }
    if (revision === "HEAD") return ["HEAD"];
    if (revision.startsWith("refs/")) return [revision];
    return [`refs/heads/${revision}`, `refs/tags/${revision}`];
  }

  protected static hasRefRefusedChar(name: string): boolean {
    for (let i = 0; i < name.length; i++) {
      const code = name.charCodeAt(i);
      if (code <= 0x20 || code === 0x7f || "~^:?*[\\".includes(name[i]!)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Clean repository path: no leading/trailing slashes, no `.` or `..`
   * segments, no NUL bytes.
   */
  public static cleanPath(path: string): string | undefined {
    const clean = path.replace(/^\/+|\/+$/g, "");
    if (!clean) return "";
    const segments = clean.split("/");
    if (
      segments.some(
        (segment) => segment === "" || segment === "." || segment === "..",
      ) ||
      clean.includes("\0")
    ) {
      return undefined;
    }
    return clean;
  }

  /**
   * Binary as git tells it: a NUL byte in the first 8,000 bytes.
   */
  public static isBinary(bytes: Uint8Array): boolean {
    const end = Math.min(bytes.length, GitBackend.BINARY_PROBE_BYTES);
    for (let i = 0; i < end; i++) {
      if (bytes[i] === 0) return true;
    }
    return false;
  }

  /**
   * Answer a blob read once its size is known.
   */
  public static async sized(
    size: number,
    maxBytes: number | undefined,
    read: () => Promise<Uint8Array>,
  ): Promise<GitBlobResult> {
    if (size > (maxBytes ?? GitBackend.DEFAULT_MAX_BYTES)) {
      return { kind: "too_large", size };
    }
    const bytes = await read();
    return {
      kind: "ok",
      bytes,
      size: bytes.length,
      binary: GitBackend.isBinary(bytes),
    };
  }

  /**
   * Split a raw commit message into subject and body, matching git's `%s`
   * and `%b`.
   */
  public static splitMessage(raw: string): {
    message: string;
    subject: string;
    body: string;
  } {
    const message = raw.replace(/\r\n/g, "\n").replace(/\n+$/, "");
    const at = message.search(/\n[ \t]*\n/);
    const head = at === -1 ? message : message.slice(0, at);
    const body = at === -1 ? "" : message.slice(at).replace(/^\s*\n/, "");
    return {
      message,
      subject: head
        .split("\n")
        .map((line) => line.trim())
        .join(" ")
        .trim(),
      body: body.replace(/\s+$/, ""),
    };
  }
}

export type GitService = "git-upload-pack" | "git-receive-pack";

export interface GitRpcRequest {
  service: GitService;
  advertise: boolean;
  body?: ReadableStream<Uint8Array>;
  gitProtocol?: string;
  userAgent?: string;
  defaultBranch?: string;
  signal?: AbortSignal;
}

export interface GitRefTip {
  sha: string;
  name: string;
  targetSha?: string;
}

export interface GitLineStat {
  path: string;
  additions: number;
  deletions: number;
  /**
   * Not text: git counts no lines, and both numbers are 0.
   */
  binary: boolean;
}

export interface GitCommitStat {
  files: number;
  additions: number;
  deletions: number;
}

export interface GitTreeEntry {
  name: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
}

export interface GitTreeChange {
  path: string;
  /**
   * Where a `renamed` blob came from.
   */
  oldPath?: string;
  kind: "added" | "modified" | "deleted" | "renamed";
  oldBlobSha?: string;
  newBlobSha?: string;
  oldMode?: string;
  newMode?: string;
  /**
   * A submodule's gitlink, whose "blob" is a commit of another repository.
   */
  submodule?: boolean;
}

export interface GitReadOptions {
  maxBytes?: number;
}

export type GitBlobResult =
  | { kind: "ok"; bytes: Uint8Array; size: number; binary: boolean }
  | { kind: "too_large"; size: number }
  | { kind: "not_found" };

export interface GitPerson {
  name: string;
  email: string;
  at: number;
}

export interface GitCommitDetail {
  sha: string;
  parents: string[];
  treeSha: string;
  author: GitPerson;
  committer: GitPerson;
  subject: string;
  body: string;
  message: string;
}

export interface GitCommit {
  sha: string;
  message: string;
}

export interface GitRpcResponse {
  status: number;
  contentType?: string;
  body: ReadableStream<Uint8Array> | string;
}

export interface GitRepositoryInfo {
  ref: string;
  defaultBranch: string;
  sizeBytes?: number;
}

export type GitMergeTreeResult =
  | { kind: "ok"; treeSha: string }
  | { kind: "conflict"; conflicts: string[] };

export interface GitCommitTreeInput {
  treeSha: string;
  parents: string[];
  message: string;
  author: GitPerson;
  committer: GitPerson;
}
