import { GitBranchRegistry } from "@lore/core/api";
import { afterEach, describe, it } from "vitest";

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
