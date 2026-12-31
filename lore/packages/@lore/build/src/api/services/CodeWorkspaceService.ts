import {
  BranchJobs,
  type CodeContextQuest,
  CodeContextRegistry,
  ProjectSecurityService,
} from "@lore/core/api";
import { $inject, type Infer } from "alepha";
import { RankService } from "alepha/api/organizations";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import type { CodeCommitRow } from "../entities/codeCommits.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import type { CodeCommitContext } from "../schemas/codeCommitContextSchema.ts";
import type { CodeCommitStat } from "../schemas/codeCommitStatSchema.ts";
import type { codeCommitSummarySchema } from "../schemas/codeCommitSummarySchema.ts";
import type { CodeDeployment } from "../schemas/codeDeploymentSchema.ts";
import type { CodeDiffStat } from "../schemas/codeDiffStatSchema.ts";
import type { codeLocationQuerySchema } from "../schemas/codeLocationQuerySchema.ts";
import type { CodePaths } from "../schemas/codePathsSchema.ts";
import type { CodeSinceTag } from "../schemas/codeSinceTagSchema.ts";
import { CodeBrowserService } from "./CodeBrowserService.ts";
import { CodeCommitDecorator } from "./CodeCommitDecorator.ts";
import { CodeCommitIndex } from "./CodeCommitIndex.ts";
import { CodeDiffService } from "./CodeDiffService.ts";
import { CodeShaCache } from "./CodeShaCache.ts";
import { GitTreeDiff } from "./GitTreeDiff.ts";

type Location = Infer<typeof codeLocationQuerySchema>;
type CommitSummary = Infer<typeof codeCommitSummarySchema>;

/**
 * What surrounds the code (#E257): every path of a revision, what it has
 * since its last tag, what a commit serves and where it runs, a revision as
 * a zip. The reads of the repository itself are `CodeBrowserService`'s.
 */
export class CodeWorkspaceService {
  /**
   * The most paths a revision lists.
   */
  public static readonly MAX_PATHS = 50_000;

  /**
   * How many recently changed files the palette opens on.
   */
  public static readonly RECENT_PATHS = 12;

  /**
   * How many tags are tried, newest first, for the one a revision comes
   * after: a tag of another branch is passed over.
   */
  public static readonly TAGS_TRIED = 20;

  protected readonly backend = $inject(GitBackend);
  protected readonly browser = $inject(CodeBrowserService);
  protected readonly index = $inject(CodeCommitIndex);
  protected readonly diffs = $inject(CodeDiffService);
  protected readonly decorator = $inject(CodeCommitDecorator);
  protected readonly context = $inject(CodeContextRegistry);
  protected readonly jobs = $inject(BranchJobs);
  protected readonly ranks = $inject(RankService);
  protected readonly security = $inject(ProjectSecurityService);

  protected readonly pathLists = new CodeShaCache<
    { paths: string[]; total: number } | undefined
  >(20);
  protected readonly diffStats = new CodeShaCache<CodeDiffStat>(50);
  protected readonly commitStats = new CodeShaCache<
    Omit<CodeCommitStat, "sha"> | undefined
  >(5_000);

  public async paths(
    repository: CodeRepository,
    location: Location,
  ): Promise<CodePaths> {
    const { revision } = await this.browser.locate(repository, location);
    const list = await this.pathLists.get(
      `${repository.backendRef} ${revision.sha}`,
      () =>
        this.backend.paths(
          repository.backendRef,
          revision.sha,
          CodeWorkspaceService.MAX_PATHS,
        ),
    );
    if (!list) throw new NotFoundError(`No commit ${revision.name}.`);
    const latest = await this.index.reachable(repository.id, revision.sha, 15);
    const changed = await this.index.pathsOf(
      repository.id,
      latest,
      CodeWorkspaceService.RECENT_PATHS * 2,
    );
    const there = new Set(list.paths);
    return {
      revision,
      paths: list.paths,
      truncated: list.total > list.paths.length,
      recent: changed
        .filter((it) => there.has(it))
        .slice(0, CodeWorkspaceService.RECENT_PATHS),
    };
  }

  /**
   * Every file two commits differ by, with its lines: by default from the
   * same list a diff is paged on, cut where it is, since the diff page draws
   * each file listed here.
   */
  public async diffStat(
    repository: CodeRepository,
    from: string | undefined,
    to: string,
    maxFiles: number = CodeDiffService.MAX_FILES,
  ): Promise<CodeDiffStat> {
    const ref = repository.backendRef;
    const key = `${ref} ${from ?? ""} ${to} ${maxFiles}`;
    return this.diffStats.get(key, async () => {
      const [result, lines] = await Promise.all([
        this.diffs.changesOf(ref, from, to, maxFiles),
        this.backend.lineStats(ref, from, to),
      ]);
      const byPath = new Map(lines.map((it) => [it.path, it]));
      const files = result.changes.map((change) => {
        // A rename is paired on the same bytes: no line changed.
        const line =
          change.kind === "renamed" ? undefined : byPath.get(change.path);
        return {
          path: change.path,
          oldPath: change.oldPath,
          kind: change.kind,
          generated: CodeDiffService.generated(change.path),
          additions: line?.additions ?? 0,
          deletions: line?.deletions ?? 0,
        };
      });
      return {
        files,
        additions: files.reduce((sum, it) => sum + it.additions, 0),
        deletions: files.reduce((sum, it) => sum + it.deletions, 0),
        partial: result.partial,
      };
    });
  }

  public async stats(
    repository: CodeRepository,
    shas: string[],
  ): Promise<CodeCommitStat[]> {
    const ref = repository.backendRef;
    const unique = [...new Set(shas)];
    let read: ReturnType<GitBackend["commitStats"]> | undefined;
    // One git process for what no earlier page read, started by the first
    // sha that misses.
    const all = () => (read ??= this.backend.commitStats(ref, unique));
    const found = await Promise.all(
      unique.map(async (sha) => {
        const key = `${ref} ${sha}`;
        const stat = await this.commitStats.get(key, async () =>
          (await all()).get(sha),
        );
        // A sha the repository lacks today may be pushed tomorrow.
        if (!stat) this.commitStats.forget(key);
        return stat ? [{ sha, ...stat }] : [];
      }),
    );
    return found.flat();
  }

  /**
   * What a revision has that its newest tag does not.
   */
  public async sinceTag(
    repository: CodeRepository,
    location: Location,
  ): Promise<CodeSinceTag> {
    const { revision } = await this.browser.locate(repository, location);
    const tags = (await this.browser.tags(repository))
      .filter((it) => it.commit)
      .sort((a, b) => b.commit!.committedAt - a.commit!.committedAt)
      .slice(0, CodeWorkspaceService.TAGS_TRIED);
    for (const tag of tags) {
      const within = await this.backend.isAncestor(
        repository.backendRef,
        tag.sha,
        revision.sha,
      );
      if (within.kind !== "ok" || !within.value) continue;
      const [count, diff] = await Promise.all([
        this.backend.revListCount(repository.backendRef, tag.sha, revision.sha),
        // Counted, not drawn: past the files a diff lists too (#Q6730).
        this.diffStat(
          repository,
          tag.sha,
          revision.sha,
          GitTreeDiff.MAX_CHANGES,
        ),
      ]);
      return { tag, commits: count.aheadBy, diff };
    }
    return {
      commits: await this.backend.countCommits(
        repository.backendRef,
        revision.sha,
      ),
    };
  }

  /**
   * What each deployed copy runs, for a reader who may see the project's
   * apps; nothing for anyone else.
   */
  public async deployments(
    repository: CodeRepository,
    user: UserAccountToken | undefined,
  ): Promise<CodeDeployment[]> {
    if (!user) return [];
    const allowed = await this.ranks.can(
      await this.security.organizationIdOf(repository.projectId),
      "app:read",
      user,
    );
    return allowed ? this.context.deployments(repository.projectId) : [];
  }

  public async commitContext(
    repository: CodeRepository,
    value: string,
    user: UserAccountToken | undefined,
  ): Promise<CodeCommitContext> {
    const commit = await this.browser.commitOf(repository, value);
    const [row] = await this.index.many(repository.id, [commit.sha]);
    const [entry] = row
      ? await this.decorator.decorate(repository, [row], user)
      : [];
    const [quests, live, tagged, neighbours, session] = await Promise.all([
      this.context.quests(
        repository.projectId,
        commit.quests.map((it) => it.number),
      ),
      this.liveOn(repository, commit.sha, user),
      this.firstTag(repository, commit.sha),
      this.neighbours(repository, commit.sha, commit.parents[0]),
      entry?.bot?.jobId ? this.jobs.outcome(entry.bot.jobId) : undefined,
    ]);
    const planned = quests.find((it) => it.release)?.release;
    return {
      quests: quests.map(({ number, title, status, objectives }) => ({
        number,
        title,
        status,
        objectives,
      })),
      bot: entry?.bot,
      session,
      verify: entry?.verify,
      live,
      release: tagged
        ? { name: tagged, tagged: true }
        : planned
          ? { name: planned.tag, tagged: false }
          : undefined,
      ...neighbours,
      sameQuest: row ? await this.sameQuest(repository, row, quests) : [],
    };
  }

  protected async liveOn(
    repository: CodeRepository,
    sha: string,
    user: UserAccountToken | undefined,
  ): Promise<CodeDeployment[]> {
    const copies = await this.deployments(repository, user);
    const holds = new Map<string, boolean>();
    for (const head of new Set(copies.map((it) => it.commitSha))) {
      const within = await this.backend.isAncestor(
        repository.backendRef,
        sha,
        head,
      );
      holds.set(head, within.kind === "ok" && within.value);
    }
    return copies.filter((it) => holds.get(it.commitSha));
  }

  /**
   * The oldest tag that holds the commit: the one it was released in.
   */
  protected async firstTag(
    repository: CodeRepository,
    sha: string,
  ): Promise<string | undefined> {
    const names = new Set(
      await this.backend.tagsContaining(repository.backendRef, sha),
    );
    if (names.size === 0) return undefined;
    return (await this.browser.tags(repository))
      .filter((it) => names.has(it.name))
      .sort(
        (a, b) =>
          (a.commit?.committedAt ?? Infinity) -
          (b.commit?.committedAt ?? Infinity),
      )[0]?.name;
  }

  /**
   * The commit after this one on the default branch, and the one before it.
   */
  protected async neighbours(
    repository: CodeRepository,
    sha: string,
    parent: string | undefined,
  ): Promise<{ newer?: CommitSummary; older?: CommitSummary }> {
    const main = await this.backend.resolve(
      repository.backendRef,
      `refs/heads/${repository.defaultBranch}`,
    );
    let next: string | undefined;
    if (main) {
      for (const child of await this.index.childrenOf(repository.id, sha)) {
        const within = await this.backend.isAncestor(
          repository.backendRef,
          child,
          main,
        );
        if (within.kind === "ok" && within.value) {
          next = child;
          break;
        }
      }
    }
    const [newer, older] = await Promise.all([
      next ? this.browser.summary(repository, next) : undefined,
      parent ? this.browser.summary(repository, parent) : undefined,
    ]);
    return { newer, older };
  }

  /**
   * The other commits of the same quests, newest first. A commit stacked by
   * the landing job is on the quest twice, as pushed and as landed: only the
   * one the default branch holds is listed.
   */
  protected async sameQuest(
    repository: CodeRepository,
    row: CodeCommitRow,
    quests: CodeContextQuest[],
  ): Promise<CommitSummary[]> {
    const shas = [...new Set(quests.flatMap((it) => it.commits))].filter(
      (it) => GitBackend.isSha(it) && it !== row.sha,
    );
    if (shas.length === 0) return [];
    const main = await this.backend.resolve(
      repository.backendRef,
      `refs/heads/${repository.defaultBranch}`,
    );
    const keyOf = (it: CodeCommitRow) => `${it.authoredAt} ${it.subject}`;
    const kept = new Map<string, CodeCommitRow>([[keyOf(row), row]]);
    for (const other of await this.index.many(
      repository.id,
      shas.slice(0, 50),
    )) {
      const known = kept.get(keyOf(other));
      if (known === row) continue;
      if (known && main) {
        const within = await this.backend.isAncestor(
          repository.backendRef,
          other.sha,
          main,
        );
        if (within.kind !== "ok" || !within.value) continue;
      }
      kept.set(keyOf(other), other);
    }
    kept.delete(keyOf(row));
    return [...kept.values()]
      .sort((a, b) => b.committedAt - a.committedAt)
      .map((it) => ({
        sha: it.sha,
        subject: it.subject,
        authorName: it.authorName,
        authorEmail: it.authorEmail,
        authoredAt: it.authoredAt,
        committedAt: it.committedAt,
        parents: it.parents,
      }));
  }

  /**
   * A revision's files as a zip, in one folder named after the repository
   * and the revision.
   */
  public async archive(
    repository: CodeRepository,
    location: Location,
  ): Promise<{ name: string; stream: ReadableStream<Uint8Array> }> {
    const { revision } = await this.browser.locate(repository, location);
    const at =
      revision.kind === "commit" ? revision.sha.slice(0, 7) : revision.name;
    const name = `${repository.slug}-${at.replace(/[^\w.-]+/g, "-")}`;
    return {
      name: `${name}.zip`,
      stream: await this.backend.archive(
        repository.backendRef,
        revision.sha,
        name,
      ),
    };
  }
}
