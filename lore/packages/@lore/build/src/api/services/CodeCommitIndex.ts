import { $inject, z } from "alepha";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider, type SQL, sql } from "alepha/orm";

import {
  GitBackend,
  type GitCommitDetail,
  type GitTreeChange,
} from "../backends/GitBackend.ts";
import { codeCommitParents } from "../entities/codeCommitParents.ts";
import {
  type CodeCommitPathRow,
  codeCommitPaths,
} from "../entities/codeCommitPaths.ts";
import { type CodeCommitRow, codeCommits } from "../entities/codeCommits.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import {
  type CodeCommitType,
  codeCommitTypeSchema,
} from "../schemas/codeCommitTypeSchema.ts";
import { CodeBots } from "./CodeBots.ts";
import { GitTreeDiff } from "./GitTreeDiff.ts";

/**
 * Whose commits a history keeps.
 */
export type CodeCommitBy = "people" | "bots";

/**
 * A version of a file with the commit that wrote it, as
 * {@link CodeCommitIndex.versions} answers it.
 */
export interface CodePathVersion extends CodeCommitPathRow {
  parents: string[];
  committedAt: number;
  /**
   * How many of the commits asked about wrote this blob at this path.
   */
  writers: number;
}

export interface CodeHistoryFilter {
  /**
   * The file, or the folder, the commits touched.
   */
  path?: string;
  by?: CodeCommitBy;
}

/**
 * Lore's commit index (#Q4132): what a repository's commits are, which
 * paths each changed, and which parents each has, in SQL, on both backends.
 *
 * ## Writing
 *
 * {@link CodeCommitIndex.walk} reads commits from some tips back through
 * EVERY parent (`GitBackend.commit`, not Artifacts' first-parent `log`),
 * stopping at a commit already indexed, at most `budget` of them. Each
 * commit writes its paths and its parent edges, then its `code_commits`
 * row: the row is the proof the commit is complete.
 *
 * What a walk leaves behind is the **frontier**, derived rather than
 * stored: a parent edge no `code_commits` row answers. The backfill job
 * (`CodeIndexJobs`) seeds from the frontier and the unindexed branch and
 * tag tips, so it resumes where any walk stopped, a push's included.
 *
 * ## Reading
 *
 * {@link CodeCommitIndex.log}: the commits reachable from a commit (a
 * recursive CTE over `code_commit_parents`, the same SQL on SQLite and on
 * Postgres), newest first, optionally only those that touched a file or a
 * folder. Reachability is what keeps a branch's history its own: a commit
 * of another branch, an orphan a force-push left, or one newer than a tag is
 * never listed.
 */
export class CodeCommitIndex {
  /**
   * The most commits a push indexes before the git route answers; a larger
   * push leaves the rest to the backfill job (#Q5677).
   */
  public static readonly PUSH_INLINE = 10;

  /**
   * The most commits one run of the backfill job indexes.
   */
  public static readonly CHUNK = 40;

  /**
   * How many commits are compared to their parents at once (#Q6650). Each
   * comparison starts a git process, and starting one holds the thread while
   * it forks: a chunk compared all at once started one per commit in the
   * same turn of the event loop, which blocked it for as long as they took
   * together.
   */
  public static readonly COMPARED_AT_ONCE = 4;

  /**
   * The most rows a log page answers.
   */
  public static readonly MAX_PAGE = 100;

  /**
   * The most entries one read of {@link CodeCommitIndex.firstTouching}
   * answers.
   */
  public static readonly ENTRIES_PAGE = 1000;

  protected static readonly EntryRow = z.object({
    name: z.string(),
    position: z.integer(),
  });

  protected static readonly PathRow = z.object({
    sha: z.string(),
    path: z.string(),
  });

  protected static readonly FrontierRow = z.object({ sha: z.string() });

  protected static readonly TypeRow = z.object({
    type: codeCommitTypeSchema,
    count: z.union([z.number(), z.string()]),
  });

  protected static readonly LogRow = codeCommits.schema.extend({
    parents: z.union([z.string(), z.array(z.string())]),
  });

  protected static readonly EdgeRow = z.object({
    sha: z.string(),
    parent: z.string(),
  });

  protected static readonly VersionRow = codeCommitPaths.schema.extend({
    parents: z.union([z.string(), z.array(z.string())]),
    committedAt: z.integer(),
    writers: z.integer(),
  });

  protected readonly log_ = $logger();
  protected readonly database = $inject(DatabaseProvider);
  protected readonly backend = $inject(GitBackend);
  protected readonly treeDiff = $inject(GitTreeDiff);
  protected readonly commits = $repository(codeCommits);
  protected readonly parents = $repository(codeCommitParents);
  protected readonly paths = $repository(codeCommitPaths);
  protected readonly activeWalks = new Map<number, Promise<unknown>>();

  /**
   * The commits reachable from `head` and not from `base` (`base..head`),
   * newest first, at most `limit`: what a compare lists, and with `base`
   * and `head` swapped, how far a branch is behind (#Q4137). Two recursive
   * walks in one statement, the same SQL on SQLite and on Postgres.
   */
  public async between(
    repositoryId: number,
    base: string,
    head: string,
    limit: number,
  ): Promise<CodeCommitRow[]> {
    const p = this.parents.table;
    const c = this.commits.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.commits.query(
      sql`WITH RECURSIVE
        rb(sha) AS (
          SELECT ${base}
          UNION
          SELECT e.${col(p.parentSha.name)} FROM ${p} AS e
          JOIN rb ON e.${col(p.sha.name)} = rb.sha
          WHERE e.${col(p.repositoryId.name)} = ${repositoryId}
        ),
        rh(sha) AS (
          SELECT ${head}
          UNION
          SELECT e.${col(p.parentSha.name)} FROM ${p} AS e
          JOIN rh ON e.${col(p.sha.name)} = rh.sha
          WHERE e.${col(p.repositoryId.name)} = ${repositoryId}
          AND e.${col(p.parentSha.name)} NOT IN (SELECT sha FROM rb)
        )
        SELECT c.* FROM ${c} AS c
        JOIN rh ON c.${col(c.sha.name)} = rh.sha
        WHERE c.${col(c.repositoryId.name)} = ${repositoryId}
        AND c.${col(c.sha.name)} NOT IN (SELECT sha FROM rb)
        ORDER BY c.${col(c.committedAt.name)} DESC, c.${col(c.sha.name)}
        LIMIT ${limit}`,
      CodeCommitIndex.LogRow,
    );
    return rows.map((row) => ({
      ...row,
      parents:
        typeof row.parents === "string"
          ? (JSON.parse(row.parents) as string[])
          : row.parents,
    }));
  }

  /**
   * Whether every commit `head` has since `base`, or every one it has without
   * a base, is indexed (#Q6833). The backfill starts from each branch and tag
   * at once, so both ends of a range are known before what is between them.
   */
  public async whole(
    repositoryId: number,
    head: string,
    base?: string,
  ): Promise<boolean> {
    const c = this.commits.table;
    return !(await this.walkMeets(
      repositoryId,
      head,
      base,
      sql`NOT EXISTS (SELECT 1 FROM ${c} AS c
        WHERE c.${sql.identifier(c.sha.name)} = rh.sha
        AND c.${sql.identifier(c.repositoryId.name)} = ${repositoryId})`,
    ));
  }

  /**
   * Whether the commits `head` has and `base` has not can be told (#Q6833).
   * Each of them is indexed, and none can be one `base` already had: either
   * every path from `head` ends at `base`, which makes them all newer, or the
   * history of `base` is read too and can be subtracted.
   */
  public async tellsApart(
    repositoryId: number,
    head: string,
    base: string,
  ): Promise<boolean> {
    if (!(await this.whole(repositoryId, head, base))) return false;
    const p = this.parents.table;
    const pastBase = await this.walkMeets(
      repositoryId,
      head,
      base,
      sql`rh.sha <> ${base} AND NOT EXISTS (SELECT 1 FROM ${p} AS r
        WHERE r.${sql.identifier(p.sha.name)} = rh.sha
        AND r.${sql.identifier(p.repositoryId.name)} = ${repositoryId})`,
    );
    return !pastBase || (await this.whole(repositoryId, base, head));
  }

  /**
   * Whether the walk from `head`, which stops at `base`, meets a commit
   * matching `where`, written on `rh.sha`.
   */
  protected async walkMeets(
    repositoryId: number,
    head: string,
    base: string | undefined,
    where: SQL,
  ): Promise<boolean> {
    const p = this.parents.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.commits.query(
      sql`WITH RECURSIVE
        rh(sha) AS (
          SELECT ${head}
          UNION
          SELECT e.${col(p.parentSha.name)} FROM ${p} AS e
          JOIN rh ON e.${col(p.sha.name)} = rh.sha
          WHERE e.${col(p.repositoryId.name)} = ${repositoryId}
          ${base ? sql`AND rh.sha <> ${base}` : sql``}
        )
        SELECT rh.sha AS sha FROM rh WHERE ${where} LIMIT 1`,
      CodeCommitIndex.FrontierRow,
    );
    return rows.length > 0;
  }

  /**
   * The rows of the commits that wrote `blobSha` at `path` (#Q4138): who
   * produced a version of a file. The `(repositoryId, path)` index answers
   * it; the blob narrows it to one row almost always.
   */
  public async producers(repositoryId: number, path: string, blobSha: string) {
    return this.paths.findMany({
      where: {
        repositoryId: { eq: repositoryId },
        path: { eq: path },
        newBlobSha: { eq: blobSha },
      },
    });
  }

  /**
   * The newest `limit` versions of `path` reachable from `from`, with the
   * commit of each (#Q6218): what a blame reads ahead of its walk. A copy of
   * a change on a branch `from` does not hold (what the landing cherry-picks
   * from) is left out.
   *
   * `writers` counts every reachable commit that wrote the same blob at that
   * path, in the answer or not.
   */
  public async versions(
    repositoryId: number,
    path: string,
    from: string,
    limit: number,
  ): Promise<CodePathVersion[]> {
    const p = this.paths.table;
    const c = this.commits.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.paths.query(
      sql`${this.history(repositoryId, from)},
        written AS (
          SELECT v.* FROM ${p} AS v
          JOIN reach ON v.${col(p.commitSha.name)} = reach.sha
          WHERE v.${col(p.repositoryId.name)} = ${repositoryId}
          AND v.${col(p.path.name)} = ${path}
          AND v.${col(p.kind.name)} <> 'deleted'
        ),
        blobs AS (
          SELECT ${col(p.newBlobSha.name)} AS blob,
            CAST(COUNT(*) AS INTEGER) AS writers
          FROM written GROUP BY ${col(p.newBlobSha.name)}
        )
        SELECT v.*, c.${col(c.parents.name)} AS ${col("parents")},
          c.${col(c.committedAt.name)} AS ${col("committedAt")},
          b.writers AS ${col("writers")}
        FROM written AS v
        JOIN blobs AS b ON b.blob = v.${col(p.newBlobSha.name)}
        JOIN ${c} AS c ON c.${col(c.sha.name)} = v.${col(p.commitSha.name)}
        WHERE c.${col(c.repositoryId.name)} = ${repositoryId}
        ORDER BY c.${col(c.committedAt.name)} DESC, c.${col(c.sha.name)}
        LIMIT ${limit}`,
      CodeCommitIndex.VersionRow,
    );
    return rows.map((row) => ({
      ...row,
      parents:
        typeof row.parents === "string"
          ? (JSON.parse(row.parents) as string[])
          : row.parents,
    }));
  }

  /**
   * The parents of every commit reachable from `from`, by sha, or undefined
   * for a history of more than `limit` parent edges.
   */
  public async ancestry(
    repositoryId: number,
    from: string,
    limit: number,
  ): Promise<Map<string, string[]> | undefined> {
    const p = this.parents.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.parents.query(
      sql`${this.history(repositoryId, from)}
        SELECT e.${col(p.sha.name)} AS sha, e.${col(p.parentSha.name)} AS parent
        FROM ${p} AS e JOIN reach ON e.${col(p.sha.name)} = reach.sha
        WHERE e.${col(p.repositoryId.name)} = ${repositoryId}
        LIMIT ${limit + 1}`,
      CodeCommitIndex.EdgeRow,
    );
    if (rows.length > limit) return undefined;
    const parents = new Map<string, string[]>();
    for (const { sha, parent } of rows) {
      const known = parents.get(sha);
      if (known) known.push(parent);
      else parents.set(sha, [parent]);
    }
    return parents;
  }

  /**
   * Whether `sha` is reachable from `from` (itself included), on the index.
   */
  public async reaches(
    repositoryId: number,
    from: string,
    sha: string,
  ): Promise<boolean> {
    if (from === sha) return true;
    const p = this.parents.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.parents.query(
      sql`WITH RECURSIVE reach(sha) AS (
          SELECT ${from}
          UNION
          SELECT e.${col(p.parentSha.name)} FROM ${p} AS e
          JOIN reach ON e.${col(p.sha.name)} = reach.sha
          WHERE e.${col(p.repositoryId.name)} = ${repositoryId}
        )
        SELECT sha FROM reach WHERE sha = ${sha} LIMIT 1`,
      CodeCommitIndex.FrontierRow,
    );
    return rows.length > 0;
  }

  /**
   * The shas of `shas` the index holds, asked 50 at a time, so a long push
   * never becomes one statement with thousands of bound values.
   */
  public async known(
    repositoryId: number,
    shas: string[],
  ): Promise<Set<string>> {
    const found = new Set<string>();
    const unique = [...new Set(shas)];
    for (let i = 0; i < unique.length; i += 50) {
      const rows = await this.commits.findMany({
        where: {
          repositoryId: { eq: repositoryId },
          sha: { inArray: unique.slice(i, i + 50) },
        },
        columns: ["sha"],
      });
      for (const row of rows) found.add(row.sha);
    }
    return found;
  }

  /**
   * One indexed commit, or undefined.
   */
  public async find(
    repositoryId: number,
    sha: string,
  ): Promise<CodeCommitRow | undefined> {
    return (
      (await this.commits.findOne({
        where: { repositoryId: { eq: repositoryId }, sha: { eq: sha } },
      })) ?? undefined
    );
  }

  /**
   * The commits the index holds whose sha starts with `prefix` (7 to 39
   * hex characters), at most two: a unique prefix resolves, two are
   * ambiguous.
   */
  public async byPrefix(
    repositoryId: number,
    prefix: string,
  ): Promise<string[]> {
    if (!/^[0-9a-f]{7,39}$/.test(prefix)) return [];
    const rows = await this.commits.findMany({
      where: {
        repositoryId: { eq: repositoryId },
        sha: { gte: prefix, lt: `${prefix}g` },
      },
      limit: 2,
    });
    return rows.map((row) => row.sha);
  }

  /**
   * Parents of indexed commits that are not indexed themselves: where the
   * last walk stopped.
   */
  public async frontier(repositoryId: number, limit = 100): Promise<string[]> {
    const p = this.parents.table;
    const c = this.commits.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.parents.query(
      sql`SELECT DISTINCT ${col(p.parentSha.name)} AS sha FROM ${p}
        WHERE ${col(p.repositoryId.name)} = ${repositoryId}
        AND NOT EXISTS (
          SELECT 1 FROM ${c} AS x
          WHERE x.${col(c.repositoryId.name)} = ${repositoryId}
          AND x.${col(c.sha.name)} = ${p}.${col(p.parentSha.name)}
        )
        LIMIT ${limit}`,
      CodeCommitIndex.FrontierRow,
    );
    return rows.map((row) => row.sha);
  }

  /**
   * Index the commits reachable from `seeds` that the index lacks, at most
   * `budget` of them, newest-discovered first. Answers how many it wrote
   * and whether any are left (the frontier, or a seed it did not reach).
   *
   * Serialized per repository in-process so concurrent walks (e.g. a push
   * beside the backfill job) never observe each other's mid-chain commits
   * and return early with an unindexed tail (#Q5669).
   */
  public async walk(
    repository: CodeRepository,
    seeds: string[],
    budget: number,
  ): Promise<{ indexed: number; remaining: boolean }> {
    const previous = this.activeWalks.get(repository.id) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = previous.catch(() => undefined).then(() => gate);
    this.activeWalks.set(repository.id, next);
    await previous.catch(() => undefined);
    try {
      return await this.runWalk(repository, seeds, budget);
    } finally {
      release();
      if (this.activeWalks.get(repository.id) === next) {
        this.activeWalks.delete(repository.id);
      }
    }
  }

  protected async runWalk(
    repository: CodeRepository,
    seeds: string[],
    budget: number,
  ): Promise<{ indexed: number; remaining: boolean }> {
    const ref = repository.backendRef;
    const details = new Map<string, GitCommitDetail>();
    const read = async (sha: string) => {
      const known = details.get(sha);
      if (known) return known;
      const detail = await this.backend.commit(ref, sha);
      if (detail) {
        if (details.size > 500) details.clear();
        details.set(sha, detail);
      }
      return detail;
    };

    const unique = [...new Set(seeds.filter((sha) => GitBackend.isSha(sha)))];
    const indexedAlready = await this.known(repository.id, unique);
    const queue = unique.filter((sha) => !indexedAlready.has(sha));
    const seen = new Set<string>(indexedAlready);
    const collected: GitCommitDetail[] = [];

    // Two at first: a push of one commit reads its parent anyway, to compare
    // their trees.
    let step = 2;
    while (queue.length > 0 && collected.length < budget) {
      // Ahead in git alone, as if nothing were indexed, then the index is
      // asked once about every parent met (#Q6696). Asked generation by
      // generation, a linear push cost one read of the index per commit.
      const ahead = new Map<string, GitCommitDetail | undefined>();
      const pending = [...queue];
      let left = Math.min(step, budget - collected.length);
      while (pending.length > 0 && left > 0) {
        const sha = pending.shift()!;
        if (seen.has(sha) || ahead.has(sha)) continue;
        const detail = await read(sha);
        ahead.set(sha, detail);
        if (!detail) continue;
        left -= 1;
        pending.push(...detail.parents);
      }
      const parents = [...ahead.values()]
        .flatMap((detail) => detail?.parents ?? [])
        .filter((sha) => !seen.has(sha));
      for (const sha of await this.known(repository.id, parents)) seen.add(sha);

      // Then the walk itself, over what was read: it never goes past an
      // indexed commit, and one not read yet waits for the next round.
      while (queue.length > 0 && collected.length < budget) {
        const sha = queue[0]!;
        if (!seen.has(sha) && !ahead.has(sha)) break;
        queue.shift();
        if (seen.has(sha)) continue;
        seen.add(sha);
        const detail = ahead.get(sha);
        if (!detail) continue;
        collected.push(detail);
        queue.push(...detail.parents.filter((parent) => !seen.has(parent)));
      }
      step *= 2;
    }

    const indexed =
      collected.length > 0
        ? await this.writeBatch(repository, collected, read)
        : 0;
    const remaining =
      queue.some((sha) => !seen.has(sha)) ||
      (await this.frontier(repository.id, 1)).length > 0;
    return { indexed, remaining };
  }

  /**
   * Writes a batch of commits (paths, parent edges, and `code_commits` rows)
   * in a single transaction (#Q5677). Falls back to per-commit writes on a
   * cross-replica unique-constraint race.
   */
  protected async writeBatch(
    repository: CodeRepository,
    batch: GitCommitDetail[],
    read: (sha: string) => Promise<GitCommitDetail | undefined>,
  ): Promise<number> {
    const prepared = await this.prepare(repository, batch, read);
    const shas = prepared.map((entry) => entry.detail.sha);
    try {
      let written = 0;
      await this.database.transactional(async () => {
        const already = await this.known(repository.id, shas);
        const toWrite = prepared.filter(
          (entry) => !already.has(entry.detail.sha),
        );
        if (toWrite.length === 0) return;

        const writeShas = toWrite.map((entry) => entry.detail.sha);
        await this.paths.deleteMany({
          repositoryId: { eq: repository.id },
          commitSha: { inArray: writeShas },
        });
        const pathRows = toWrite.flatMap(({ detail, changes }) =>
          changes.map((change) => ({
            repositoryId: repository.id,
            commitSha: detail.sha,
            path: change.path,
            oldPath: change.oldPath,
            kind: change.kind,
            oldBlobSha: change.oldBlobSha,
            newBlobSha: change.newBlobSha,
          })),
        );
        // Whole: `createMany` batches by itself, to what the driver binds.
        await this.paths.createMany(pathRows);

        await this.parents.deleteMany({
          repositoryId: { eq: repository.id },
          sha: { inArray: writeShas },
        });
        const parentRows = toWrite.flatMap(({ detail }) =>
          detail.parents.map((parentSha, position) => ({
            repositoryId: repository.id,
            sha: detail.sha,
            parentSha,
            position,
          })),
        );
        await this.parents.createMany(parentRows);

        await this.commits.createMany(
          toWrite.map(({ detail }) => ({
            repositoryId: repository.id,
            sha: detail.sha,
            firstParent: detail.parents[0],
            parents: detail.parents,
            treeSha: detail.treeSha,
            authorName: detail.author.name,
            authorEmail: detail.author.email,
            authoredAt: detail.author.at,
            committerName: detail.committer.name,
            committerEmail: detail.committer.email,
            committedAt: detail.committer.at,
            subject: detail.subject,
            body: detail.body,
          })),
        );
        written = toWrite.length;
      });
      return written;
    } catch {
      let written = 0;
      for (const entry of prepared) {
        await this.write(repository, entry.detail, read);
        written += 1;
      }
      return written;
    }
  }

  /**
   * The paths each commit of `batch` changed, in its order,
   * {@link COMPARED_AT_ONCE} commits at a time and with a turn of the event
   * loop between two: a commit equal to its parent brings no wait of its own.
   * One that fails stops the others from starting another commit.
   */
  protected async prepare(
    repository: CodeRepository,
    batch: GitCommitDetail[],
    read: (sha: string) => Promise<GitCommitDetail | undefined>,
  ): Promise<Array<{ detail: GitCommitDetail; changes: GitTreeChange[] }>> {
    const changes: GitTreeChange[][] = [];
    let next = 0;
    const worker = async () => {
      while (next < batch.length) {
        const i = next++;
        try {
          changes[i] = await this.changesFor(repository, batch[i]!, read);
        } catch (error) {
          next = batch.length;
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    };
    await Promise.all(
      Array.from({ length: CodeCommitIndex.COMPARED_AT_ONCE }, () => worker()),
    );
    return batch.map((detail, i) => ({ detail, changes: changes[i]! }));
  }

  protected async changesFor(
    repository: CodeRepository,
    detail: GitCommitDetail,
    read: (sha: string) => Promise<GitCommitDetail | undefined>,
  ) {
    const ref = repository.backendRef;
    const first = detail.parents[0] ? await read(detail.parents[0]) : undefined;
    const main = await this.treeDiff.diff(ref, first?.treeSha, detail.treeSha);
    let changes = main.changes;
    // A merge keeps the paths it changed against every parent.
    for (const parentSha of detail.parents.slice(1)) {
      const parent = await read(parentSha);
      const other = await this.treeDiff.diff(
        ref,
        parent?.treeSha,
        detail.treeSha,
      );
      const touched = new Set(other.changes.map((change) => change.path));
      changes = changes.filter((change) => touched.has(change.path));
    }
    if (main.partial) {
      this.log_.warn("A commit's paths were cut at the tree diff's cap", {
        repository: repository.id,
        sha: detail.sha,
      });
    }
    return changes;
  }

  /**
   * One commit's rows: its paths and edges first, its `code_commits` row
   * last. Rewriting a commit replaces its paths and edges, so a commit a
   * crash left half-written is whole after the next walk.
   */
  protected async write(
    repository: CodeRepository,
    detail: GitCommitDetail,
    read: (sha: string) => Promise<GitCommitDetail | undefined>,
  ): Promise<void> {
    const changes = await this.changesFor(repository, detail, read);

    const where = {
      repositoryId: { eq: repository.id },
      commitSha: { eq: detail.sha },
    };
    // Write paths, parent edges, and commit row atomically (#E217). Any
    // unique-constraint race with a concurrent walk is caught OUTSIDE the
    // transaction so Postgres never enters an aborted 25P02 state.
    try {
      await this.database.transactional(async () => {
        if (await this.find(repository.id, detail.sha)) return;
        await this.paths.deleteMany(where);
        if (changes.length > 0) {
          await this.paths.createMany(
            changes.map((change) => ({
              repositoryId: repository.id,
              commitSha: detail.sha,
              path: change.path,
              oldPath: change.oldPath,
              kind: change.kind,
              oldBlobSha: change.oldBlobSha,
              newBlobSha: change.newBlobSha,
            })),
          );
        }
        await this.parents.deleteMany({
          repositoryId: { eq: repository.id },
          sha: { eq: detail.sha },
        });
        if (detail.parents.length > 0) {
          await this.parents.createMany(
            detail.parents.map((parentSha, position) => ({
              repositoryId: repository.id,
              sha: detail.sha,
              parentSha,
              position,
            })),
          );
        }
        await this.commits.create({
          repositoryId: repository.id,
          sha: detail.sha,
          firstParent: detail.parents[0],
          parents: detail.parents,
          treeSha: detail.treeSha,
          authorName: detail.author.name,
          authorEmail: detail.author.email,
          authoredAt: detail.author.at,
          committerName: detail.committer.name,
          committerEmail: detail.committer.email,
          committedAt: detail.committer.at,
          subject: detail.subject,
          body: detail.body,
        });
      });
    } catch (error) {
      // Another walk (a push beside the backfill) wrote it first.
      if (!(await this.find(repository.id, detail.sha))) throw error;
    }
  }

  /**
   * The commits reachable from `tip`, newest first, `limit` from `offset`,
   * optionally only those that touched `path`: the file itself, anything
   * under it when it is a folder, or a rename away from it; `by` keeps the
   * people's or the bots' (`CodeBots`), `type` one kind of change (`feat`,
   * `fix`...), read from the subject.
   */
  public async log(
    repositoryId: number,
    tip: string,
    options: CodeHistoryFilter & {
      offset?: number;
      limit?: number;
      type?: string;
    } = {},
  ): Promise<{ commits: CodeCommitRow[]; more: boolean }> {
    const limit = Math.min(
      Math.max(options.limit ?? 30, 1),
      CodeCommitIndex.MAX_PAGE,
    );
    const offset = Math.max(options.offset ?? 0, 0);
    const c = this.commits.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.commits.query(
      sql`${this.history(repositoryId, tip)}
        SELECT c.* FROM ${c} AS c
        JOIN reach ON c.${col(c.sha.name)} = reach.sha
        WHERE c.${col(c.repositoryId.name)} = ${repositoryId}
        ${this.narrowed(repositoryId, options)}
        ORDER BY c.${col(c.committedAt.name)} DESC, c.${col(c.sha.name)}
        LIMIT ${limit + 1} OFFSET ${offset}`,
      CodeCommitIndex.LogRow,
    );
    // A raw read hands the JSON column back as text on SQLite.
    const commits = rows.slice(0, limit).map((row) => ({
      ...row,
      parents:
        typeof row.parents === "string"
          ? (JSON.parse(row.parents) as string[])
          : row.parents,
    }));
    return { commits, more: rows.length > limit };
  }

  /**
   * `reach`, every sha reachable from `tip`, for the query that follows.
   */
  protected history(repositoryId: number, tip: string): SQL {
    const p = this.parents.table;
    const col = (name: string) => sql.identifier(name);
    return sql`WITH RECURSIVE reach(sha) AS (
          SELECT ${tip}
          UNION
          SELECT e.${col(p.parentSha.name)} FROM ${p} AS e
          JOIN reach ON e.${col(p.sha.name)} = reach.sha
          WHERE e.${col(p.repositoryId.name)} = ${repositoryId}
        )`;
  }

  /**
   * What narrows a history of commits `c`, as `AND` clauses.
   */
  protected narrowed(
    repositoryId: number,
    options: CodeHistoryFilter & { type?: string },
  ): SQL {
    const c = this.commits.table;
    const x = this.paths.table;
    const col = (name: string) => sql.identifier(name);
    const path = options.path?.replace(/^\/+|\/+$/g, "");
    const dirPrefix = path ? `${path}/` : undefined;
    // Use `substr` rather than `>= 'dir/' AND < 'dir0'`: ASCII range bounds
    // break under Postgres UTF-8 collations where punctuation is ignored on
    // the primary pass (`'dir/a'` sorts after `'dir0'`).
    const touched = path
      ? sql`AND EXISTS (
          SELECT 1 FROM ${x} AS t
          WHERE t.${col(x.repositoryId.name)} = ${repositoryId}
          AND t.${col(x.commitSha.name)} = c.${col(c.sha.name)}
          AND (
            t.${col(x.path.name)} = ${path}
            OR substr(t.${col(x.path.name)}, 1, ${dirPrefix!.length}) = ${dirPrefix!}
            OR t.${col(x.oldPath.name)} = ${path}
          )
        )`
      : sql``;
    const name = sql`lower(c.${col(c.authorName.name)})`;
    const email = sql`lower(c.${col(c.authorEmail.name)})`;
    const bot = sql`(${sql.join(
      [
        ...CodeBots.NAMES.map((it) => sql`${name} LIKE ${it}`),
        ...CodeBots.EMAILS.map((it) => sql`${email} LIKE ${it}`),
      ],
      sql` OR `,
    )})`;
    const written =
      options.by === "bots"
        ? sql`AND ${bot}`
        : options.by === "people"
          ? sql`AND NOT ${bot}`
          : sql``;
    const subject = sql`lower(c.${col(c.subject.name)})`;
    const type = options.type?.toLowerCase();
    const typed =
      type && /^[a-z]+$/.test(type)
        ? sql`AND ${this.claims(subject, type)}`
        : sql``;
    return sql`${touched} ${written} ${typed}`;
  }

  /**
   * How many commits reachable from `tip` claim each kind of change, the
   * most frequent first; a kind nobody used is left out.
   */
  public async types(
    repositoryId: number,
    tip: string,
    options: CodeHistoryFilter = {},
  ): Promise<{ type: CodeCommitType; count: number }[]> {
    const c = this.commits.table;
    const col = (name: string) => sql.identifier(name);
    const subject = sql`lower(c.${col(c.subject.name)})`;
    const kinds = codeCommitTypeSchema.options;
    const rows = await this.commits.query(
      sql`${this.history(repositoryId, tip)},
        kinds(kind) AS (
          SELECT CASE ${sql.join(
            kinds.map((it) => sql`WHEN ${this.claims(subject, it)} THEN ${it}`),
            sql` `,
          )} ELSE '' END
          FROM ${c} AS c
          JOIN reach ON c.${col(c.sha.name)} = reach.sha
          WHERE c.${col(c.repositoryId.name)} = ${repositoryId}
          ${this.narrowed(repositoryId, options)}
        )
        SELECT kind AS type, count(*) AS count FROM kinds
        WHERE kind <> '' GROUP BY kind`,
      CodeCommitIndex.TypeRow,
    );
    return rows
      .map((row) => ({ type: row.type, count: Number(row.count) }))
      .sort(
        (a, b) =>
          b.count - a.count || kinds.indexOf(a.type) - kinds.indexOf(b.type),
      );
  }

  /**
   * `feat: `, `feat(scope): ` or `feat!: ` at the start of a subject.
   */
  protected claims(subject: SQL, type: string): SQL {
    return sql`(${subject} LIKE ${`${type}:%`} OR ${subject} LIKE ${`${type}(%`} OR ${subject} LIKE ${`${type}!:%`})`;
  }

  /**
   * The shas reachable from `tip`, newest first, at most `limit`: what a
   * walk over history in date order reads (a tree's last commits, blame).
   */
  public async reachable(
    repositoryId: number,
    tip: string,
    limit: number,
  ): Promise<string[]> {
    const p = this.parents.table;
    const c = this.commits.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.parents.query(
      sql`WITH RECURSIVE reach(sha) AS (
          SELECT ${tip}
          UNION
          SELECT e.${col(p.parentSha.name)} FROM ${p} AS e
          JOIN reach ON e.${col(p.sha.name)} = reach.sha
          WHERE e.${col(p.repositoryId.name)} = ${repositoryId}
        )
        SELECT c.${col(c.sha.name)} AS sha FROM ${c} AS c
        JOIN reach ON c.${col(c.sha.name)} = reach.sha
        WHERE c.${col(c.repositoryId.name)} = ${repositoryId}
        ORDER BY c.${col(c.committedAt.name)} DESC, c.${col(c.sha.name)}
        LIMIT ${limit}`,
      CodeCommitIndex.FrontierRow,
    );
    return rows.map((row) => row.sha);
  }

  /**
   * Of `commits`, those the history of `tip` holds under another sha: the
   * same author, author date and subject, which a cherry-pick keeps. It is
   * how a branch the landing job stacked is known to have landed, whose own
   * commits never reach the default branch.
   */
  public async landedAs(
    repositoryId: number,
    tip: string,
    commits: CodeCommitRow[],
  ): Promise<Set<string>> {
    const landed = new Set<string>();
    const dates = [...new Set(commits.map((it) => it.authoredAt))];
    if (dates.length === 0) return landed;
    const p = this.parents.table;
    const c = this.commits.table;
    const col = (name: string) => sql.identifier(name);
    const keyOf = (it: {
      authorEmail: string;
      authoredAt: number;
      subject: string;
    }) => `${it.authoredAt} ${it.authorEmail} ${it.subject}`;
    const known = new Set<string>();
    for (let i = 0; i < dates.length; i += 400) {
      const rows = await this.commits.query(
        sql`WITH RECURSIVE reach(sha) AS (
            SELECT ${tip}
            UNION
            SELECT e.${col(p.parentSha.name)} FROM ${p} AS e
            JOIN reach ON e.${col(p.sha.name)} = reach.sha
            WHERE e.${col(p.repositoryId.name)} = ${repositoryId}
          )
          SELECT c.* FROM ${c} AS c
          JOIN reach ON c.${col(c.sha.name)} = reach.sha
          WHERE c.${col(c.repositoryId.name)} = ${repositoryId}
          AND c.${col(c.authoredAt.name)} IN (${sql.join(
            dates.slice(i, i + 400).map((it) => sql`${it}`),
            sql`, `,
          )})`,
        CodeCommitIndex.LogRow,
      );
      for (const row of rows) known.add(keyOf(row));
    }
    for (const commit of commits) {
      if (known.has(keyOf(commit))) landed.add(commit.sha);
    }
    return landed;
  }

  /**
   * The commits whose parent is `sha`: what came next.
   */
  public async childrenOf(
    repositoryId: number,
    sha: string,
  ): Promise<string[]> {
    const rows = await this.parents.findMany({
      where: {
        repositoryId: { eq: repositoryId },
        parentSha: { eq: sha },
      },
      columns: ["sha"],
      limit: 50,
    });
    return rows.map((it) => it.sha);
  }

  /**
   * The paths the latest of `shas` (newest first) changed, deletions left
   * out, each once, at most `limit`. One query for them all (#Q6649), which
   * answers the first `limit` paths of each commit however many it changed.
   */
  public async pathsOf(
    repositoryId: number,
    shas: string[],
    limit: number,
  ): Promise<string[]> {
    if (shas.length === 0) return [];
    const x = this.paths.table;
    const col = (name: string) => sql.identifier(name);
    const rows = await this.paths.query(
      sql`SELECT sha, path FROM (
          SELECT t.${col(x.commitSha.name)} AS sha, t.${col(x.path.name)} AS path,
            row_number() OVER (
              PARTITION BY t.${col(x.commitSha.name)}
              ORDER BY t.${col(x.path.name)}
            ) AS position
          FROM ${x} AS t
          WHERE t.${col(x.repositoryId.name)} = ${repositoryId}
          AND t.${col(x.commitSha.name)} IN (${sql.join(
            shas.map((sha) => sql`${sha}`),
            sql`, `,
          )})
          AND t.${col(x.kind.name)} <> 'deleted'
        ) AS ranked
        WHERE position <= ${limit} ORDER BY sha, position`,
      CodeCommitIndex.PathRow,
    );
    const changed = new Map<string, string[]>();
    for (const row of rows) {
      changed.set(row.sha, [...(changed.get(row.sha) ?? []), row.path]);
    }
    const found = new Set(shas.flatMap((sha) => changed.get(sha) ?? []));
    return [...found].slice(0, limit);
  }

  /**
   * For each entry directly under `prefix` (the root without one), the first
   * of `shas` that touched it or anything under it, a rename away included:
   * the entry's name to that sha. The database picks one row per entry
   * (#Q5955): the paths of a few large commits run to thousands.
   */
  public async firstTouching(
    repositoryId: number,
    shas: string[],
    prefix?: string,
  ): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    if (shas.length === 0) return found;
    const x = this.paths.table;
    const col = (name: string) => sql.identifier(name);
    const dirPrefix = prefix ? `${prefix}/` : "";
    // Characters, as SQL counts them, not UTF-16 units.
    const length = Array.from(dirPrefix).length;
    const slash =
      this.paths.provider.dialect === "postgresql"
        ? sql`strpos(rest, '/')`
        : sql`instr(rest, '/')`;
    // `substr` rather than a range or a `LIKE`: exact, and case-sensitive on
    // both databases (see `log`).
    const under = (path: { name: string }) => sql`
      SELECT t.${col(x.commitSha.name)} AS sha,
        substr(t.${col(path.name)}, ${sql.raw(String(length + 1))}) AS rest
      FROM ${x} AS t
      WHERE t.${col(x.repositoryId.name)} = ${repositoryId}
      AND t.${col(x.commitSha.name)} IN (${sql.join(
        shas.map((sha) => sql`${sha}`),
        sql`, `,
      )})
      AND t.${col(path.name)} IS NOT NULL
      AND substr(t.${col(path.name)}, 1, ${sql.raw(String(length))}) = ${dirPrefix}`;
    const rank = sql.join(
      shas.map((sha, i) => sql`WHEN ${sha} THEN ${sql.raw(String(i))}`),
      sql` `,
    );
    const page = CodeCommitIndex.ENTRIES_PAGE;
    for (let offset = 0; ; offset += page) {
      const rows = await this.paths.query(
        sql`WITH touched AS (${under(x.path)} UNION ALL ${under(x.oldPath)}),
          entries AS (
            SELECT sha,
              CASE WHEN ${slash} = 0 THEN rest
                ELSE substr(rest, 1, ${slash} - 1) END AS name
            FROM touched
          )
          SELECT name, MIN(CASE sha ${rank} END) AS position
          FROM entries GROUP BY name
          ORDER BY name LIMIT ${page} OFFSET ${offset}`,
        CodeCommitIndex.EntryRow,
      );
      for (const row of rows) found.set(row.name, shas[row.position]!);
      if (rows.length < page) return found;
    }
  }

  /**
   * The rows of `shas`, 50 at a time.
   */
  public async many(
    repositoryId: number,
    shas: string[],
  ): Promise<CodeCommitRow[]> {
    const rows: CodeCommitRow[] = [];
    const unique = [...new Set(shas)];
    for (let i = 0; i < unique.length; i += 50) {
      rows.push(
        ...(await this.commits.findMany({
          where: {
            repositoryId: { eq: repositoryId },
            sha: { inArray: unique.slice(i, i + 50) },
          },
        })),
      );
    }
    return rows;
  }

  /**
   * Every index row of a repository, gone: before its `code_repositories`
   * row, whose foreign keys restrict.
   */
  public async deleteFor(repositoryId: number): Promise<void> {
    const where = { repositoryId: { eq: repositoryId } };
    await this.database.transactional(async () => {
      await this.paths.deleteMany(where);
      await this.parents.deleteMany(where);
      await this.commits.deleteMany(where);
    });
  }
}
