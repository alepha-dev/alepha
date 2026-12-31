import {
  CodeContextRegistry,
  CommitReferenceRegistry,
  ProjectSecurityService,
} from "@lore/core/api";
import { hostJobs } from "@lore/core/schemas";
import { RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { RankService } from "alepha/api/organizations";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  CodeBrowserController,
  CodeCommitIndex,
  CodeCommitStatusService,
  CodeDiffService,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

class Jobs {
  public readonly rows = $repository(hostJobs);
}

/**
 * What the Code pages show around a repository (#E257): every path, what
 * came since the last tag, who wrote a commit, where it is, what a branch is
 * for and whether it landed. Plan and Ship are stood in for at core's
 * registries, the seam Build reads them through.
 */
describe("code browser: what surrounds the code", () => {
  let ctx: CodeRepoContext;

  afterEach(async () => {
    await ctx?.stop();
  });

  const api = () => ctx.alepha.inject(CodeBrowserController);
  const params = () => ({ projectId: ctx.projectId });
  const as = (user: { id: string } = ctx.owner) => ({ user: user as never });
  const index = (...tips: string[]) =>
    ctx.alepha.inject(CodeCommitIndex).walk(ctx.repository, tips, 1000);
  const verify = (sha: string, state: "passing" | "failing") =>
    ctx.alepha
      .inject(CodeCommitStatusService)
      .setStatuses(
        ctx.repository,
        sha,
        undefined,
        [{ context: "verify", state, targetUrl: "/acme/code/runs/7" }],
        { allowSystem: true },
      );
  const asBot = (work: () => string) => {
    const h = ctx.history;
    h.identity = { name: "Lore", email: "lore@noreply.example.com" };
    const sha = work();
    h.identity = undefined;
    return sha;
  };

  it("lists every path of a revision and what the latest commits changed", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    h.commit("one", { "src/a.ts": "1\n", "docs/été.md": "x\n", old: "1\n" });
    const tip = h.commit("two", { "src/b.ts": "1\n", old: null });
    h.push();
    await index(tip);
    const { data } = await api().getCodePaths.fetch(
      { params: params(), query: {} },
      as(),
    );
    expect([...data.paths].sort()).toEqual([
      "docs/été.md",
      "src/a.ts",
      "src/b.ts",
    ]);
    expect(data.truncated).toBe(false);
    expect(data.recent[0]).toBe("src/b.ts");
    expect(data.recent).not.toContain("old");
    const detail = (
      await api().getGitRepository.fetch({ params: params() }, as())
    ).data;
    expect(detail.counts).toEqual({ files: 3, commits: 2 });
  });

  it("reads the latest commits' files in one query, newest commit first, then by path (#Q6649)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
      probes: [RuntimeViolationRecorder],
    });
    const h = ctx.history;
    const wide = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [
        `wide/${String(i).padStart(2, "0")}.txt`,
        "1\n",
      ]),
    );
    const shas = h.commits([
      { message: "wide", files: { ...wide, gone: "1\n" } },
      ...Array.from({ length: 15 }, (_, i) => ({
        message: `edit ${i}`,
        // The same three files again and again, so no commit fills the list.
        files: { [`src/${i % 3}.ts`]: `${i}\n` },
      })),
      { message: "remove", files: { gone: null } },
      { message: "two", files: { "b.txt": "1\n", "a.txt": "1\n" } },
    ]);
    h.push();
    await index(shas.at(-1)!);
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    ctx.alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    violations.clear();

    const { data } = await api().getCodePaths.fetch(
      { params: params(), query: {} },
      as(),
    );

    expect(data.recent).toEqual([
      "a.txt",
      "b.txt",
      "src/2.ts",
      "src/1.ts",
      "src/0.ts",
    ]);
    violations.expectNone("db.repeated-query");

    // A commit gives its first paths only, and an older one what is left.
    const commits = ctx.alepha.inject(CodeCommitIndex);
    expect(
      await commits.pathsOf(ctx.repository.id, [shas[1]!, shas[0]!], 4),
    ).toEqual(["src/0.ts", "gone", "wide/00.txt", "wide/01.txt"]);
    expect(await commits.pathsOf(ctx.repository.id, [], 4)).toEqual([]);
  });

  it("counts every file since the newest tag, past the ones a diff draws (#Q6730)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    h.commit("base", { "a.txt": "1\n" });
    h.git("tag", "1.0.0");
    const count = CodeDiffService.MAX_FILES + 5;
    const tip = h.commit(
      "many",
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          `d${i % 40}/${i}.txt`,
          `${i}\n`,
        ]),
      ),
    );
    h.push();
    await index(tip);

    const { data } = await api().getCodeSinceTag.fetch(
      { params: params(), query: {} },
      as(),
    );
    expect(data.diff?.files).toHaveLength(count);
    expect(data.diff).toMatchObject({ additions: count, partial: false });

    // The page that draws the files keeps its cap, and says so.
    const drawn = await api().getCodeDiffStat.fetch(
      { params: params(), query: { from: "1.0.0", to: tip } },
      as(),
    );
    expect(drawn.data.files).toHaveLength(CodeDiffService.MAX_FILES);
    expect(drawn.data.partial).toBe(true);
  });

  it("says what came since the newest tag of the history, never another branch's", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    h.commit("base", { "a.txt": "1\n2\n" });
    const none = h.commit("before", { "b.txt": "1\n" });
    h.push();
    await index(none);
    const read = async () =>
      (await api().getCodeSinceTag.fetch({ params: params(), query: {} }, as()))
        .data;
    expect(await read()).toEqual({ commits: 2 });
    h.git("tag", "0.1.0");
    h.checkout("-b", "other");
    const side = h.commit("side", { "side.txt": "1\n" });
    h.git("tag", "9.0.0");
    h.checkout("main");
    const tip = h.commit("after", { "a.txt": "1\n3\n4\n", "c.txt": "1\n" });
    h.push();
    await index(tip, side);
    const since = await read();
    expect(since.tag?.name).toBe("0.1.0");
    expect(since.commits).toBe(1);
    expect(since.diff).toEqual({
      files: [
        {
          path: "a.txt",
          kind: "modified",
          generated: false,
          additions: 2,
          deletions: 1,
        },
        {
          path: "c.txt",
          kind: "added",
          generated: false,
          additions: 1,
          deletions: 0,
        },
      ],
      additions: 3,
      deletions: 1,
      partial: false,
    });
  });

  it("counts a commit's files and lines, a root commit's included, and skips a sha it lacks", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const root = h.commit("root", { "a.txt": "1\n2\n" });
    const next = h.commit("next", { "a.txt": "1\n", "b.txt": "1\n" });
    h.push();
    const { data } = await api().getCodeCommitStats.fetch(
      { params: params(), body: { shas: [next, "f".repeat(40), root] } },
      as(),
    );
    expect(data.stats).toEqual([
      { sha: next, files: 2, additions: 1, deletions: 1 },
      { sha: root, files: 1, additions: 2, deletions: 0 },
    ]);
  });

  it("filters a history by who wrote it and by type, with Verify and the bot on each commit", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({ probes: [Jobs] });
    const h = ctx.history;
    h.commit("feat(web): a page", { "a.txt": "1\n" });
    h.commit("fixture: not a fix", { "a.txt": "2\n" });
    const bot = asBot(() => h.commit("fix: a bug (#Q12)", { "a.txt": "3\n" }));
    const tip = h.commit("feat!: another page", { "a.txt": "4\n" });
    h.push();
    await index(tip);
    await verify(bot, "passing");

    const jobId = crypto.randomUUID();
    await ctx.alepha.inject(Jobs).rows.create({
      id: jobId,
      projectId: ctx.projectId,
      kind: "agent",
      status: "succeeded",
      queuedAt: new Date(0).toISOString(),
      input: { timeoutSeconds: 60 } as never,
      bot: "runner",
      turns: 29,
    } as never);
    ctx.alepha
      .inject(CommitReferenceRegistry)
      .registerReader(
        async (_project, shas) =>
          new Map(
            shas.map((sha) => [
              sha,
              sha === bot
                ? [{ number: 12, title: "A bug", status: "completed", jobId }]
                : [],
            ]),
          ),
      );

    const log = async (query: { by?: "people" | "bots"; type?: string }) =>
      (await api().getCodeLog.fetch({ params: params(), query }, as())).data
        .commits;
    const subjects = async (query: Parameters<typeof log>[0]) =>
      (await log(query)).map((it) => it.subject);
    expect(await subjects({ by: "bots" })).toEqual(["fix: a bug (#Q12)"]);
    expect(await subjects({ by: "people" })).toEqual([
      "feat!: another page",
      "fixture: not a fix",
      "feat(web): a page",
    ]);
    expect(await subjects({ type: "feat" })).toEqual([
      "feat!: another page",
      "feat(web): a page",
    ]);
    expect(await subjects({ type: "fix" })).toEqual(["fix: a bug (#Q12)"]);

    const types = async (query: Parameters<typeof log>[0]) =>
      (await api().getCodeLog.fetch({ params: params(), query }, as())).data
        .types;
    expect(await types({})).toEqual([
      { type: "feat", count: 2 },
      { type: "fix", count: 1 },
    ]);
    expect(await types({ type: "fix" })).toHaveLength(2);
    expect(await types({ by: "bots" })).toEqual([{ type: "fix", count: 1 }]);

    const [entry] = await log({ by: "bots" });
    expect(entry).toMatchObject({
      quests: [{ number: 12, title: "A bug" }],
      bot: { name: "Runner", jobId },
      verify: { state: "passing", targetUrl: "/acme/code/runs/7" },
    });
    const [person] = await log({ by: "people" });
    expect(person!.bot).toBeUndefined();
    expect(person!.verify).toBeUndefined();
  });

  it("says where a commit is: its quest, session, tag, deployments and neighbours", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    const first = h.commit("first", { "a.txt": "1\n" });
    const second = h.commit("second", { "a.txt": "2\n" });
    h.git("tag", "0.1.0");
    const third = h.commit("third", { "a.txt": "3\n" });
    h.push();
    await index(third);
    ctx.alepha
      .inject(CommitReferenceRegistry)
      .registerReader(
        async (_project, shas) =>
          new Map(
            shas.map((sha) => [
              sha,
              [{ number: 5, title: "Counting", status: "completed" }],
            ]),
          ),
      );
    const copy = {
      env: "production",
      dirty: false,
      at: "2026-12-22T10:00:00Z",
    };
    ctx.alepha.inject(CodeContextRegistry).register({
      quests: async () => [
        {
          number: 5,
          title: "Counting",
          status: "completed",
          objectives: [{ title: "It counts", state: "done" }],
          commits: [first, second.slice(0, 9), third],
          release: { tag: "0.2.0", released: false },
        },
      ],
      deployments: async () => [
        { ...copy, app: "web", commitSha: second },
        { ...copy, app: "docs", commitSha: first },
      ],
    });
    const context = async (sha: string, user?: { id: string }) =>
      (
        await api().getCodeCommitContext.fetch(
          { params: { ...params(), sha } },
          as(user),
        )
      ).data;
    const middle = await context(second);
    expect(middle).toMatchObject({
      quests: [{ number: 5, objectives: [{ title: "It counts" }] }],
      release: { name: "0.1.0", tagged: true },
      newer: { sha: third },
      older: { sha: first },
    });
    expect(middle.live.map((it) => it.app)).toEqual(["web"]);
    expect(middle.sameQuest.map((it) => it.subject)).toEqual([
      "third",
      "first",
    ]);
    const last = await context(third);
    expect(last.live).toEqual([]);
    expect(last.newer).toBeUndefined();
    expect(last.release).toEqual({ name: "0.2.0", tagged: false });

    const viewer = await ctx.addMember("viewer");
    expect((await context(second, viewer)).older?.sha).toBe(first);
  });

  it("tells a branch the landing job stacked under other shas from one with work left, and deletes only the first", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const h = ctx.history;
    h.commit("base", { "a.txt": "1\n" });
    h.checkout("-b", "q/1");
    const work = h.commit("feat: one (#Q1)", { "one.txt": "1\n" });
    h.checkout("main");
    h.checkout("-b", "q/2");
    const open = h.commit("feat: two (#Q2)", { "two.txt": "1\n" });
    h.checkout("main");
    h.checkout("-b", "q/3");
    h.checkout("main");
    h.commit("main moves", { "a.txt": "2\n" });
    h.cherryPick(work);
    const tip = h.git("rev-parse", "HEAD");
    h.git("branch", "lore/land");
    h.push();
    await index(tip, work, open);
    ctx.alepha.inject(CodeContextRegistry).register({
      branches: async (_project, names) =>
        names
          .filter((it) => it.startsWith("q/"))
          .map((branch) => ({
            branch,
            kind: "quest" as const,
            number: Number(branch.slice(2)),
            title: branch,
            status: branch === "q/3" ? "in_progress" : "completed",
            done: branch !== "q/3",
          })),
    });
    const { branches } = (
      await api().listCodeBranches.fetch({ params: params() }, as())
    ).data;
    expect(tip).not.toBe(work);
    const landed = Object.fromEntries(
      branches.map((it) => [it.name, it.landed]),
    );
    // q/2 has work main lacks, q/3's quest is still open, and the stack and
    // the default branch never go.
    expect(landed).toEqual({
      main: false,
      "lore/land": false,
      "q/1": true,
      "q/2": false,
      "q/3": false,
    });
    expect(branches.find((it) => it.name === "q/1")).toMatchObject({
      ahead: 1,
      owner: { kind: "quest", number: 1 },
    });

    const viewer = await ctx.addMember("viewer");
    const names = ["q/1", "q/2", "q/3", "main", "gone"];
    await expect(
      api().deleteLandedCodeBranches.fetch(
        { params: params(), body: { names } },
        as(viewer),
      ),
    ).rejects.toThrow();
    const result = (
      await api().deleteLandedCodeBranches.fetch(
        { params: params(), body: { names } },
        as(),
      )
    ).data;
    expect(result.deleted).toEqual(["q/1"]);
    expect(result.kept.map((it) => it.name)).toEqual([
      "q/2",
      "q/3",
      "main",
      "gone",
    ]);
    const left = (
      await api().listCodeBranches.fetch({ params: params() }, as())
    ).data.branches.map((it) => it.name);
    expect(left).toEqual(["main", "lore/land", "q/2", "q/3"]);
  });

  it("refuses every read to a non-member, and hides the apps from a member who may not read them", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const tip = ctx.history.commit("one", { "a.ts": "1\n" });
    ctx.history.push();
    await index(tip);
    ctx.alepha.inject(CodeContextRegistry).register({
      deployments: async () => [
        {
          app: "web",
          env: "production",
          dirty: false,
          at: "2026-12-22T10:00:00Z",
          commitSha: tip,
        },
      ],
    });
    const stranger = as({ id: crypto.randomUUID() });
    const sha = tip;
    // Read by a member first: what is kept for the pair opens nothing.
    await api().getCodeDiffFile.fetch(
      { params: params(), query: { to: sha, path: "a.ts" } },
      as(),
    );
    const refused = { status: 403 };
    for (const read of [
      () => api().getCodePaths.fetch({ params: params(), query: {} }, stranger),
      () =>
        api().getCodeSinceTag.fetch({ params: params(), query: {} }, stranger),
      () =>
        api().getCodeDiffStat.fetch(
          { params: params(), query: { to: sha } },
          stranger,
        ),
      () =>
        api().getCodeDiffFile.fetch(
          { params: params(), query: { to: sha, path: "a.ts" } },
          stranger,
        ),
      () =>
        api().getCodeCommitStats.fetch(
          { params: params(), body: { shas: [sha] } },
          stranger,
        ),
      () =>
        api().getCodeCommitContext.fetch(
          { params: { ...params(), sha } },
          stranger,
        ),
      () => api().listCodeDeployments.fetch({ params: params() }, stranger),
      () =>
        api().downloadCodeArchive.fetch(
          { params: params(), query: {} },
          stranger,
        ),
      () =>
        api().deleteLandedCodeBranches.fetch(
          { params: params(), body: { names: ["main"] } },
          stranger,
        ),
    ]) {
      await expect(read()).rejects.toMatchObject(refused);
    }
    const seen = async (user?: { id: string }) =>
      (await api().listCodeDeployments.fetch({ params: params() }, as(user)))
        .data.deployments.length;
    expect(await seen()).toBe(1);
    const organizationId = await ctx.alepha
      .inject(ProjectSecurityService)
      .organizationIdOf(ctx.projectId);
    await ctx.alepha.context.run(() =>
      ctx.alepha.inject(RankService).save(
        organizationId,
        {
          key: "code-only",
          name: "Code only",
          permissions: ["project:read", "code:read"],
        },
        { id: ctx.owner.id },
      ),
    );
    const reader = await ctx.addMember("code-only");
    expect(await seen(reader)).toBe(0);
  });

  it("downloads a revision as a zip, in one folder", async ({ expect }) => {
    ctx = await bootCodeRepo();
    ctx.history.commit("one", { "src/a.ts": "1\n" });
    ctx.history.push();
    const { data } = await api().downloadCodeArchive.fetch(
      { params: params(), query: {} },
      as(),
    );
    expect(data.name).toBe("api-main.zip");
    const bytes = Buffer.from(await data.arrayBuffer());
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(bytes.includes("api-main/src/a.ts")).toBe(true);
  });
});
