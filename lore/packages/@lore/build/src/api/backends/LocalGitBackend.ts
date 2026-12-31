import { $inject, Alepha, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import { ConflictError } from "alepha/server";

import { GitBundleStorage } from "../services/GitBundleStorage.ts";
import { GitRepoLock } from "../services/GitRepoLock.ts";
import {
  GitBackend,
  type GitBlobResult,
  type GitCommit,
  type GitCommitDetail,
  type GitCommitStat,
  type GitCommitTreeInput,
  type GitLineStat,
  type GitMergeTreeResult,
  type GitPerson,
  type GitReadOptions,
  type GitRefTip,
  type GitRepositoryInfo,
  type GitRpcRequest,
  type GitRpcResponse,
  type GitTreeChange,
  type GitTreeEntry,
} from "./GitBackend.ts";

/**
 * Native bare git repositories on disk (#E162, simplified in #E219).
 *
 * Stored flat under `${DATA_DIR}/git/<backendRef>.git` where `backendRef` is
 * a UUID. Writes (`git-receive-pack`, `gc`, `delete`, `deleteRef`, and
 * cold-volume auto-hydration) are serialized through {@link GitRepoLock}.
 *
 * On first access to a repository missing from disk, acquires the lock,
 * re-checks existence, clones `--bare` from the latest bundle in
 * {@link GitBundleStorage} into `<backendRef>.git.hydrating-<uuid>`, and
 * atomically renames it into `<backendRef>.git`.
 */
export class LocalGitBackend extends GitBackend {
  public readonly kind = "local" as const;

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly locks = $inject(GitRepoLock);
  protected readonly bundles = $inject(GitBundleStorage);

  protected static readonly UUID_REF =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /**
   * Root directory for bare repositories: `${DATA_DIR}/git`, or under
   * `node_modules/.alepha` in development.
   */
  public root(): string {
    const dataDir = String(this.alepha.env.DATA_DIR || "node_modules/.alepha");
    return `${dataDir.replace(/\/+$/, "")}/git`;
  }

  /**
   * Directory path for one repository ref: `${DATA_DIR}/git/<backendRef>.git`.
   */
  public pathOf(ref: string): string {
    if (!LocalGitBackend.UUID_REF.test(ref)) {
      throw new AlephaError(`Not a valid local repository ref: ${ref}`);
    }
    return `${this.root()}/${ref}.git`;
  }

  /**
   * The `update` hook every receive-pack runs through `core.hooksPath`:
   * refuses client pushes to server-managed `refs/pull/*` / `refs/pulls/*`,
   * and refuses a non-fast-forward push to the branch `HEAD` names (the
   * default branch) while allowing force-pushes on feature branches.
   */
  public static readonly UPDATE_HOOK = `#!/bin/sh
ref="$1"
old="$2"
new="$3"
zero=0000000000000000000000000000000000000000
case "$ref" in
  refs/pull/*|refs/pulls/*)
    echo "pull request refs ($ref) are managed by Lore and cannot be pushed" >&2
    exit 1
    ;;
esac
[ "$old" = "$zero" ] && exit 0
[ "$new" = "$zero" ] && exit 0
head=$(git symbolic-ref -q HEAD) || exit 0
[ "$ref" = "$head" ] || exit 0
git merge-base --is-ancestor "$old" "$new" && exit 0
echo "the default branch \${head#refs/heads/} refuses a non-fast-forward push: pull, then push again" >&2
exit 1
`;

  protected hooksDir?: { root: string; promise: Promise<string> };

  protected async hooks(): Promise<string> {
    const root = this.root();
    if (!this.hooksDir || this.hooksDir.root !== root) {
      this.hooksDir = {
        root,
        promise: (async () => {
          const { chmod, mkdir, writeFile } = await import("node:fs/promises");
          const dir = `${root}/.hooks`;
          await mkdir(dir, { recursive: true });
          await writeFile(`${dir}/update`, LocalGitBackend.UPDATE_HOOK);
          await chmod(`${dir}/update`, 0o755);
          return dir;
        })(),
      };
    }
    return this.hooksDir.promise;
  }

  public refFor(): string {
    return crypto.randomUUID();
  }

  /**
   * Ensure the bare repository exists on disk, atomically hydrating it from
   * the latest object-storage bundle if missing.
   */
  public async ensureOnDisk(ref: string): Promise<boolean> {
    const path = this.pathOf(ref);
    const { stat } = await import("node:fs/promises");
    const present = await stat(`${path}/HEAD`).then(
      () => true,
      () => false,
    );
    if (present) return true;

    return this.locks.withLock(ref, async () => {
      const presentAfterLock = await stat(`${path}/HEAD`).then(
        () => true,
        () => false,
      );
      if (presentAfterLock) return true;

      const latest = await this.bundles.latest(ref);
      if (!latest) return false;

      const { mkdir, rename, rm, writeFile } = await import("node:fs/promises");
      const root = this.root();
      await mkdir(root, { recursive: true });

      const token = crypto.randomUUID();
      const bundleFile = `${root}/${ref}.bundle-${token}`;
      const stagingDir = `${root}/${ref}.git.hydrating-${token}`;
      try {
        const downloaded = await this.bundles.download(ref, latest);
        const bytes = new Uint8Array(await downloaded.arrayBuffer());
        await writeFile(bundleFile, bytes);
        await this.git(["clone", "--bare", "--quiet", bundleFile, stagingDir]);
        await this.run(["--git-dir", stagingDir, "remote", "remove", "origin"]);
        await rename(stagingDir, path);
        this.log.info("Hydrated bare repository from bundle", {
          ref,
          bundle: latest,
        });
        return true;
      } catch (error) {
        await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        throw error;
      } finally {
        await rm(bundleFile, { force: true }).catch(() => {});
      }
    });
  }

  public async create(
    ref: string,
    options: { defaultBranch: string },
  ): Promise<void> {
    await this.locks.withLock(ref, async () => {
      const path = this.pathOf(ref);
      const { mkdir } = await import("node:fs/promises");
      await mkdir(path, { recursive: true });
      await this.git(["init", "--bare", "--quiet", path]);
      await this.git([
        "--git-dir",
        path,
        "symbolic-ref",
        "HEAD",
        `refs/heads/${options.defaultBranch}`,
      ]);
    });
  }

  public async delete(ref: string): Promise<void> {
    await this.locks.withLock(ref, async () => {
      const { rm } = await import("node:fs/promises");
      await rm(this.pathOf(ref), { recursive: true, force: true });
      await this.bundles.deleteAll(ref).catch((error) => {
        this.log.warn("Could not delete backup bundles for repository", {
          ref,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });
  }

  public async list(): Promise<string[]> {
    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(this.root()).catch(() => [] as string[]);
    const refs: string[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".git")) continue;
      const ref = entry.slice(0, -4);
      if (LocalGitBackend.UUID_REF.test(ref)) {
        refs.push(ref);
      }
    }
    return refs.sort();
  }

  public async info(ref: string): Promise<GitRepositoryInfo | undefined> {
    if (!(await this.ensureOnDisk(ref))) return undefined;
    const { readFile } = await import("node:fs/promises");
    const path = this.pathOf(ref);
    const head = await readFile(`${path}/HEAD`, "utf8").catch(() => undefined);
    if (head === undefined) return undefined;
    const branch = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim();
    return {
      ref,
      defaultBranch: branch ?? "main",
      sizeBytes: await this.sizeOf(path),
    };
  }

  public async commits(
    ref: string,
    range: { from: string; to: string; limit: number },
  ): Promise<GitCommit[]> {
    if (
      !GitBackend.isSha(range.from) ||
      !GitBackend.isSha(range.to) ||
      !(await this.ensureOnDisk(ref))
    ) {
      return [];
    }
    const out = await this.git([
      "--git-dir",
      this.pathOf(ref),
      "log",
      `--max-count=${range.limit + 1}`,
      "--format=%H%x1f%B%x1e",
      `${range.from}..${range.to}`,
    ]);
    const commits = out
      .split("\x1e")
      .map((entry) => entry.replace(/^\n/, ""))
      .filter((entry) => entry.includes("\x1f"))
      .map((entry) => {
        const at = entry.indexOf("\x1f");
        return {
          sha: entry.slice(0, at),
          message: entry.slice(at + 1).replace(/\n+$/, ""),
        };
      });
    return commits.length > range.limit ? [] : commits;
  }

  public async refs(ref: string): Promise<GitRefTip[]> {
    if (!(await this.ensureOnDisk(ref))) return [];
    const path = this.pathOf(ref);
    const out = await this.git([
      "--git-dir",
      path,
      "for-each-ref",
      "--format=%(objectname) %(refname) %(*objectname)",
      "refs/heads",
      "refs/tags",
    ]);
    const tips = out
      .split("\n")
      .filter(Boolean)
      .map((line): GitRefTip => {
        const [sha = "", name = "", peeled = ""] = line.split(" ");
        return peeled ? { sha, name, targetSha: peeled } : { sha, name };
      });
    if (tips.length === 0) return [];
    const head = await this.git([
      "--git-dir",
      path,
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD",
    ]).catch(() => "");
    return head.trim() ? [{ sha: head.trim(), name: "HEAD" }, ...tips] : tips;
  }

  public async resolve(
    ref: string,
    revision: string,
  ): Promise<string | undefined> {
    if (!(await this.ensureOnDisk(ref))) return undefined;
    const dir = this.pathOf(ref);
    const candidates = GitBackend.isSha(revision)
      ? [revision]
      : GitBackend.refCandidates(revision);
    for (const candidate of candidates) {
      const { code, out } = await this.run([
        "--git-dir",
        dir,
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        `${candidate}^{commit}`,
      ]);
      if (code === 0 && GitBackend.isSha(out.trim())) return out.trim();
    }
    return undefined;
  }

  public async tree(
    ref: string,
    commit: string,
    path: string,
  ): Promise<GitTreeEntry[] | undefined> {
    if (!GitBackend.isSha(commit)) return undefined;
    const clean = GitBackend.cleanPath(path);
    if (clean === undefined || !(await this.ensureOnDisk(ref))) {
      return undefined;
    }
    return this.lsTree(ref, clean ? `${commit}:${clean}` : `${commit}^{tree}`);
  }

  public async treeChanges(
    ref: string,
    from: string | undefined,
    to: string | undefined,
  ): Promise<GitTreeChange[]> {
    if (
      [from, to].some((sha) => sha !== undefined && !GitBackend.isSha(sha)) ||
      !(await this.ensureOnDisk(ref))
    ) {
      return [];
    }
    const records = await this.records(ref, [
      "diff-tree",
      "-r",
      "-z",
      "--raw",
      "--no-abbrev",
      "--no-renames",
      from ?? LocalGitBackend.EMPTY_TREE,
      to ?? LocalGitBackend.EMPTY_TREE,
    ]);
    const changes: GitTreeChange[] = [];
    // `:<old mode> <new mode> <old sha> <new sha> <status>`, then the path.
    for (let i = 0; i + 1 < records.length; i += 2) {
      const [oldMode = "", newMode = "", oldBlobSha, newBlobSha, status] =
        records[i]!.slice(1).split(" ");
      const path = records[i + 1]!;
      const submodule = [oldMode, newMode].includes(LocalGitBackend.GITLINK);
      if (status === "A") {
        changes.push({ path, kind: "added", newBlobSha, newMode, submodule });
      } else if (status === "D") {
        changes.push({ path, kind: "deleted", oldBlobSha, oldMode, submodule });
      } else {
        changes.push({
          path,
          kind: "modified",
          oldBlobSha,
          newBlobSha,
          oldMode,
          newMode,
          submodule,
        });
      }
    }
    return changes;
  }

  protected async lsTree(
    ref: string,
    treeish: string,
  ): Promise<GitTreeEntry[] | undefined> {
    const { code, out } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "ls-tree",
      "-z",
      "--end-of-options",
      treeish,
    ]);
    if (code !== 0) return undefined;
    return out
      .split("\0")
      .filter(Boolean)
      .map((record) => {
        const tab = record.indexOf("\t");
        const [mode = "", type = "", sha = ""] = record
          .slice(0, tab)
          .split(" ");
        return {
          name: record.slice(tab + 1),
          mode: mode.replace(/^0(?=\d{5}$)/, ""),
          type: type as GitTreeEntry["type"],
          sha,
        };
      });
  }

  public async blob(
    ref: string,
    sha: string,
    options: GitReadOptions = {},
  ): Promise<GitBlobResult> {
    if (!GitBackend.isSha(sha) || !(await this.ensureOnDisk(ref))) {
      return { kind: "not_found" };
    }
    const dir = this.pathOf(ref);
    const { code, out } = await this.run(
      [
        "--git-dir",
        dir,
        "cat-file",
        "--batch-check=%(objecttype) %(objectsize)",
      ],
      `${sha}\n`,
    );
    const [type, size] = out.trim().split(" ");
    if (code !== 0 || type !== "blob") return { kind: "not_found" };
    return GitBackend.sized(Number(size), options.maxBytes, () =>
      this.gitBytes(["--git-dir", dir, "cat-file", "blob", sha]),
    );
  }

  public async file(
    ref: string,
    commit: string,
    path: string,
    options: GitReadOptions = {},
  ): Promise<GitBlobResult> {
    const clean = GitBackend.cleanPath(path);
    if (
      !GitBackend.isSha(commit) ||
      !clean ||
      !(await this.ensureOnDisk(ref))
    ) {
      return { kind: "not_found" };
    }
    const { code, out } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "ls-tree",
      "-z",
      "--end-of-options",
      commit,
      "--",
      clean,
    ]);
    const record = out.split("\0")[0] ?? "";
    const tab = record.indexOf("\t");
    const [, type, sha = ""] = record.slice(0, tab).split(" ");
    if (code !== 0 || type !== "blob" || record.slice(tab + 1) !== clean) {
      return { kind: "not_found" };
    }
    return this.blob(ref, sha, options);
  }

  public async commit(
    ref: string,
    sha: string,
  ): Promise<GitCommitDetail | undefined> {
    if (!GitBackend.isSha(sha) || !(await this.ensureOnDisk(ref))) {
      return undefined;
    }
    const { code, out } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "cat-file",
      "commit",
      sha,
    ]);
    if (code !== 0) return undefined;
    return LocalGitBackend.parseCommit(sha, out);
  }

  public static parseCommit(sha: string, raw: string): GitCommitDetail {
    const at = raw.indexOf("\n\n");
    const headers = (at === -1 ? raw : raw.slice(0, at)).split("\n");
    const parents: string[] = [];
    let treeSha = "";
    const people: Record<string, GitPerson> = {};
    for (const line of headers) {
      if (line.startsWith(" ")) continue;
      const space = line.indexOf(" ");
      const key = line.slice(0, space);
      const value = line.slice(space + 1);
      if (key === "tree") treeSha = value;
      else if (key === "parent") parents.push(value);
      else if (key === "author" || key === "committer") {
        const match = /^(.*?) <([^>]*)> (\d+) [+-]\d{4}$/.exec(value);
        people[key] = {
          name: match?.[1] ?? value,
          email: match?.[2] ?? "",
          at: Number(match?.[3] ?? 0),
        };
      }
    }
    const nobody: GitPerson = { name: "", email: "", at: 0 };
    return {
      sha,
      parents,
      treeSha,
      author: people.author ?? nobody,
      committer: people.committer ?? people.author ?? nobody,
      ...GitBackend.splitMessage(at === -1 ? "" : raw.slice(at + 2)),
    };
  }

  public async mergeBase(
    ref: string,
    a: string,
    b: string,
  ): Promise<{ kind: "ok"; sha: string | undefined } | { kind: "cap" }> {
    if (
      !GitBackend.isSha(a) ||
      !GitBackend.isSha(b) ||
      !(await this.ensureOnDisk(ref))
    ) {
      return { kind: "ok", sha: undefined };
    }
    const { code, out } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "merge-base",
      a,
      b,
    ]);
    return { kind: "ok", sha: code === 0 ? out.trim() : undefined };
  }

  public async isAncestor(
    ref: string,
    ancestor: string,
    tip: string,
  ): Promise<{ kind: "ok"; value: boolean } | { kind: "cap" }> {
    if (
      !GitBackend.isSha(ancestor) ||
      !GitBackend.isSha(tip) ||
      !(await this.ensureOnDisk(ref))
    ) {
      return { kind: "ok", value: false };
    }
    const { code } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "merge-base",
      "--is-ancestor",
      ancestor,
      tip,
    ]);
    return { kind: "ok", value: code === 0 };
  }

  public async revListCount(
    ref: string,
    base: string,
    head: string,
  ): Promise<{ aheadBy: number; behindBy: number }> {
    if (
      !GitBackend.isSha(base) ||
      !GitBackend.isSha(head) ||
      !(await this.ensureOnDisk(ref))
    ) {
      return { aheadBy: 0, behindBy: 0 };
    }
    const { code, out } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "rev-list",
      "--left-right",
      "--count",
      `${base}...${head}`,
    ]);
    if (code !== 0) return { aheadBy: 0, behindBy: 0 };
    const [behindRaw = "0", aheadRaw = "0"] = out.trim().split(/\s+/);
    return {
      behindBy: Number.parseInt(behindRaw, 10) || 0,
      aheadBy: Number.parseInt(aheadRaw, 10) || 0,
    };
  }

  public async updateRef(
    ref: string,
    refName: string,
    newSha: string,
    oldSha?: string,
    options: { locked?: boolean } = {},
  ): Promise<void> {
    GitBackend.assertUpdatable(refName, newSha, oldSha);
    await this.ensureOnDisk(ref);
    const exec = async () => {
      const args = [
        "--git-dir",
        this.pathOf(ref),
        "update-ref",
        refName,
        newSha,
      ];
      if (oldSha !== undefined) args.push(oldSha);
      const { code, err } = await this.run(args);
      if (code !== 0) {
        const message = err.trim();
        if (
          oldSha !== undefined &&
          /is at|expected|cannot lock ref|but expected/i.test(message)
        ) {
          throw new ConflictError(
            `Ref ${refName} moved concurrently: ${message}`,
          );
        }
        throw new AlephaError(`Could not update ${refName}: ${message}`);
      }
    };
    if (options.locked) await exec();
    else await this.locks.withLock(ref, exec);
  }

  public async mergeTree(
    ref: string,
    baseSha: string,
    headSha: string,
  ): Promise<GitMergeTreeResult> {
    if (
      !GitBackend.isSha(baseSha) ||
      !GitBackend.isSha(headSha) ||
      !(await this.ensureOnDisk(ref))
    ) {
      throw new AlephaError("Invalid commit sha for merge-tree.");
    }
    const { code, out, err } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "merge-tree",
      "--write-tree",
      "--no-messages",
      "--name-only",
      "-z",
      baseSha,
      headSha,
    ]);
    const parts = out.split("\0");
    const treeSha = parts[0]?.trim() ?? "";
    if (code === 0) {
      if (!GitBackend.isSha(treeSha)) {
        throw new AlephaError(
          `git merge-tree returned invalid tree sha: ${treeSha}`,
        );
      }
      return { kind: "ok", treeSha };
    }
    if (code === 1) {
      const conflicts = [
        ...new Set(parts.slice(1).filter((entry) => entry.length > 0)),
      ].slice(0, 100);
      return { kind: "conflict", conflicts };
    }
    if (/unrelated histories/i.test(err)) {
      return { kind: "conflict", conflicts: [] };
    }
    throw new AlephaError(
      `git merge-tree failed (${code}): ${err.trim() || out.trim()}`,
    );
  }

  public async commitTree(
    ref: string,
    input: GitCommitTreeInput,
  ): Promise<string> {
    if (
      !GitBackend.isSha(input.treeSha) ||
      input.parents.some((parent) => !GitBackend.isSha(parent))
    ) {
      throw new AlephaError("Invalid tree or parent sha for commit-tree.");
    }
    if (!(await this.ensureOnDisk(ref))) {
      throw new AlephaError(`Repository ${ref} is not present on disk.`);
    }
    const args = ["--git-dir", this.pathOf(ref), "commit-tree", input.treeSha];
    for (const parent of input.parents) {
      args.push("-p", parent);
    }
    const env: Record<string, string> = {};
    for (const key of ["PATH", "HOME", "LANG", "TMPDIR"]) {
      const value = globalThis.process?.env?.[key];
      if (value) env[key] = value;
    }
    env.GIT_AUTHOR_NAME = input.author.name || "Lore";
    env.GIT_AUTHOR_EMAIL = input.author.email || "lore@noreply.localhost";
    env.GIT_AUTHOR_DATE = `${input.author.at} +0000`;
    env.GIT_COMMITTER_NAME = input.committer.name || "Lore";
    env.GIT_COMMITTER_EMAIL = input.committer.email || "lore@noreply.localhost";
    env.GIT_COMMITTER_DATE = `${input.committer.at} +0000`;
    const { code, out, err } = await this.run(args, input.message, env);
    const sha = out.trim();
    if (code !== 0 || !GitBackend.isSha(sha)) {
      throw new AlephaError(`git commit-tree failed: ${err.trim() || sha}`);
    }
    return sha;
  }

  public async deleteRef(
    ref: string,
    refName: string,
    oldSha: string,
    options: { locked?: boolean } = {},
  ): Promise<void> {
    GitBackend.assertDeletable(refName, oldSha);
    await this.ensureOnDisk(ref);
    const exec = async () => {
      const { code, err } = await this.run([
        "--git-dir",
        this.pathOf(ref),
        "update-ref",
        "-d",
        refName,
        oldSha,
      ]);
      if (code !== 0) {
        throw new AlephaError(`Could not delete ${refName}: ${err.trim()}`);
      }
    };
    if (options.locked) await exec();
    else await this.locks.withLock(ref, exec);
  }

  public async gc(ref: string): Promise<void> {
    if (!(await this.ensureOnDisk(ref))) return;
    await this.locks.withLock(ref, async () => {
      await this.git([
        "--git-dir",
        this.pathOf(ref),
        "gc",
        "--auto",
        "--quiet",
      ]);
    });
  }

  public async bundle(ref: string): Promise<ReadableStream<Uint8Array>> {
    return this.streamed(ref, "bundle", [
      "bundle",
      "create",
      "--quiet",
      "-",
      "--all",
    ]);
  }

  public async archive(
    ref: string,
    sha: string,
    prefix: string,
  ): Promise<ReadableStream<Uint8Array>> {
    if (!GitBackend.isSha(sha)) {
      throw new AlephaError(`Not a commit to archive: ${sha}`);
    }
    return this.streamed(ref, "archive", [
      "archive",
      "--format=zip",
      `--prefix=${prefix}/`,
      sha,
    ]);
  }

  /**
   * A git command's output, streamed: it errors the stream when the command
   * fails, so a cut download never looks whole.
   */
  protected async streamed(
    ref: string,
    name: string,
    args: string[],
  ): Promise<ReadableStream<Uint8Array>> {
    if (!(await this.ensureOnDisk(ref))) {
      throw new AlephaError(`Repository ${ref} is not present on disk.`);
    }
    const { spawn } = await import("node:child_process");
    const { Readable } = await import("node:stream");
    const child = spawn("git", ["--git-dir", this.pathOf(ref), ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const exit = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      error?: Error;
    }>((resolve) => {
      child.once("error", (error) =>
        resolve({ code: null, signal: null, error }),
      );
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    const out = Readable.toWeb(
      child.stdout,
    ) as unknown as ReadableStream<Uint8Array>;
    return out.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          controller.enqueue(chunk);
        },
        flush: async (controller) => {
          const result = await exit;
          if (result.error) {
            this.log.warn(`git ${name} failed to start`, {
              ref,
              error: result.error.message,
            });
            controller.error(
              new AlephaError(
                `git ${name} failed for ${ref}: ${result.error.message}`,
              ),
            );
            return;
          }
          if (result.code !== 0 || result.signal) {
            const detail = stderr.trim().slice(0, 2000);
            this.log.warn(
              `git ${name} exited ${result.code ?? result.signal}`,
              {
                ref,
                stderr: detail,
              },
            );
            controller.error(
              new AlephaError(
                `git ${name} failed for ${ref} (exit ${result.code ?? result.signal}): ${detail || "unknown error"}`,
              ),
            );
          }
        },
      }),
    );
  }

  /**
   * git's own empty tree, known to every repository: a root commit's parent.
   */
  protected static readonly EMPTY_TREE =
    "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

  /**
   * The mode of a submodule in a tree.
   */
  protected static readonly GITLINK = "160000";

  public async paths(
    ref: string,
    sha: string,
    limit: number,
  ): Promise<{ paths: string[]; total: number } | undefined> {
    if (!GitBackend.isSha(sha) || !(await this.ensureOnDisk(ref))) {
      return undefined;
    }
    const names = await this.records(ref, [
      "ls-tree",
      "-r",
      "-z",
      "--name-only",
      sha,
    ]).catch(() => undefined);
    return names
      ? { paths: names.slice(0, limit), total: names.length }
      : undefined;
  }

  public async countCommits(ref: string, sha: string): Promise<number> {
    if (!GitBackend.isSha(sha) || !(await this.ensureOnDisk(ref))) return 0;
    const { code, out } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "rev-list",
      "--count",
      sha,
    ]);
    return code === 0 ? Number.parseInt(out.trim(), 10) || 0 : 0;
  }

  public async lineStats(
    ref: string,
    from: string | undefined,
    to: string,
  ): Promise<GitLineStat[]> {
    if (
      (from !== undefined && !GitBackend.isSha(from)) ||
      !GitBackend.isSha(to) ||
      !(await this.ensureOnDisk(ref))
    ) {
      return [];
    }
    const records = await this.records(ref, [
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--numstat",
      from ?? LocalGitBackend.EMPTY_TREE,
      to,
    ]);
    return records.flatMap((record) => {
      const [added, deleted, ...rest] = record.split("\t");
      const path = rest.join("\t");
      if (!path) return [];
      return [
        {
          path,
          additions: Number(added) || 0,
          deletions: Number(deleted) || 0,
          binary: added === "-",
        },
      ];
    });
  }

  public async commitStats(
    ref: string,
    shas: string[],
  ): Promise<Map<string, GitCommitStat>> {
    const wanted = shas.filter((sha) => GitBackend.isSha(sha));
    const stats = new Map<string, GitCommitStat>();
    if (wanted.length === 0 || !(await this.ensureOnDisk(ref))) return stats;
    const { code, out } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "log",
      "--no-walk=unsorted",
      "--ignore-missing",
      "--diff-merges=first-parent",
      "--no-renames",
      "--shortstat",
      "--format=%x00%H",
      ...wanted,
    ]);
    if (code !== 0) return stats;
    for (const record of out.split("\0")) {
      const sha = record.slice(0, 40);
      if (!GitBackend.isSha(sha)) continue;
      const count = (what: string) =>
        Number(new RegExp(`(\\d+) ${what}`).exec(record)?.[1] ?? 0);
      stats.set(sha, {
        files: count("files? changed"),
        additions: count("insertion"),
        deletions: count("deletion"),
      });
    }
    return stats;
  }

  public async tagsContaining(ref: string, sha: string): Promise<string[]> {
    if (!GitBackend.isSha(sha) || !(await this.ensureOnDisk(ref))) return [];
    const { code, out } = await this.run([
      "--git-dir",
      this.pathOf(ref),
      "for-each-ref",
      `--contains=${sha}`,
      "--format=%(refname:lstrip=2)",
      "refs/tags",
    ]);
    return code === 0 ? out.split("\n").filter(Boolean) : [];
  }

  /**
   * A command's NUL-separated output, decoded whole: a path cut between two
   * chunks of a stream would lose its accents.
   */
  protected async records(ref: string, args: string[]): Promise<string[]> {
    const bytes = await this.gitBytes(["--git-dir", this.pathOf(ref), ...args]);
    return new TextDecoder().decode(bytes).split("\0").filter(Boolean);
  }

  /**
   * Spawn `git upload-pack|receive-pack --stateless-rpc` on the bare
   * repository. Non-advertise `git-receive-pack` holds {@link GitRepoLock}
   * for the lifetime of the child process.
   */
  public async serve(ref: string, rpc: GitRpcRequest): Promise<GitRpcResponse> {
    if (!(await this.ensureOnDisk(ref))) {
      return { status: 404, body: "Repository not found\n" };
    }
    const isWrite = rpc.service === "git-receive-pack" && !rpc.advertise;
    const lease = isWrite
      ? await this.locks.acquire(ref, { signal: rpc.signal })
      : undefined;

    try {
      const path = this.pathOf(ref);
      const { spawn } = await import("node:child_process");
      const { Readable } = await import("node:stream");
      const env: Record<string, string> = {};
      for (const key of ["PATH", "HOME", "LANG", "TMPDIR"]) {
        const value = globalThis.process?.env?.[key];
        if (value) env[key] = value;
      }
      if (rpc.gitProtocol) env.GIT_PROTOCOL = rpc.gitProtocol;
      const hooked = isWrite
        ? ["-c", `core.hooksPath=${await this.hooks()}`]
        : [];
      const child = spawn(
        "git",
        [
          ...hooked,
          rpc.service.slice("git-".length),
          "--stateless-rpc",
          ...(rpc.advertise ? ["--advertise-refs"] : []),
          path,
        ],
        { env, stdio: ["pipe", "pipe", "pipe"] },
      );

      let resolveClosed!: () => void;
      const closed = new Promise<void>((resolve) => {
        resolveClosed = resolve;
      });
      const kill = () => child.kill("SIGTERM");
      rpc.signal?.addEventListener("abort", kill, { once: true });

      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("error", () => {
        kill();
        resolveClosed();
        void lease?.release();
      });
      child.on("close", (code) => {
        rpc.signal?.removeEventListener("abort", kill);
        if (code && !rpc.signal?.aborted) {
          this.log.warn(`git ${rpc.service} exited ${code}`, {
            ref,
            stderr: stderr.slice(0, 2000),
          });
        }
        resolveClosed();
        void lease?.release();
      });

      // Swallow EPIPE/ERR_STREAM_DESTROYED when git exits early (e.g. hook
      // rejection or bad pack header) while request bytes are still writing.
      child.stdin.on("error", () => {});
      if (rpc.body && !rpc.advertise) {
        Readable.fromWeb(rpc.body as never)
          .on("error", kill)
          .pipe(child.stdin);
      } else {
        child.stdin.end();
      }

      let out = Readable.toWeb(
        child.stdout,
      ) as unknown as ReadableStream<Uint8Array>;

      if (lease) {
        out = out.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              controller.enqueue(chunk);
            },
            async flush() {
              await closed;
              await lease.release();
            },
          }),
        );
      }

      const body =
        rpc.advertise && !/version=2/.test(rpc.gitProtocol ?? "")
          ? this.prefixed(this.serviceLine(rpc.service), out)
          : out;
      return {
        status: 200,
        contentType: rpc.advertise
          ? `application/x-${rpc.service}-advertisement`
          : `application/x-${rpc.service}-result`,
        body,
      };
    } catch (error) {
      await lease?.release();
      throw error;
    }
  }

  protected serviceLine(service: string): Uint8Array {
    const line = `# service=${service}\n`;
    const length = (line.length + 4).toString(16).padStart(4, "0");
    return new TextEncoder().encode(`${length}${line}0000`);
  }

  protected prefixed(
    head: Uint8Array,
    rest: ReadableStream<Uint8Array>,
  ): ReadableStream<Uint8Array> {
    const reader = rest.getReader();
    let sent = false;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (!sent) {
          sent = true;
          controller.enqueue(head);
          return;
        }
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    });
  }

  protected async sizeOf(path: string): Promise<number> {
    const { readdir, stat } = await import("node:fs/promises");
    let total = 0;
    const entries = await readdir(path, {
      withFileTypes: true,
      recursive: true,
    });
    for (const entry of entries) {
      if (entry.isFile()) {
        const parent = (entry as { parentPath?: string }).parentPath ?? path;
        total += (await stat(`${parent}/${entry.name}`)).size;
      }
    }
    return total;
  }

  public async run(
    args: string[],
    input?: string,
    env?: Record<string, string>,
  ): Promise<{ code: number; out: string; err: string }> {
    const { spawn } = await import("node:child_process");
    return new Promise((resolve, reject) => {
      const child = spawn("git", args, {
        ...(env ? { env } : {}),
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout!.on("data", (chunk) => (out += chunk));
      child.stderr!.on("data", (chunk) => (err += chunk));
      child.on("error", (error) =>
        reject(
          new AlephaError(
            `Cannot run git (${error.message}). Lore needs the git binary on its PATH.`,
          ),
        ),
      );
      child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
      // Swallow EPIPE when git exits before reading its input (#Q6190): the
      // exit code and stderr, settled on "close", already say why it failed.
      child.stdin?.on("error", () => {});
      if (input !== undefined) child.stdin?.end(input);
    });
  }

  protected async gitBytes(args: string[]): Promise<Uint8Array> {
    const { spawn } = await import("node:child_process");
    return new Promise((resolve, reject) => {
      const child = spawn("git", args, { stdio: ["ignore", "pipe", "pipe"] });
      const chunks: Uint8Array[] = [];
      let err = "";
      child.stdout.on("data", (chunk: Uint8Array) => chunks.push(chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) {
          reject(new AlephaError(`git ${args.at(-2)} failed: ${err.trim()}`));
          return;
        }
        const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        resolve(bytes);
      });
    });
  }

  public async git(args: string[], options: { cwd?: string } = {}) {
    const { spawn } = await import("node:child_process");
    return new Promise<string>((resolve, reject) => {
      const child = spawn("git", args, {
        cwd: options.cwd,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("error", (error) =>
        reject(
          new AlephaError(
            `Cannot run git (${error.message}). Lore needs the git binary on its PATH.`,
          ),
        ),
      );
      child.on("close", (code) => {
        if (code === 0) resolve(out);
        else
          reject(
            new AlephaError(`git ${args[0]} failed (${code}): ${err.trim()}`),
          );
      });
    });
  }
}
