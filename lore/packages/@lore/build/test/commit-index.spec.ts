import {
  AlephaError,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { $repository } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import { afterEach, describe, it } from "vitest";

import {
  CodeCommitIndex,
  CodeIndexJobs,
  codeCommitParents,
  codeCommitPaths,
  codeCommits,
  GitRepositoryService,
  type GitTreeCache,
  GitTreeDiff,
  type GitTreeEntry,
  LocalGitBackend,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

/**
 * The commit index (#Q4132) on `LocalGitBackend`: a history with a root
 * commit, a rename, a side branch merged back, and a branch of its own,
 * indexed by a walk and by the backfill's chunks, read back by `log`.
 */
class Tables {
  commits = $repository(codeCommits);
  paths = $repository(codeCommitPaths);
  parents = $repository(codeCommitParents);
}

/**
 * Counts the reads of each tree, and fails the first read of `failing`.
 */
class CountingTrees extends LocalGitBackend {
  public readonly reads = new Map<string, number>();
  public failing?: string;

  /**
   * The most reads started in one turn of the event loop.
   */
  public burst = 0;
  protected turn = 0;

  public override async readTree(
    ref: string,
    treeSha: string,
  ): Promise<GitTreeEntry[] | undefined> {
    if (this.turn === 0) setImmediate(() => (this.turn = 0));
    this.turn += 1;
    this.burst = Math.max(this.burst, this.turn);
    this.reads.set(treeSha, (this.reads.get(treeSha) ?? 0) + 1);
    if (this.failing === treeSha) {
      this.failing = undefined;
      throw new AlephaError("the read failed");
    }
    return super.readTree(ref, treeSha);
  }
}

/**
 * No cron ticks by the clock. A test running at minute 23 met the hourly
 * `code.index-sweep`, which starts the backfill of a history the test is
 * indexing itself, and counted one chunk less (#Q6412).
 */
class NoCrons extends CronProvider {
  protected override run(): void {}
}

const boot = (options: Parameters<typeof bootCodeRepo>[0] = {}) =>
  bootCodeRepo({
    ...options,
    providers: [
      { provide: CronProvider, use: NoCrons },
      ...(options.providers ?? []),
    ],
  });

const history = (ctx: CodeRepoContext) => {
  const h = ctx.history;
  const c1 = h.commit("root", {
    "a.txt": "a1\n",
    "dir/b.txt": "b\n",
    "dir/sub/c.txt": "c1\n",
  });
  const c2 = h.commit("edit a", { "a.txt": "a2\n" });
  h.checkout("-b", "feat/side");
  const d1 = h.commit("side work", {
    "side.txt": "side\n",
    "dir/sub/c.txt": "c2\n",
  });
  h.checkout("main");
  h.git("mv", "dir/b.txt", "dir/renamed.txt");
  const c3 = h.commit("rename b");
  const c4 = h.commit("edit a again", { "a.txt": "a3\n" });
  const m = h.merge("feat/side", "merge side");
  h.checkout("-b", "other", c1);
  const o1 = h.commit("other work", { "other.txt": "o\n" });
  h.checkout("main");
  h.git("tag", "-a", "v1", "-m", "v1", c2);
  h.push();
  return { c1, c2, c3, c4, d1, m, o1 };
};

describe("commit index", () => {
  let ctx: CodeRepoContext;

  afterEach(async () => {
    await ctx?.stop();
  });

  const shas = (rows: Array<{ sha: string }>) => rows.map((row) => row.sha);

  it("indexes every parent, and reads a branch's history and a path's from SQL", async ({
    expect,
  }) => {
    ctx = await boot({ probes: [Tables] });
    const s = history(ctx);
    const index = ctx.alepha.inject(CodeCommitIndex);
    const tables = ctx.alepha.inject(Tables);

    const walked = await index.walk(ctx.repository, [s.m, s.o1], 100);
    expect(walked).toEqual({ indexed: 7, remaining: false });

    const id = ctx.repository.id;
    // Newest first, the side branch's commit included, no other branch's.
    expect(shas((await index.log(id, s.m)).commits)).toEqual([
      s.m,
      s.c4,
      s.c3,
      s.d1,
      s.c2,
      s.c1,
    ]);
    // A branch's own history only: no commit of main leaks in.
    expect(shas((await index.log(id, s.o1)).commits)).toEqual([s.o1, s.c1]);
    // A tag's history stops at the tag.
    expect(shas((await index.log(id, s.c2)).commits)).toEqual([s.c2, s.c1]);

    // A file, a folder (an indexed range, not a LIKE), and a renamed file.
    expect(shas((await index.log(id, s.m, { path: "a.txt" })).commits)).toEqual(
      [s.c4, s.c2, s.c1],
    );
    expect(shas((await index.log(id, s.m, { path: "dir" })).commits)).toEqual([
      s.c3,
      s.d1,
      s.c1,
    ]);
    expect(
      shas((await index.log(id, s.m, { path: "dir/b.txt" })).commits),
    ).toEqual([s.c3, s.c1]);
    // The merge brought c.txt from its second parent unchanged: not its own.
    expect(
      shas((await index.log(id, s.m, { path: "dir/sub/c.txt" })).commits),
    ).toEqual([s.d1, s.c1]);
    // `dir` is not `dir2`: the range stops at the folder.
    expect((await index.log(id, s.m, { path: "di" })).commits).toEqual([]);

    // Paginated.
    const first = await index.log(id, s.m, { limit: 4 });
    const second = await index.log(id, s.m, { limit: 4, offset: 4 });
    expect(first.more).toBe(true);
    expect(second.more).toBe(false);
    expect([...shas(first.commits), ...shas(second.commits)]).toHaveLength(6);

    // The rows: a root commit adds everything, a rename pairs its blob, a
    // merge has its two parents as edges.
    const rootPaths = await tables.paths.findMany({
      where: { repositoryId: { eq: id }, commitSha: { eq: s.c1 } },
      orderBy: "path",
    });
    expect(rootPaths.map((row) => [row.path, row.kind])).toEqual([
      ["a.txt", "added"],
      ["dir/b.txt", "added"],
      ["dir/sub/c.txt", "added"],
    ]);
    const renamed = await tables.paths.findMany({
      where: { repositoryId: { eq: id }, commitSha: { eq: s.c3 } },
    });
    expect(renamed).toMatchObject([
      { path: "dir/renamed.txt", oldPath: "dir/b.txt", kind: "renamed" },
    ]);
    const merge = await index.find(id, s.m);
    expect(merge).toMatchObject({
      firstParent: s.c4,
      parents: [s.c4, s.d1],
      subject: "merge side",
      authorEmail: "ada@example.com",
    });
    expect(
      (
        await tables.parents.findMany({
          where: { repositoryId: { eq: id }, sha: { eq: s.m } },
          orderBy: "position",
        })
      ).map((row) => row.parentSha),
    ).toEqual([s.c4, s.d1]);
    expect(await index.byPrefix(id, s.c3.slice(0, 9))).toEqual([s.c3]);
  });

  it("re-indexes idempotently, and a half-written commit comes back from the frontier", async ({
    expect,
  }) => {
    ctx = await boot({ probes: [Tables] });
    const s = history(ctx);
    const index = ctx.alepha.inject(CodeCommitIndex);
    const tables = ctx.alepha.inject(Tables);
    const id = ctx.repository.id;
    await index.walk(ctx.repository, [s.m, s.o1], 100);
    const before = await tables.paths.count({ repositoryId: { eq: id } });

    expect(await index.walk(ctx.repository, [s.m, s.o1], 100)).toEqual({
      indexed: 0,
      remaining: false,
    });

    // A crash between a commit's paths and its row: the row is missing.
    await tables.commits.deleteMany({
      repositoryId: { eq: id },
      sha: { eq: s.c3 },
    });
    expect(await index.frontier(id)).toEqual([s.c3]);
    expect(
      await index.walk(ctx.repository, await index.frontier(id), 10),
    ).toEqual({ indexed: 1, remaining: false });
    expect(await tables.paths.count({ repositoryId: { eq: id } })).toBe(before);
  });

  it("backfills in chunks that resume from the frontier, the tags' history included", async ({
    expect,
  }) => {
    ctx = await boot({ probes: [Tables] });
    const s = history(ctx);
    const jobs = ctx.alepha.inject(CodeIndexJobs);
    const index = ctx.alepha.inject(CodeCommitIndex);
    const id = ctx.repository.id;
    expect(await jobs.behind(ctx.repository)).toBe(true);

    // Two commits a run: the walk stops, the frontier says where.
    const realChunk = CodeCommitIndex.CHUNK;
    (CodeCommitIndex as { CHUNK: number }).CHUNK = 2;
    try {
      let runs = 0;
      for (;;) {
        runs += 1;
        const result = await jobs.chunk(ctx.repository);
        if (!result.remaining) break;
        expect(runs).toBeLessThan(10);
      }
      expect(runs).toBe(4);
    } finally {
      (CodeCommitIndex as { CHUNK: number }).CHUNK = realChunk;
    }
    expect(await jobs.behind(ctx.repository)).toBe(false);
    expect((await index.log(id, s.m)).commits).toHaveLength(6);
    expect((await index.log(id, s.o1)).commits).toHaveLength(2);
  });

  it("deletes the index with its repository", async ({ expect }) => {
    ctx = await boot({ probes: [Tables] });
    const s = history(ctx);
    const index = ctx.alepha.inject(CodeCommitIndex);
    const tables = ctx.alepha.inject(Tables);
    await index.walk(ctx.repository, [s.m], 100);

    await ctx.alepha.inject(GitRepositoryService).deleteAll(ctx.projectId);

    const where = { repositoryId: { eq: ctx.repository.id } };
    expect(await tables.commits.count(where)).toBe(0);
    expect(await tables.paths.count(where)).toBe(0);
    expect(await tables.parents.count(where)).toBe(0);
  });

  it("handles a wide commit and a long known() list in batches", async ({
    expect,
  }) => {
    ctx = await boot({ probes: [Tables] });
    const files: Record<string, string> = {};
    for (let i = 0; i < 60; i++) files[`f/${i}.txt`] = `${i}\n`;
    const tip = ctx.history.commit("wide", files);
    ctx.history.push();
    const index = ctx.alepha.inject(CodeCommitIndex);

    expect(await index.walk(ctx.repository, [tip], 10)).toEqual({
      indexed: 1,
      remaining: false,
    });
    const many = Array.from({ length: 150 }, (_, i) =>
      i.toString(16).padStart(40, "0"),
    );
    expect((await index.known(ctx.repository.id, [...many, tip])).size).toBe(1);
    expect(
      (await index.log(ctx.repository.id, tip, { path: "f" })).commits,
    ).toHaveLength(1);
  });

  it("indexes a chunk of a linear history with thousands of paths, repeating no query past its limit (#Q5940)", async ({
    expect,
  }) => {
    ctx = await boot({
      providers: [{ provide: LocalGitBackend, use: CountingTrees }],
      probes: [Tables, RuntimeViolationRecorder],
    });
    const shas = ctx.history.commits(
      Array.from({ length: CodeCommitIndex.CHUNK }, (_, i) => ({
        message: `commit ${i}`,
        files: Object.fromEntries(
          Array.from({ length: 60 }, (_, j) => [
            `d/${i}-${j}.txt`,
            `${i} ${j}\n`,
          ]),
        ),
      })),
    );
    ctx.history.push();
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    ctx.alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    violations.clear();

    // Inline: the push resolves once the run has ended, with no wait of its
    // own to outgrow, and rejects if it failed.
    await ctx.alepha
      .inject(CodeIndexJobs)
      .indexRepository.push(
        { repositoryId: ctx.repository.id },
        { inline: true },
      );
    // The run was judged as the job's own, with the job's limits.
    expect(
      ctx.alepha.inject(RuntimeRulesProvider).takeEndedRuns(),
    ).toContainEqual(expect.objectContaining({ route: "code.index" }));

    const tables = ctx.alepha.inject(Tables);
    const where = { repositoryId: { eq: ctx.repository.id } };
    expect(await tables.commits.count(where)).toBe(shas.length);
    violations.expectNone("db.repeated-query");
    expect(await tables.paths.count(where)).toBe(shas.length * 60);
    const edges = await tables.parents.findMany({ where });
    expect(new Map(edges.map((it) => [it.sha, it.parentSha]))).toEqual(
      new Map(shas.slice(1).map((sha, i) => [sha, shas[i]!])),
    );

    // Neighbours are compared at the same time, and a commit and its child
    // need the tree they share: each root and each `d` is read once.
    const { reads, burst } = ctx.alepha.inject(CountingTrees);
    expect(reads.size).toBe(shas.length * 2);
    expect([...reads.values()].filter((count) => count > 1)).toEqual([]);
    // A read starts git, which holds the thread while it forks: a commit
    // starts two at most in one turn of the loop, and few commits are
    // compared at once (#Q6650). The whole chunk's at once blocked it.
    expect(burst).toBeLessThanOrEqual(CodeCommitIndex.COMPARED_AT_ONCE * 2);
  });

  it("shares a tree read between diffs made at once, and keeps neither a failed nor an empty-handed one (#Q6315)", async ({
    expect,
  }) => {
    ctx = await boot({
      providers: [{ provide: LocalGitBackend, use: CountingTrees }],
    });
    const h = ctx.history;
    h.commit("one", { "a.txt": "1\n" });
    const from = h.git("rev-parse", "HEAD^{tree}");
    h.commit("two", { "a.txt": "2\n" });
    const to = h.git("rev-parse", "HEAD^{tree}");
    h.push();
    const backend = ctx.alepha.inject(CountingTrees);
    const trees = ctx.alepha.inject(GitTreeDiff);
    const cache: GitTreeCache = new Map();
    const diff = (target = to) =>
      trees.diff(ctx!.repository.backendRef, from, target, { cache });

    backend.failing = to;
    const failed = await Promise.allSettled([diff(), diff()]);
    expect(failed.map((it) => it.status)).toEqual(["rejected", "rejected"]);
    expect(backend.reads.get(to)).toBe(1);
    expect(cache.has(to)).toBe(false);

    const [first, second] = await Promise.all([diff(), diff()]);
    expect(first.changes.map((it) => it.path)).toEqual(["a.txt"]);
    expect(second).toEqual(first);
    expect(backend.reads.get(to)).toBe(2);
    expect(backend.reads.get(from)).toBe(1);

    const missing = "0".repeat(39) + "1";
    await diff(missing);
    expect(cache.has(missing)).toBe(false);
  });

  it("serializes concurrent walks on the same repository so neither returns early with an unindexed tail", async ({
    expect,
  }) => {
    ctx = await boot({ probes: [Tables] });
    const h = ctx.history;
    const tip = h
      .commits(
        Array.from({ length: 25 }, (_, i) => ({
          message: `edit ${i + 1}`,
          files: { "a.txt": `${i + 1}\n` },
        })),
      )
      .at(-1)!;
    h.push();
    const index = ctx.alepha.inject(CodeCommitIndex);

    const [first, second] = await Promise.all([
      index.walk(ctx.repository, [tip], 100),
      index.walk(ctx.repository, [tip], 100),
    ]);
    expect(first.indexed + second.indexed).toBe(25);
    expect(first.remaining).toBe(false);
    expect(second.remaining).toBe(false);
    expect((await index.log(ctx.repository.id, tip)).commits).toHaveLength(25);
  });
});
