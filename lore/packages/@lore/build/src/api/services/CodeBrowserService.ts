import {
  BranchJobs,
  CodeContextRegistry,
  CommitReferenceRegistry,
  auditActor,
  auditScope,
} from "@lore/core/api";
import { $inject, type Infer } from "alepha";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, NotFoundError } from "alepha/server";

import { GitBackend, type GitRefTip } from "../backends/GitBackend.ts";
import type { CodeCommitRow } from "../entities/codeCommits.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { CodeBlameJobs } from "../jobs/CodeBlameJobs.ts";
import { CodeDependencyJobs } from "../jobs/CodeDependencyJobs.ts";
import { CodeIndexJobs } from "../jobs/CodeIndexJobs.ts";
import type { codeBlameSchema } from "../schemas/codeBlameSchema.ts";
import type { CodeBranch } from "../schemas/codeBranchSchema.ts";
import type { codeCommitDetailSchema } from "../schemas/codeCommitDetailSchema.ts";
import type { codeCommitSummarySchema } from "../schemas/codeCommitSummarySchema.ts";
import type { CodeCommitType } from "../schemas/codeCommitTypeSchema.ts";
import type { codeCompareSchema } from "../schemas/codeCompareSchema.ts";
import type { codeFileSchema } from "../schemas/codeFileSchema.ts";
import type { codeLocationQuerySchema } from "../schemas/codeLocationQuerySchema.ts";
import type { codeLogSchema } from "../schemas/codeLogSchema.ts";
import type { codeRefSchema } from "../schemas/codeRefSchema.ts";
import type { codeRepositoryDetailSchema } from "../schemas/codeRepositoryDetailSchema.ts";
import type { codeRevisionSchema } from "../schemas/codeRevisionSchema.ts";
import type { CodeTagCommits } from "../schemas/codeTagCommitsSchema.ts";
import type { codeTagSchema } from "../schemas/codeTagSchema.ts";
import type { codeTreeCommitsSchema } from "../schemas/codeTreeCommitsSchema.ts";
import type { codeTreeSchema } from "../schemas/codeTreeSchema.ts";
import { BuildAudits } from "./BuildAudits.ts";
import { CodeAuthors } from "./CodeAuthors.ts";
import { CodeBlameService } from "./CodeBlameService.ts";
import { CodeCommitDecorator } from "./CodeCommitDecorator.ts";
import { type CodeCommitBy, CodeCommitIndex } from "./CodeCommitIndex.ts";
import { CodeCommitStatusService } from "./CodeCommitStatusService.ts";
import { CodeCompareService } from "./CodeCompareService.ts";
import { CodeDependencyService } from "./CodeDependencyService.ts";
import { CodeShaCache } from "./CodeShaCache.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";

type CommitSummary = Infer<typeof codeCommitSummarySchema>;
type Ref = Infer<typeof codeRefSchema>;
type Revision = Infer<typeof codeRevisionSchema>;
type Location = Infer<typeof codeLocationQuerySchema>;

/**
 * What the code browser reads of a repository (#E167), over the backend and
 * the commit index, for the pages and the `code_*` tools alike.
 */
export class CodeBrowserService {
  /**
   * The landing job's stack (`Lander.LANDING_BRANCH`): rebuilt by every
   * landing, so never one that landed and can go.
   */
  public static readonly LANDING_BRANCH = "lore/land";

  protected readonly backend = $inject(GitBackend);
  protected readonly index = $inject(CodeCommitIndex);
  protected readonly indexJobs = $inject(CodeIndexJobs);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly authors = $inject(CodeAuthors);
  protected readonly decorator = $inject(CodeCommitDecorator);
  protected readonly statuses = $inject(CodeCommitStatusService);
  protected readonly context = $inject(CodeContextRegistry);
  protected readonly branchJobs = $inject(BranchJobs);
  protected readonly counts = new CodeShaCache<{
    files: number;
    commits: number;
  }>(200);
  protected readonly types = new CodeShaCache<
    { type: CodeCommitType; count: number }[]
  >(200);
  protected readonly references = $inject(CommitReferenceRegistry);
  protected readonly comparer = $inject(CodeCompareService);
  protected readonly audits = $inject(BuildAudits);
  protected readonly blames = $inject(CodeBlameService);
  protected readonly blameJobs = $inject(CodeBlameJobs);
  protected readonly dependencies = $inject(CodeDependencyService);
  protected readonly dependencyJobs = $inject(CodeDependencyJobs);

  /**
   * One commit's summary: the index's row, or the backend's commit while
   * the index has not reached it.
   */
  public async summary(
    repository: CodeRepository,
    sha: string,
  ): Promise<CommitSummary | undefined> {
    const row = await this.index.find(repository.id, sha);
    if (row) return this.summaryOf(row);
    const commit = await this.backend.commit(repository.backendRef, sha);
    if (!commit) return undefined;
    return {
      sha: commit.sha,
      subject: commit.subject,
      authorName: commit.author.name,
      authorEmail: commit.author.email,
      authoredAt: commit.author.at,
      committedAt: commit.committer.at,
      parents: commit.parents,
    };
  }

  protected summaryOf(row: CodeCommitRow): CommitSummary {
    return {
      sha: row.sha,
      subject: row.subject,
      authorName: row.authorName,
      authorEmail: row.authorEmail,
      authoredAt: row.authoredAt,
      committedAt: row.committedAt,
      parents: row.parents,
    };
  }

  /**
   * Branches and tags, short-named and sorted, a tag peeled to its commit.
   */
  public refsOf(tips: GitRefTip[]): { branches: Ref[]; tags: Ref[] } {
    const pick = (prefix: string) =>
      tips
        .filter((tip) => tip.name.startsWith(prefix))
        .map((tip) => ({
          name: tip.name.slice(prefix.length),
          sha: tip.targetSha ?? tip.sha,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { branches: pick("refs/heads/"), tags: pick("refs/tags/") };
  }

  /**
   * The default branch's last commit, or undefined on an empty repository.
   */
  public async head(
    repository: CodeRepository,
  ): Promise<CommitSummary | undefined> {
    const sha = await this.backend.resolve(
      repository.backendRef,
      repository.defaultBranch,
    );
    return sha ? this.summary(repository, sha) : undefined;
  }

  /**
   * The repository page's header. Opening it starts the backfill when the
   * index lacks the default branch's tip: a repository from before the
   * index is indexed the first time anyone looks. It starts the check of its
   * dependencies the same way.
   */
  public async detail(
    repository: CodeRepository,
    base: string,
  ): Promise<Infer<typeof codeRepositoryDetailSchema>> {
    const tips = await this.backend.refs(repository.backendRef);
    const { branches, tags } = this.refsOf(tips);
    const tip = branches.find((it) => it.name === repository.defaultBranch);
    const indexed = tip
      ? Boolean(await this.index.find(repository.id, tip.sha))
      : true;
    if (!indexed) await this.indexJobs.start(repository.id);
    const dependencies = await this.dependencies.summary(repository, tip?.sha);
    if (dependencies?.owed) await this.dependencyJobs.start(repository.id);
    return {
      repository: await this.repositories.toResource(repository, base),
      branches,
      tags,
      head: tip ? await this.summary(repository, tip.sha) : undefined,
      indexing: !indexed,
      counts: tip ? await this.countsOf(repository, tip.sha) : undefined,
      dependencies: dependencies && {
        state: dependencies.state,
        behind: dependencies.behind,
      },
    };
  }

  protected async countsOf(
    repository: CodeRepository,
    sha: string,
  ): Promise<{ files: number; commits: number }> {
    const ref = repository.backendRef;
    return this.counts.get(`${ref} ${sha}`, async () => {
      const [files, commits] = await Promise.all([
        this.backend.paths(ref, sha, 0),
        this.backend.countCommits(ref, sha),
      ]);
      return { files: files?.total ?? 0, commits };
    });
  }

  /**
   * The most bytes a file page shows as text; a bigger file is named and
   * downloaded raw.
   */
  public static readonly FILE_MAX_BYTES = 1024 * 1024;

  /**
   * The most bytes of a README a directory renders.
   */
  public static readonly README_MAX_BYTES = 256 * 1024;

  /**
   * How far back a tree's last-commit column looks, in commits: an entry
   * untouched since stays blank.
   */
  public static readonly TREE_COMMITS_DEPTH = 1000;

  /**
   * A location (`at`, or `ref` and `path`) as a revision and a path, or a
   * 404. See `codeLocationQuerySchema`.
   */
  public async locate(
    repository: CodeRepository,
    location: Location,
  ): Promise<{ revision: Revision; path: string }> {
    const found =
      location.at !== undefined
        ? await this.split(repository, location.at)
        : await this.revisionOf(repository, location.ref).then((revision) =>
            revision ? { revision, path: location.path ?? "" } : undefined,
          );
    const path = found ? GitBackend.cleanPath(found.path) : undefined;
    if (!found || path === undefined) {
      throw new NotFoundError("No such revision in this repository.");
    }
    return { revision: found.revision, path };
  }

  /**
   * `<revision>/<path>` split at the longest branch or tag name that
   * prefixes it, else at a commit sha (full, or a unique prefix the index
   * knows), the default branch when empty.
   */
  protected async split(
    repository: CodeRepository,
    at: string,
  ): Promise<{ revision: Revision; path: string } | undefined> {
    const tail = at.replace(/^\/+/, "");
    if (!tail) {
      const revision = await this.revisionOf(repository, undefined);
      return revision ? { revision, path: "" } : undefined;
    }
    const tips = await this.backend.refs(repository.backendRef);
    const { branches, tags } = this.refsOf(tips);
    let best: { revision: Revision; length: number } | undefined;
    for (const [kind, list] of [
      ["branch", branches],
      ["tag", tags],
    ] as const) {
      for (const ref of list) {
        if (tail !== ref.name && !tail.startsWith(`${ref.name}/`)) continue;
        // A branch wins over a tag of the same length, as `resolve` does.
        if (!best || ref.name.length > best.length) {
          best = {
            revision: { name: ref.name, kind, sha: ref.sha },
            length: ref.name.length,
          };
        }
      }
    }
    if (best) {
      return { revision: best.revision, path: tail.slice(best.length + 1) };
    }
    const [first = "", ...rest] = tail.split("/");
    const sha = await this.commitSha(repository, first);
    return sha
      ? { revision: { name: first, kind: "commit", sha }, path: rest.join("/") }
      : undefined;
  }

  /**
   * A revision named alone: a branch, a tag, a commit sha (full or a unique
   * prefix), the default branch when undefined.
   */
  public async revisionOf(
    repository: CodeRepository,
    ref: string | undefined,
  ): Promise<Revision | undefined> {
    const name = ref ?? repository.defaultBranch;
    const tips = await this.backend.refs(repository.backendRef);
    const { branches, tags } = this.refsOf(tips);
    const short = name.replace(/^refs\/(heads|tags)\//, "");
    const branch = branches.find((it) => it.name === short);
    if (branch && !name.startsWith("refs/tags/")) {
      return { name: short, kind: "branch", sha: branch.sha };
    }
    const tag = tags.find((it) => it.name === short);
    if (tag) return { name: short, kind: "tag", sha: tag.sha };
    const sha = await this.commitSha(repository, name);
    return sha ? { name, kind: "commit", sha } : undefined;
  }

  /**
   * A commit by its full sha (the backend's word) or a unique prefix of 7
   * or more (the index's).
   */
  protected async commitSha(
    repository: CodeRepository,
    value: string,
  ): Promise<string | undefined> {
    if (GitBackend.isSha(value)) {
      return this.backend.resolve(repository.backendRef, value);
    }
    const found = await this.index.byPrefix(repository.id, value);
    return found.length === 1 ? found[0] : undefined;
  }

  /**
   * One directory: folders first, then files, alphabetical, and its README
   * (`README.md` first, then any `README*`) as text.
   */
  public async tree(
    repository: CodeRepository,
    location: Location,
  ): Promise<Infer<typeof codeTreeSchema>> {
    const { revision, path } = await this.locate(repository, location);
    const entries = await this.backend.tree(
      repository.backendRef,
      revision.sha,
      path,
    );
    if (!entries) {
      throw new NotFoundError(
        `No directory ${path || "/"} at ${revision.name}.`,
      );
    }
    const sorted = [...entries].sort((a, b) => {
      const folder = (it: typeof a) => (it.type === "tree" ? 0 : 1);
      return (
        folder(a) - folder(b) ||
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
      );
    });
    const readme =
      sorted.find(
        (it) => it.type === "blob" && /^readme\.md$/i.test(it.name),
      ) ??
      sorted.find((it) => it.type === "blob" && /^readme(\.|$)/i.test(it.name));
    let readmeText: { path: string; text: string } | undefined;
    if (readme) {
      const read = await this.backend.blob(repository.backendRef, readme.sha, {
        maxBytes: CodeBrowserService.README_MAX_BYTES,
      });
      if (read.kind === "ok" && !read.binary) {
        readmeText = {
          path: path ? `${path}/${readme.name}` : readme.name,
          text: new TextDecoder().decode(read.bytes),
        };
      }
    }
    return {
      revision,
      path,
      entries: sorted.map((entry) => ({
        name: entry.name,
        path: path ? `${path}/${entry.name}` : entry.name,
        type: entry.type,
        mode: entry.mode,
        sha: entry.sha,
      })),
      readme: readmeText,
    };
  }

  /**
   * One file as text, or why not: binary, or over
   * {@link CodeBrowserService.FILE_MAX_BYTES}.
   */
  public async file(
    repository: CodeRepository,
    location: Location,
  ): Promise<Infer<typeof codeFileSchema>> {
    const { revision, path } = await this.locate(repository, location);
    const at = path.lastIndexOf("/");
    const entry = (
      await this.backend.tree(
        repository.backendRef,
        revision.sha,
        at === -1 ? "" : path.slice(0, at),
      )
    )?.find((it) => it.name === path.slice(at + 1) && it.type === "blob");
    if (!path || !entry) {
      throw new NotFoundError(`No file ${path} at ${revision.name}.`);
    }
    const read = await this.backend.blob(repository.backendRef, entry.sha, {
      maxBytes: CodeBrowserService.FILE_MAX_BYTES,
    });
    if (read.kind === "not_found") {
      throw new NotFoundError(`No file ${path} at ${revision.name}.`);
    }
    const base = {
      revision,
      path,
      sha: entry.sha,
    };
    if (read.kind === "too_large") {
      return { ...base, size: read.size, status: "too_large" };
    }
    if (read.binary) return { ...base, size: read.size, status: "binary" };
    return {
      ...base,
      size: read.size,
      status: "ok",
      text: new TextDecoder().decode(read.bytes),
    };
  }

  /**
   * The bytes of a file, for the raw download: capped at Artifacts' own
   * read limit, 32 MiB.
   */
  public async raw(
    repository: CodeRepository,
    location: Location,
  ): Promise<{ path: string; bytes: Uint8Array }> {
    const { revision, path } = await this.locate(repository, location);
    const read = await this.backend.file(
      repository.backendRef,
      revision.sha,
      path,
      {
        maxBytes: 32 * 1024 * 1024,
      },
    );
    if (read.kind !== "ok") {
      throw new NotFoundError(
        read.kind === "too_large"
          ? `${path} is too large to download from the browser: clone the repository.`
          : `No file ${path} at ${revision.name}.`,
      );
    }
    return { path, bytes: read.bytes };
  }

  /**
   * Each entry's last commit (#Q4134): the commits reachable from the
   * revision walked newest first, from the index, until every name has one or
   * {@link CodeBrowserService.TREE_COMMITS_DEPTH} commits are read. One
   * reachability query and a few path reads, never one query per entry, nor
   * one row per path.
   */
  public async lastCommits(
    repository: CodeRepository,
    location: Location,
    names: string[],
    user?: UserAccountToken,
  ): Promise<Infer<typeof codeTreeCommitsSchema>> {
    const { revision, path } = await this.locate(repository, location);
    if (!(await this.index.find(repository.id, revision.sha))) {
      return { entries: [], indexing: true };
    }
    const wanted = new Set(names);
    const found = new Map<string, string>();
    const shas = await this.index.reachable(
      repository.id,
      revision.sha,
      CodeBrowserService.TREE_COMMITS_DEPTH,
    );
    // Most entries changed lately: 50 commits first, then four times as many
    // each time, so an entry untouched for a thousand costs three reads.
    for (
      let i = 0, size = 50;
      i < shas.length && found.size < wanted.size;
      i += size, size *= 4
    ) {
      const touched = await this.index.firstTouching(
        repository.id,
        shas.slice(i, i + size),
        path || undefined,
      );
      for (const [name, sha] of touched) {
        if (wanted.has(name) && !found.has(name)) found.set(name, sha);
      }
    }
    const commits = new Map(
      (
        await this.decorator.decorate(
          repository,
          await this.index.many(repository.id, [...found.values()]),
          user,
        )
      ).map((it) => [it.sha, it]),
    );
    return {
      indexing: false,
      entries: [...found].flatMap(([name, sha]) => {
        const commit = commits.get(sha);
        return commit ? [{ name, commit }] : [];
      }),
    };
  }

  /**
   * The most commits a history page lists.
   */
  public static readonly LOG_PAGE = 30;

  /**
   * How many tags {@link tagCommits} reads at once, unless asked otherwise.
   */
  public static readonly TAGS_PAGE = 5;

  /**
   * A page of a revision's history (#Q4136), of a file or a folder when the
   * location names a path, from the commit index, each commit with its
   * quests and its author's member. While the index has not reached the
   * tip, an empty page that says `indexing`, and the backfill started.
   */
  public async log(
    repository: CodeRepository,
    location: Location,
    options: {
      page?: number;
      limit?: number;
      by?: CodeCommitBy;
      type?: string;
      user?: UserAccountToken;
    } = {},
  ): Promise<Infer<typeof codeLogSchema>> {
    const page = options.page ?? 0;
    const { revision, path } = await this.locate(repository, location);
    if (!(await this.index.find(repository.id, revision.sha))) {
      await this.indexJobs.start(repository.id);
      return { revision, path, commits: [], page, more: false, indexing: true };
    }
    const limit = Math.min(
      Math.max(1, options.limit ?? CodeBrowserService.LOG_PAGE),
      100,
    );
    const filter = { path: path || undefined, by: options.by };
    const [{ commits, more }, types] = await Promise.all([
      this.index.log(repository.id, revision.sha, {
        ...filter,
        offset: page * limit,
        limit,
        type: options.type,
      }),
      page === 0
        ? this.types.get(
            [repository.id, revision.sha, options.by ?? "", path].join(" "),
            async () => this.index.types(repository.id, revision.sha, filter),
          )
        : undefined,
    ]);
    return {
      revision,
      path,
      page,
      more,
      indexing: false,
      types,
      commits: await this.decorator.decorate(repository, commits, options.user),
    };
  }

  /**
   * One commit by a full sha or a unique prefix (#Q4136), read from the
   * backend (whatever the index knows), with its quests and its author.
   */
  public async commitOf(
    repository: CodeRepository,
    value: string,
  ): Promise<Infer<typeof codeCommitDetailSchema>> {
    const sha = await this.commitSha(repository, value);
    const commit = sha
      ? await this.backend.commit(repository.backendRef, sha)
      : undefined;
    if (!commit)
      throw new NotFoundError(`No commit ${value} in this repository.`);
    const [quests, members] = await Promise.all([
      this.references.questsForCommits(repository.projectId, [commit.sha]),
      this.authors.of(repository.projectId, [commit.author.email]),
    ]);
    return {
      sha: commit.sha,
      parents: commit.parents,
      subject: commit.subject,
      body: commit.body,
      author: commit.author,
      committer: commit.committer,
      member: members.get(commit.author.email.toLowerCase()),
      quests: quests.get(commit.sha) ?? [],
    };
  }

  /**
   * Every branch with its last commit and its distance to the default
   * branch (#Q4137), the default one first.
   */
  public async branches(
    repository: CodeRepository,
    user?: UserAccountToken,
  ): Promise<CodeBranch[]> {
    const { branches } = this.refsOf(
      await this.backend.refs(repository.backendRef),
    );
    const main = branches.find((it) => it.name === repository.defaultBranch);
    const shas = branches.map((it) => it.sha);
    const [known, tips, owners, jobs, verify] = await Promise.all([
      this.index.known(repository.id, shas),
      this.index.many(repository.id, shas),
      this.context.branches(
        repository.projectId,
        branches
          .map((it) => it.name)
          .filter((it) => it !== repository.defaultBranch),
      ),
      this.branchJobs.atWork(repository.projectId, user),
      this.statuses.verifyOf(repository.id, shas),
    ]);
    const rows = new Map(tips.map((row) => [row.sha, row]));
    const counted = await Promise.all(
      branches.map(async (branch) => {
        const isDefault = branch.name === repository.defaultBranch;
        const indexed =
          known.has(branch.sha) && Boolean(main && known.has(main.sha));
        const counts =
          !isDefault && indexed && main
            ? await this.comparer.counts(repository, main.sha, branch.sha)
            : {
                ahead: 0,
                behind: 0,
                aheadCapped: false,
                behindCapped: false,
                commits: [],
              };
        return { branch, isDefault, indexed, counts };
      }),
    );
    const ahead = counted.flatMap((it) => it.counts.commits);
    const [landed, quests] = await Promise.all([
      main && known.has(main.sha)
        ? this.index.landedAs(repository.id, main.sha, ahead)
        : new Set<string>(),
      this.references.questsForCommits(repository.projectId, [
        ...new Set(ahead.map((it) => it.sha)),
      ]),
    ]);
    const out = await Promise.all(
      counted.map(async ({ branch, isDefault, indexed, counts }) => {
        const { commits, ...distance } = counts;
        const row = rows.get(branch.sha);
        const owner = owners.get(branch.name);
        const job = jobs.get(branch.name);
        const status = verify.get(branch.sha);
        const named = new Map(
          commits.flatMap((it) =>
            (quests.get(it.sha) ?? []).map(
              ({ number, title, status: state }) =>
                [number, { number, title, status: state }] as const,
            ),
          ),
        );
        return {
          name: branch.name,
          sha: branch.sha,
          isDefault,
          commit: row
            ? this.summaryOf(row)
            : await this.summary(repository, branch.sha),
          ...distance,
          indexing: !isDefault && !indexed,
          owner,
          quests: [...named.values()].slice(0, 20),
          job,
          verify: status
            ? { state: status.state, targetUrl: status.targetUrl }
            : undefined,
          landed:
            !isDefault &&
            branch.name !== CodeBrowserService.LANDING_BRANCH &&
            indexed &&
            !job &&
            owner?.done !== false &&
            !distance.aheadCapped &&
            commits.every((it) => landed.has(it.sha)),
        };
      }),
    );
    return out.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  }

  /**
   * Delete the branches named that landed (#E257), each looked at again
   * here: what a page showed a moment ago may have been pushed to since. One
   * that did not land, or moved, is kept and named with the reason.
   */
  public async deleteLandedBranches(
    repository: CodeRepository,
    names: string[],
    user: UserAccountToken | undefined,
  ): Promise<{
    deleted: string[];
    kept: Array<{ name: string; reason: string }>;
  }> {
    const branches = new Map(
      (await this.branches(repository, user)).map((it) => [it.name, it]),
    );
    const deleted: string[] = [];
    const kept: Array<{ name: string; reason: string }> = [];
    for (const name of new Set(names)) {
      const branch = branches.get(name);
      if (!branch?.landed) {
        kept.push({
          name,
          reason: branch ? "It has not landed." : "No branch of that name.",
        });
        continue;
      }
      try {
        await this.deleteBranch(repository, name, user, branch.sha);
        deleted.push(name);
      } catch (error) {
        kept.push({
          name,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { deleted, kept };
  }

  /**
   * Every tag, peeled, with the commit it points at (#Q4137).
   */
  public async tags(
    repository: CodeRepository,
  ): Promise<Infer<typeof codeTagSchema>[]> {
    const { tags } = this.refsOf(
      await this.backend.refs(repository.backendRef),
    );
    const rows = new Map(
      (
        await this.index.many(
          repository.id,
          tags.map((it) => it.sha),
        )
      ).map((row) => [row.sha, row]),
    );
    const releases = new Map(
      (tags.length
        ? await this.context.releases(repository.projectId)
        : []
      ).map((it) => [it.tag, it]),
    );
    return Promise.all(
      tags.map(async (tag) => {
        const row = rows.get(tag.sha);
        const release =
          releases.get(tag.name) ?? releases.get(tag.name.replace(/^v/i, ""));
        return {
          name: tag.name,
          sha: tag.sha,
          commit: row
            ? this.summaryOf(row)
            : await this.summary(repository, tag.sha),
          release: release
            ? { title: release.title, released: release.released }
            : undefined,
        };
      }),
    );
  }

  /**
   * What `limit` tags brought, the latest first, from the one named `from`
   * on (#Q6707): each tag's commits since the tag before it in time, all of
   * them read from the index, so a page of tags is one request and no git
   * work. An unknown `from` answers nothing.
   */
  public async tagCommits(
    repository: CodeRepository,
    query: { from?: string; limit?: number },
    user?: UserAccountToken,
  ): Promise<CodeTagCommits[]> {
    const tags = (await this.tags(repository)).toSorted(
      (a, b) => (b.commit?.committedAt ?? 0) - (a.commit?.committedAt ?? 0),
    );
    const start = query.from
      ? tags.findIndex((it) => it.name === query.from)
      : 0;
    if (start < 0) return [];
    const cap = CodeCompareService.CAP;
    const end = start + (query.limit ?? CodeBrowserService.TAGS_PAGE);
    const known = await this.index.known(
      repository.id,
      tags.slice(start, end + 1).map((it) => it.sha),
    );
    // Asked before the commits are read: the index only grows, so a history
    // whole here is whole there.
    const gaps = (await this.index.frontier(repository.id, 1)).length > 0;
    const read = await Promise.all(
      tags.slice(start, end).map(async (tag, index) => {
        const next = tags[start + index + 1];
        // A tag on something else than a commit has no history to start from,
        // and the index never holds it.
        const previous = next?.commit ? next : undefined;
        const nothing = { tag: tag.name, rows: [], countCapped: false };
        if (!tag.commit) return { ...nothing, indexing: false };
        // While the index has not reached all of them, what the tag brought
        // is unknown, and the answer says so (#Q6833).
        if (
          !known.has(tag.sha) ||
          (previous && !known.has(previous.sha)) ||
          (gaps &&
            !(previous
              ? await this.index.tellsApart(
                  repository.id,
                  tag.sha,
                  previous.sha,
                )
              : await this.index.whole(repository.id, tag.sha)))
        ) {
          return { ...nothing, indexing: true };
        }
        const rows = previous
          ? await this.index.between(
              repository.id,
              previous.sha,
              tag.sha,
              cap + 1,
            )
          : (
              await this.index.log(repository.id, tag.sha, {
                offset: 0,
                limit: cap,
              })
            ).commits;
        return {
          tag: tag.name,
          rows: rows.slice(0, cap),
          count: previous ? Math.min(rows.length, cap) : undefined,
          countCapped: rows.length > cap,
          indexing: false,
        };
      }),
    );
    // Decorated together: the quests, members and checks of every tag's
    // commits in one read each.
    const unique = new Map(
      read.flatMap((it) => it.rows.map((row) => [row.sha, row] as const)),
    );
    const entries = new Map(
      (
        await this.decorator.decorate(repository, [...unique.values()], user)
      ).map((it) => [it.sha, it]),
    );
    return read.map(({ rows, ...it }) => ({
      ...it,
      commits: rows.flatMap((row) => entries.get(row.sha) ?? []),
    }));
  }

  /**
   * `<base>...<head>` (#Q4137), each side a branch, a tag or a commit.
   */
  public async compare(
    repository: CodeRepository,
    base: string,
    head: string,
    user?: UserAccountToken,
  ): Promise<Infer<typeof codeCompareSchema>> {
    const [a, b] = await Promise.all([
      this.revisionOf(repository, base),
      this.revisionOf(repository, head),
    ]);
    if (!a || !b) {
      throw new NotFoundError("No such revision in this repository.");
    }
    const result = await this.comparer.compare(repository, a.sha, b.sha);
    return {
      base: a,
      head: b,
      mergeBase: result.mergeBase,
      mergeBaseCapped: result.mergeBaseCapped,
      commits: await this.decorator.decorate(repository, result.commits, user),
      ahead: result.ahead,
      behind: result.behind,
      aheadCapped: result.aheadCapped,
      behindCapped: result.behindCapped,
      indexing: result.indexing,
    };
  }

  /**
   * Delete a branch that is not the default one (#Q4137), where it points
   * now, and say so in the project's activity.
   */
  public async deleteBranch(
    repository: CodeRepository,
    name: string,
    user: UserAccountToken | undefined,
    expected?: string,
  ): Promise<void> {
    if (name === repository.defaultBranch) {
      throw new BadRequestError(
        `${name} is the default branch: it is never deleted.`,
      );
    }
    const refName = `refs/heads/${name}`;
    const tip = (await this.backend.refs(repository.backendRef)).find(
      (it) => it.name === refName,
    );
    if (!tip) throw new NotFoundError(`No branch named ${name}.`);
    if (expected && tip.sha !== expected) {
      throw new BadRequestError(`${name} moved since it was read.`);
    }
    await this.backend.deleteRef(repository.backendRef, refName, tip.sha);
    await this.audits.code.logSuccess("delete-branch", {
      ...(user ? auditActor(user) : {}),
      ...auditScope(repository.projectId),
      resourceType: "code",
      resourceId: repository.slug,
      description: name,
      metadata: { branch: name, sha: tip.sha },
    });
  }

  /**
   * A file's blame at a location (#Q4138), each run's commit with its
   * quests. A walk the request did not finish is handed to `code.blame`.
   */
  public async blame(
    repository: CodeRepository,
    location: Location,
    user?: UserAccountToken,
  ): Promise<Infer<typeof codeBlameSchema>> {
    const { revision, path } = await this.locate(repository, location);
    const answer = await this.blames.blame(repository, revision.sha, path);
    if (answer.kind === "not_found") {
      throw new NotFoundError(`No file ${path} at ${revision.name}.`);
    }
    if (answer.kind !== "row") {
      if (answer.kind === "indexing") await this.indexJobs.start(repository.id);
      return { revision, path, status: answer.kind, ranges: [], commits: [] };
    }
    const { row, text } = answer;
    if (row.status === "pending") await this.blameJobs.start(row.id);
    const shas = [
      ...new Set(
        row.ranges.flatMap((it) => (it.commitSha ? [it.commitSha] : [])),
      ),
    ];
    return {
      revision,
      path,
      status: row.status,
      text,
      ranges: row.ranges,
      commits: await this.decorator.decorate(
        repository,
        await this.index.many(repository.id, shas),
        user,
      ),
      stoppedAtSha: row.stoppedAtSha,
    };
  }
}
