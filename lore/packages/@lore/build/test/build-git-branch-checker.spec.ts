import { GitBranchRegistry } from "@lore/core/api";
import { afterEach, describe, it } from "vitest";

import { BuildGitBranchChecker } from "../src/api/services/BuildGitBranchChecker.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

describe("BuildGitBranchChecker (#E243, #Q5739)", () => {
  let ctx: CodeRepoContext;

  afterEach(async () => {
    await ctx?.stop();
  });

  it("detects unmerged Quest Flow branches and ignores missing, identical, or already-merged branches", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const registry = ctx.alepha.inject(GitBranchRegistry);

    h.commit("base", { "a.txt": "1\n" });

    // Branch identical to main -> not unmerged
    h.checkout("-b", "q/1");

    // Branch ahead of main -> unmerged
    h.checkout("main");
    h.checkout("-b", "q/2");
    h.commit("work for q/2", { "q2.txt": "hello\n" });
    h.commit("more work for q/2", { "q2.txt": "again\n" });

    // Branch ahead of main, then merged into main -> not unmerged
    h.checkout("main");
    h.checkout("-b", "q/3");
    h.commit("work for q/3", { "q3.txt": "merged\n" });
    h.checkout("main");
    h.git("merge", "--ff-only", "q/3");
    h.commit("main advances past q/3", { "a.txt": "2\n" });

    // Epic branch ahead of main -> unmerged
    h.checkout("-b", "e/10");
    h.commit("epic work", { "e10.txt": "epic\n" });

    h.push();

    expect(await registry.hasUnmergedBranch(ctx.projectId, "q/999")).toBe(
      false,
    );
    expect(await registry.hasUnmergedBranch(ctx.projectId, "q/1")).toBe(false);
    expect(await registry.hasUnmergedBranch(ctx.projectId, "q/2")).toBe(true);
    expect(await registry.hasUnmergedBranch(ctx.projectId, "q/3")).toBe(false);
    expect(await registry.hasUnmergedBranch(ctx.projectId, "e/10")).toBe(true);
  });

  it("reads where the default branch and the branches asked about point (#Q6824)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const registry = ctx.alepha.inject(GitBranchRegistry);
    const base = h.commit("base", { "a.txt": "1\n" });
    h.checkout("-b", "q/1");
    const head = h.commit("work", { "q1.txt": "1\n" });
    h.push();

    expect(await registry.tips(ctx.projectId, ["q/1", "q/2"])).toEqual({
      base,
      heads: { "q/1": head },
    });
    expect(await registry.tips(ctx.projectId + 1000, ["q/1"])).toBe("none");
  });

  it("reads every commit a branch has and the default branch lacks, and says so when it cannot (#Q6062)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const registry = ctx.alepha.inject(GitBranchRegistry);

    h.commit("base", { "a.txt": "1\n" });
    h.checkout("-b", "b/1a2b3c4d");
    const one = h.commit("fix: one (#Q1)", { "one.txt": "1\n" });
    const two = h.commit("fix: two (#Q2)", { "two.txt": "2\n" });
    h.push();

    expect(await registry.unmergedCommits(ctx.projectId, "b/1a2b3c4d")).toEqual(
      [
        { sha: two, message: "fix: two (#Q2)" },
        { sha: one, message: "fix: one (#Q1)" },
      ],
    );
    expect(
      await registry.unmergedCommits(ctx.projectId, "b/ffffffff"),
    ).toBeUndefined();

    // More commits than it reads: it cannot say, which is never "none".
    const checker = ctx.alepha.inject(BuildGitBranchChecker);
    expect(
      await checker.unmergedCommits(ctx.projectId, "b/1a2b3c4d", 1),
    ).toBeUndefined();
  });

  it("reads the commits the default branch has and a branch or a commit lacks (#Q6468)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const registry = ctx.alepha.inject(GitBranchRegistry);

    h.commit("base", { "a.txt": "1\n" });
    h.checkout("-b", "b/1a2b3c4d");
    const own = h.commit("fix: one (#Q1)", { "one.txt": "1\n" });
    h.checkout("main");
    h.commit("fix: other (#Q2)", { "two.txt": "2\n" });
    const copy = h.commit("fix: one (#Q1)", { "one.txt": "1\n" });
    h.push();

    for (const ref of ["b/1a2b3c4d", own]) {
      expect(
        (await registry.defaultCommitsSince(ctx.projectId, ref))?.map(
          (it) => it.message,
        ),
      ).toEqual(["fix: one (#Q1)", "fix: other (#Q2)"]);
      expect(await registry.unmergedCommits(ctx.projectId, ref)).toEqual([
        { sha: own, message: "fix: one (#Q1)" },
      ]);
    }
    expect(
      await registry.defaultCommitsSince(ctx.projectId, copy),
    ).toBeUndefined();
    expect(
      await registry.defaultCommitsSince(ctx.projectId, "b/ffffffff"),
    ).toBeUndefined();
    const checker = ctx.alepha.inject(BuildGitBranchChecker);
    expect(
      await checker.defaultCommitsSince(ctx.projectId, "b/1a2b3c4d", 1),
    ).toBeUndefined();
  });

  it("tells a branch the repository has, merged or not, from one it does not have (#Q6193)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const registry = ctx.alepha.inject(GitBranchRegistry);

    // Nothing pushed: the repository cannot be read, which is not "gone".
    expect(await registry.holdsBranch(ctx.projectId, "e/1")).toBeUndefined();

    h.commit("base", { "a.txt": "1\n" });
    h.checkout("-b", "q/1");
    h.checkout("-b", "e/1");
    h.commit("work (#Q2)", { "b.txt": "2\n" });
    h.push();

    expect(await registry.holdsBranch(ctx.projectId, "e/1")).toBe(true);
    expect(await registry.holdsBranch(ctx.projectId, "q/1")).toBe(true);
    expect(await registry.holdsBranch(ctx.projectId, "e/2")).toBe(false);
    // Another project has no Lore Git repository.
    expect(await registry.holdsBranch(999_999, "e/1")).toBeUndefined();
  });

  it("detects a recorded commit off the default branch, and ignores merged, unknown and short ones (#Q5793)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const registry = ctx.alepha.inject(GitBranchRegistry);

    const base = h.commit("base", { "a.txt": "1\n" });
    h.checkout("-b", "lore/job-1");
    const stranded = h.commit("stranded work", { "job.txt": "x\n" });
    h.checkout("main");
    h.checkout("-b", "q/4");
    const merged = h.commit("landed work", { "q4.txt": "y\n" });
    h.checkout("main");
    h.git("merge", "--ff-only", "q/4");
    h.push();

    expect(await registry.hasUnmergedCommit(ctx.projectId, stranded)).toBe(
      true,
    );
    expect(await registry.hasUnmergedCommit(ctx.projectId, merged)).toBe(false);
    expect(await registry.hasUnmergedCommit(ctx.projectId, base)).toBe(false);
    expect(
      await registry.hasUnmergedCommit(ctx.projectId, "f".repeat(40)),
    ).toBe(false);
    expect(
      await registry.hasUnmergedCommit(ctx.projectId, stranded.slice(0, 7)),
    ).toBe(false);
  });
});
