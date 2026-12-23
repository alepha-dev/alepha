import { createHash } from "node:crypto";

import { RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import { codeCommitParents } from "../src/api/entities/codeCommitParents.ts";
import { codeCommitPaths } from "../src/api/entities/codeCommitPaths.ts";
import { codeCommits } from "../src/api/entities/codeCommits.ts";
import {
  CodeBlameService,
  CodeBrowserController,
  CodeCommitIndex,
  GitBackend,
  type GitBlobResult,
  LocalGitBackend,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

const FORMAT = "--format=commit %H %ct %P";

/**
 * Writes a one-file history's index from `git log`, whole: the index's own
 * walk reads commit by commit, seconds for hundreds of them.
 */
class IndexRows {
  protected readonly commits = $repository(codeCommits);
  protected readonly paths = $repository(codeCommitPaths);
  protected readonly parents = $repository(codeCommitParents);

  public async seed(repositoryId: number, log: string): Promise<void> {
    const list = log
      .split("commit ")
      .slice(1)
      .map((entry) => {
        const [head, change] = entry.trim().split(/\n+/);
        const [sha, at, parent] = head!.split(" ");
        const [, , oldBlob, newBlob] = change!.split(/\s/);
        return {
          sha: sha!,
          at: Number(at),
          parent: parent || undefined,
          oldBlob,
          newBlob,
        };
      });
    const who = { name: "Ada Lore", email: "ada@example.com" };
    await this.paths.createMany(
      list.map((it) => ({
        repositoryId,
        commitSha: it.sha,
        path: "f.txt",
        kind: it.parent ? ("modified" as const) : ("added" as const),
        oldBlobSha: it.parent ? it.oldBlob : undefined,
        newBlobSha: it.newBlob,
      })),
    );
    await this.parents.createMany(
      list.flatMap(({ sha, parent }) =>
        parent ? [{ repositoryId, sha, parentSha: parent, position: 0 }] : [],
      ),
    );
    await this.commits.createMany(
      list.map((it) => ({
        repositoryId,
        sha: it.sha,
        firstParent: it.parent,
        parents: it.parent ? [it.parent] : [],
        treeSha: it.sha,
        authorName: who.name,
        authorEmail: who.email,
        authoredAt: it.at,
        committerName: who.name,
        committerEmail: who.email,
        committedAt: it.at,
        subject: "edit",
        body: "",
      })),
    );
  }
}

/**
 * The index, counting the reads a walk makes.
 */
class CountedIndex extends CodeCommitIndex {
  public calls = { versions: 0, ancestry: 0, alone: 0 };

  public override async versions(
    ...args: Parameters<CodeCommitIndex["versions"]>
  ) {
    this.calls.versions += 1;
    return super.versions(...args);
  }

  public override async producers(
    ...args: Parameters<CodeCommitIndex["producers"]>
  ) {
    this.calls.alone += 1;
    return super.producers(...args);
  }

  public override async find(...args: Parameters<CodeCommitIndex["find"]>) {
    this.calls.alone += 1;
    return super.find(...args);
  }

  public override async reaches(
    ...args: Parameters<CodeCommitIndex["reaches"]>
  ) {
    this.calls.alone += 1;
    return super.reaches(...args);
  }

  public override async ancestry(
    ...args: Parameters<CodeCommitIndex["ancestry"]>
  ) {
    this.calls.ancestry += 1;
    return super.ancestry(...args);
  }
}

/**
 * The local backend, answering the blobs it was given from memory. A blob read
 * from disk starts two git processes, so a walk to its cap started 400 of
 * them, most of the long-walk test's time on a busy host (#Q6256).
 */
class BlobsInMemory extends LocalGitBackend {
  protected readonly blobs = new Map<string, Buffer>();

  public keep(text: string): void {
    const bytes = Buffer.from(text);
    const sha = createHash("sha1")
      .update(`blob ${bytes.length}\0`)
      .update(bytes)
      .digest("hex");
    this.blobs.set(sha, bytes);
  }

  public override async blob(
    ...args: Parameters<LocalGitBackend["blob"]>
  ): Promise<GitBlobResult> {
    const [, sha, options] = args;
    const bytes = this.blobs.get(sha);
    if (!bytes) return super.blob(...args);
    return GitBackend.sized(bytes.length, options?.maxBytes, async () => bytes);
  }
}

/**
 * Blame from the commit index (#Q4138), checked line by line against `git
 * blame` on the same history: edits on two branches merged back, an exact
 * rename, an edit after it. Then the cap: a long history continues as a
 * `pending` walk the job finishes.
 */
describe("code blame", () => {
  let ctx: CodeRepoContext;

  afterEach(async () => {
    await ctx?.stop();
  });

  const lines = (edits: Record<number, string> = {}) =>
    `${Array.from({ length: 10 }, (_, i) => edits[i + 1] ?? `line ${i + 1}`).join("\n")}\n`;

  const gitBlame = (rev: string, path: string) => {
    const out = ctx.history.git("blame", "--porcelain", rev, "--", path);
    return out
      .split("\n")
      .filter((line) => /^[0-9a-f]{40} \d+ \d+/.test(line))
      .map((line) => line.split(" ")[0]!);
  };

  const ours = (
    ranges: Array<{ startLine: number; endLine: number; commitSha?: string }>,
  ) =>
    ranges.flatMap((range) =>
      Array.from(
        { length: range.endLine - range.startLine + 1 },
        () => range.commitSha,
      ),
    );

  it("answers each line's commit as git blame does, through a merge and a rename", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    h.commit("c1", { "f.txt": lines() });
    h.commit("c2", { "f.txt": lines({ 3: "three" }) });
    h.checkout("-b", "side");
    h.commit("s1", { "f.txt": lines({ 3: "three", 8: "eight" }) });
    h.checkout("main");
    h.commit("c3", { "f.txt": lines({ 1: "one", 3: "three" }) });
    h.merge("side", "merge side");
    h.git("mv", "f.txt", "g.txt");
    h.commit("rename");
    const tip = h.commit("c5", {
      "g.txt": lines({ 1: "one", 3: "three", 5: "five", 8: "eight" }),
    });
    h.push();
    await ctx.alepha.inject(CodeCommitIndex).walk(ctx.repository, [tip], 100);

    const blame = (
      await ctx.alepha.inject(CodeBrowserController).getCodeBlame.fetch(
        {
          params: { projectId: ctx.projectId },
          query: { ref: "main", path: "g.txt" },
        },
        { user: ctx.owner as never },
      )
    ).data;
    expect(blame.status).toBe("ready");
    expect(ours(blame.ranges)).toEqual(gitBlame(tip, "g.txt"));
    // A line older than the rename keeps the name it had then.
    expect(blame.ranges.find((it) => it.startLine === 2)?.originalPath).toBe(
      "f.txt",
    );
    expect(blame.text).toBe(
      lines({ 1: "one", 3: "three", 5: "five", 8: "eight" }),
    );
    expect(new Set(blame.commits.map((it) => it.subject))).toEqual(
      new Set(["c1", "c2", "s1", "c3", "c5"]),
    );

    // Kept: asked again, it is read, not walked.
    const again = await ctx.alepha
      .inject(CodeBlameService)
      .find(ctx.repository.id, tip, "g.txt");
    expect(again?.status).toBe("ready");
  });

  it("continues a long walk as pending, which the job finishes", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const rows = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    const file = () => ({ "f.txt": `${rows.join("\n")}\n` });
    const list = [{ message: "start", files: file() }];
    for (let i = 0; i < 30; i++) {
      rows[i] = `edited ${i}`;
      list.push({ message: `edit ${i}`, files: file() });
    }
    const tip = h.commits(list).at(-1)!;
    h.push();
    await ctx.alepha.inject(CodeCommitIndex).walk(ctx.repository, [tip], 100);

    const service = ctx.alepha.inject(CodeBlameService);
    const first = await service.blame(ctx.repository, tip, "f.txt");
    expect(first.kind).toBe("row");
    if (first.kind !== "row") return;
    expect(first.row.status).toBe("pending");
    expect(first.row.steps).toBe(CodeBlameService.INLINE_STEPS);

    const done = await service.resume(ctx.repository, first.row);
    expect(done.status).toBe("ready");
    expect(ours(done.ranges)).toEqual(gitBlame(tip, "f.txt"));
  });

  it("reads a long walk's rows ahead, in the request and in the job (#Q6218)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
      providers: [
        { provide: CodeCommitIndex, use: CountedIndex },
        { provide: LocalGitBackend, use: BlobsInMemory },
      ],
      probes: [RuntimeViolationRecorder, IndexRows],
    });
    const h = ctx.history;
    // Longer than the walk may go: what is read must follow the walk, not the
    // length of the history.
    const rows = Array.from({ length: 400 }, (_, i) => `line ${i}`);
    const list = [{ message: "start", files: { "f.txt": rows.join("\n") } }];
    for (let i = 0; i < rows.length; i++) {
      rows[i] = `edited ${i}`;
      list.push({
        message: `edit ${i}`,
        files: { "f.txt": rows.join("\n") },
      });
    }
    const tip = h.commits(list).at(-1)!;
    h.push();
    const backend = ctx.alepha.inject(LocalGitBackend) as BlobsInMemory;
    for (const { files } of list) backend.keep(files["f.txt"]);
    const index = ctx.alepha.inject(CodeCommitIndex) as CountedIndex;
    await ctx.alepha
      .inject(IndexRows)
      .seed(ctx.repository.id, h.git("log", "--raw", "--no-abbrev", FORMAT));

    const rules = ctx.alepha.inject(RuntimeRulesProvider);
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    rules.options.coldStart = false;
    const service = ctx.alepha.inject(CodeBlameService);

    violations.clear();
    const first = await rules.runUnit({ kind: "message", route: "/a" }, () =>
      service.blame(ctx.repository, tip, "f.txt"),
    );
    violations.expectNone("db.repeated-query");
    if (first.kind !== "row") throw new Error(first.kind);
    expect(first.row.steps).toBe(CodeBlameService.INLINE_STEPS);
    // Alone: whether the commit asked for is indexed, before the walk.
    expect(index.calls).toEqual({ versions: 1, ancestry: 0, alone: 1 });

    index.calls = { versions: 0, ancestry: 0, alone: 0 };
    const done = await rules.runUnit({ kind: "message", route: "/b" }, () =>
      service.resume(ctx.repository, first.row),
    );
    violations.expectNone("db.repeated-query");
    expect(done.status).toBe("partial");
    expect(done.steps).toBe(CodeBlameService.MAX_STEPS);
    // 175 steps left, 90 versions a read.
    expect(index.calls).toEqual({ versions: 2, ancestry: 0, alone: 0 });
    // Every line the walk reached is its commit's, as git says.
    const git = gitBlame(tip, "f.txt");
    const reached = ours(done.ranges).filter((sha, line) => {
      if (sha) expect(sha).toBe(git[line]);
      return sha;
    });
    expect(reached).toHaveLength(CodeBlameService.MAX_STEPS);
  });

  it("asks nothing per step of changes landed by cherry-pick, nor of content that comes back (#Q6218)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
      providers: [{ provide: CodeCommitIndex, use: CountedIndex }],
      probes: [RuntimeViolationRecorder],
    });
    const h = ctx.history;
    h.commit("start", { "landed.txt": lines(), "toggled.txt": lines() });
    const seeds: string[] = [];
    const edits: Record<number, string> = {};
    for (let i = 1; i <= 10; i++) {
      // One blob at one path under two commits: the branch's and main's.
      edits[i] = `edited ${i}`;
      h.checkout("-b", `q${i}`);
      const change = h.commit(`q${i}`, { "landed.txt": lines(edits) });
      seeds.push(change);
      h.checkout("main");
      h.commit(`toggle ${i}`, {
        "toggled.txt": lines(i % 2 ? { 5: "on" } : {}),
      });
      h.cherryPick(change);
    }
    const tip = h.commit("last", {
      "landed.txt": lines({ ...edits, 1: "last" }),
      "toggled.txt": lines({ 5: "on", 7: "last" }),
    });
    h.push();
    const index = ctx.alepha.inject(CodeCommitIndex) as CountedIndex;
    await index.walk(ctx.repository, [tip, ...seeds], 100);

    const rules = ctx.alepha.inject(RuntimeRulesProvider);
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    rules.options.coldStart = false;
    violations.clear();
    const service = ctx.alepha.inject(CodeBlameService);
    for (const [path, ancestry] of [
      ["landed.txt", 0],
      ["toggled.txt", 1],
    ] as const) {
      index.calls = { versions: 0, ancestry: 0, alone: 0 };
      const blame = await rules.runUnit({ kind: "message", route: path }, () =>
        service.blame(ctx.repository, tip, path),
      );
      if (blame.kind !== "row") throw new Error(blame.kind);
      expect(blame.row.status).toBe("ready");
      expect(ours(blame.row.ranges)).toEqual(gitBlame(tip, path));
      expect(index.calls).toEqual({ versions: 1, ancestry, alone: 1 });
    }
    violations.expectNone("db.repeated-query");
  });

  it("answers as git blame does when content comes back, on a side branch too, and a clock was late (#Q6218)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    h.commit("c1", { "f.txt": lines() });
    h.commit("c2", { "f.txt": lines({ 2: "two" }) });
    h.commit("revert", { "f.txt": lines() });
    h.checkout("-b", "side");
    // The same content main gets on its own later: two commits, one blob.
    h.commit("s1", { "f.txt": lines({ 4: "four" }) });
    h.checkout("main");
    h.commit("m1", { "f.txt": lines({ 4: "four" }) });
    h.checkout("-b", "stray");
    h.commit("x1", { "f.txt": lines({ 4: "four", 6: "six" }) });
    h.checkout("main");
    h.rewind(20 * 3600);
    h.commit("m2", { "f.txt": lines({ 4: "four", 6: "six" }) });
    const tip = h.commit("m3", {
      "f.txt": lines({ 4: "four", 6: "six", 9: "nine" }),
    });
    const stray = h.git("rev-parse", "stray");
    const side = h.git("rev-parse", "side");
    h.push();
    await ctx.alepha
      .inject(CodeCommitIndex)
      .walk(ctx.repository, [tip, stray, side], 100);

    const service = ctx.alepha.inject(CodeBlameService);
    for (const rev of [tip, stray, side]) {
      const blame = await service.blame(ctx.repository, rev, "f.txt");
      if (blame.kind !== "row") throw new Error(blame.kind);
      expect(blame.row.status).toBe("ready");
      expect(ours(blame.row.ranges)).toEqual(gitBlame(rev, "f.txt"));
    }
  });

  it("says too large past its caps, and indexing before the index", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const tip = ctx.history.commit("big", {
      "big.txt": `${Array.from({ length: 5001 }, (_, i) => i).join("\n")}\n`,
      "small.txt": "a\n",
    });
    ctx.history.push();
    const service = ctx.alepha.inject(CodeBlameService);
    expect((await service.blame(ctx.repository, tip, "small.txt")).kind).toBe(
      "indexing",
    );
    expect((await service.blame(ctx.repository, tip, "big.txt")).kind).toBe(
      "too_large",
    );
  });
});
