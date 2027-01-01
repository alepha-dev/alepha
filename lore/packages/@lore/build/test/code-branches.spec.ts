import { ProjectController } from "@lore/core/api";
import { afterEach, describe, it } from "vitest";

import { CodeBrowserController, CodeCommitIndex } from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

/**
 * Branches, tags and compare (#Q4137): each branch's distance to the
 * default one from the commit index, capped; a tag peeled; two branches
 * (one named with a slash) compared from their merge base; a branch deleted
 * where it pointed, never the default one, with an activity row.
 */
describe("code browser: branches, tags and compare", () => {
  let ctx: CodeRepoContext;

  afterEach(async () => {
    await ctx?.stop();
  });

  const api = () => ctx.alepha.inject(CodeBrowserController);
  const params = () => ({
    projectId: ctx.projectId,
    slug: ctx.repository.slug,
  });
  const as = () => ({ user: ctx.owner as never });

  const seed = async () => {
    const h = ctx.history;
    const base = h.commit("base", { "a.txt": "1\n" });
    h.git("tag", "-a", "v1", "-m", "v1");
    h.checkout("-b", "feat/x");
    const x1 = h.commit("x one", { "x.txt": "1\n" });
    const x2 = h.commit("x two", { "x.txt": "2\n" });
    h.checkout("main");
    const m1 = h.commit("main one", { "a.txt": "2\n" });
    h.push();
    await ctx.alepha
      .inject(CodeCommitIndex)
      .walk(ctx.repository, [m1, x2], 100);
    return { base, x1, x2, m1 };
  };

  it("counts each branch ahead and behind the default one, and peels a tag", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const s = await seed();
    const { branches } = (
      await api().listCodeBranches.fetch({ params: params() }, as())
    ).data;
    expect(
      branches.map((it) => [
        it.name,
        it.isDefault,
        it.ahead,
        it.behind,
        it.commit?.subject,
      ]),
    ).toEqual([
      ["main", true, 0, 0, "main one"],
      ["feat/x", false, 2, 1, "x two"],
    ]);
    const { tags } = (
      await api().listCodeTags.fetch({ params: params() }, as())
    ).data;
    expect(tags).toMatchObject([
      { name: "v1", sha: s.base, commit: { subject: "base" } },
    ]);
  });

  it("reads what a page of tags brought in one call, the latest first (#Q6707)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    let tip = "";
    for (let index = 1; index <= 7; index++) {
      h.commit(`part one of ${index}`, { "a.txt": `${index}\n` });
      tip = h.commit(`part two of ${index}`, { "b.txt": `${index}\n` });
      h.git("tag", `v${index}`);
    }
    h.push();
    const read = async (query: { from?: string; limit?: number }) =>
      (await api().listCodeTagCommits.fetch({ params: params(), query }, as()))
        .data.tags;

    // Not indexed yet: named, with nothing claimed about them.
    expect(await read({ limit: 1 })).toEqual([
      { tag: "v7", commits: [], countCapped: false, indexing: true },
    ]);

    await ctx.alepha.inject(CodeCommitIndex).walk(ctx.repository, [tip], 100);
    const page = await read({});
    expect(page.map((it) => [it.tag, it.count])).toEqual([
      ["v7", 2],
      ["v6", 2],
      ["v5", 2],
      ["v4", 2],
      ["v3", 2],
    ]);
    expect(page[0]!.commits.map((it) => it.subject)).toEqual([
      "part two of 7",
      "part one of 7",
    ]);
    // The first tag of all brought the history before it, uncounted.
    const rest = await read({ from: "v2", limit: 5 });
    expect(rest.map((it) => [it.tag, it.count, it.commits.length])).toEqual([
      ["v2", 2, 2],
      ["v1", undefined, 2],
    ]);
    expect(await read({ from: "gone" })).toEqual([]);
  });

  it("says a tag is not indexed until every commit it brought is (#Q6833)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const tips: string[] = [];
    for (let index = 1; index <= 3; index++) {
      for (let part = 1; part <= 3; part++) {
        h.commit(`part ${part} of ${index}`, { "a.txt": `${index}.${part}\n` });
      }
      tips.unshift(h.commit(`end of ${index}`, { "b.txt": `${index}\n` }));
      h.git("tag", `v${index}`);
    }
    // On a file: no history to wait for, now or ever.
    h.git("tag", "blob", "HEAD:a.txt");
    h.push();
    const index = ctx.alepha.inject(CodeCommitIndex);
    const read = async () =>
      (
        await api().listCodeTagCommits.fetch(
          { params: params(), query: {} },
          as(),
        )
      ).data.tags.map((it) => [it.tag, it.indexing, it.commits.length]);

    // The index starts from every tag at once: the three ends are known, and
    // nothing between them.
    await index.walk(ctx.repository, tips, 3);
    expect(await read()).toEqual([
      ["v3", true, 0],
      ["v2", true, 0],
      ["v1", true, 0],
      ["blob", false, 0],
    ]);
    // The newest is whole before the others are.
    await index.walk(
      ctx.repository,
      await index.frontier(ctx.repository.id),
      3,
    );
    for (const commit of ["HEAD~2", "HEAD~3"]) {
      await index.walk(ctx.repository, [h.git("rev-parse", commit).trim()], 1);
    }
    expect(await read()).toEqual([
      ["v3", false, 4],
      ["v2", true, 0],
      ["v1", true, 0],
      ["blob", false, 0],
    ]);
    await index.walk(
      ctx.repository,
      await index.frontier(ctx.repository.id),
      100,
    );
    expect(await read()).toEqual([
      ["v3", false, 4],
      ["v2", false, 4],
      ["v1", false, 4],
      ["blob", false, 0],
    ]);
  });

  it("claims no commit of the tag before while its history has a gap (#Q6833)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const main: string[] = [];
    for (let index = 1; index <= 6; index++) {
      main.push(h.commit(`main ${index}`, { "a.txt": `${index}\n` }));
    }
    h.git("tag", "v1");
    // A branch from an old commit, merged and tagged: its side of the history
    // is short, and reaches the root before v1's own does.
    h.git("checkout", "-b", "side", main[1]);
    const side = h.commit("side", { "b.txt": "1\n" });
    h.git("checkout", "main");
    h.git("merge", "--no-ff", "-m", "merge side", "side");
    const merge = h.git("rev-parse", "HEAD").trim();
    h.git("tag", "v2");
    h.push();
    const index = ctx.alepha.inject(CodeCommitIndex);
    const read = async () =>
      (
        await api().listCodeTagCommits.fetch(
          { params: params(), query: {} },
          as(),
        )
      ).data.tags.map((it) => [
        it.tag,
        it.indexing,
        it.commits.map((commit) => commit.subject),
      ]);
    const compare = async () =>
      (
        await api().getCodeCompare.fetch(
          { params: params(), query: { base: "v1", head: "v2" } },
          as(),
        )
      ).data;

    for (const sha of [merge, main[5], side, main[1], main[0]]) {
      await index.walk(ctx.repository, [sha], 1);
    }
    expect((await read())[0]).toEqual(["v2", true, []]);
    expect((await compare()).indexing).toBe(true);

    await index.walk(
      ctx.repository,
      await index.frontier(ctx.repository.id),
      100,
    );
    expect((await read())[0]).toEqual(["v2", false, ["merge side", "side"]]);
    expect(await compare()).toMatchObject({ indexing: false, ahead: 2 });
  });

  it("compares two revisions from their merge base, a branch with a slash included", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const s = await seed();
    const compare = (
      await api().getCodeCompare.fetch(
        { params: params(), query: { base: "main", head: "feat/x" } },
        as(),
      )
    ).data;
    expect(compare).toMatchObject({
      base: { name: "main", sha: s.m1 },
      head: { name: "feat/x", sha: s.x2 },
      mergeBase: s.base,
      ahead: 2,
      behind: 1,
      aheadCapped: false,
      indexing: false,
    });
    expect(compare.commits.map((it) => it.subject)).toEqual(["x two", "x one"]);
    const diff = (
      await api().getCodeDiff.fetch(
        { params: params(), query: { from: compare.mergeBase, to: "feat/x" } },
        as(),
      )
    ).data;
    expect(diff.files.map((it) => [it.path, it.kind])).toEqual([
      ["x.txt", "added"],
    ]);
  });

  it("deletes a branch where it points, never the default one, and says so in the activity", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    await seed();
    await expect(
      api().deleteCodeBranch.fetch(
        { params: params(), query: { name: "main" } },
        as(),
      ),
    ).rejects.toMatchObject({ status: 400 });
    await api().deleteCodeBranch.fetch(
      { params: params(), query: { name: "feat/x" } },
      as(),
    );
    const refs = await ctx.backend.refs(ctx.repository.backendRef);
    expect(refs.map((it) => it.name)).not.toContain("refs/heads/feat/x");
    await expect(
      api().deleteCodeBranch.fetch(
        { params: params(), query: { name: "feat/x" } },
        as(),
      ),
    ).rejects.toMatchObject({ status: 404 });

    const activity = await ctx.alepha
      .inject(ProjectController)
      .getProjectActivity.fetch(
        { params: { id: ctx.projectId }, query: { size: 20 } },
        as(),
      );
    expect(
      activity.data.content.find((row) => row.action === "delete-branch"),
    ).toMatchObject({ type: "code", resourceId: "api" });
  });

  it("refuses a branch deletion to a Viewer, who holds no code:write", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    await seed();
    const viewer = await ctx.addMember("viewer");
    await expect(
      api().deleteCodeBranch.fetch(
        { params: params(), query: { name: "feat/x" } },
        { user: viewer as never },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});
