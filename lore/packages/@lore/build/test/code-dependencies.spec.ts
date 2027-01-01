import {
  ProjectCapabilityController,
  ProjectController,
  ProjectDeletionService,
  ProjectMergeService,
} from "@lore/core/api";
import {
  AlephaError,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import { afterEach, describe, it } from "vitest";

import {
  CodeBrowserController,
  codeDependencies,
  CodeDependencyController,
  CodeDependencyJobs,
  CodeDependencyService,
  CodePushRecorder,
  GitRepositoryService,
  NpmRegistry,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";
import { FakeNpmRegistry } from "./fixtures/FakeNpmRegistry.ts";

class Snapshots {
  public readonly rows = $repository(codeDependencies);
}

/**
 * The night comes when a spec triggers it, never by the clock.
 */
class NoCrons extends CronProvider {
  protected override run(): void {}
}

const ZERO = "0".repeat(40);

const lock = (versions: Record<string, string>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": {},
      ...Object.fromEntries(
        Object.entries(versions).map(([name, version]) => [
          `node_modules/${name}`,
          { version },
        ]),
      ),
    },
  });

/**
 * A repository depending on `versions`, each asked for with a caret.
 */
const files = (versions: Record<string, string>) => ({
  "package.json": JSON.stringify({
    dependencies: Object.fromEntries(
      Object.entries(versions).map(([name, version]) => [name, `^${version}`]),
    ),
  }),
  "package-lock.json": lock(versions),
});

describe("code dependencies (#Q6633)", () => {
  let ctx: CodeRepoContext;
  let npm: FakeNpmRegistry;

  afterEach(async () => {
    await ctx?.stop();
  });

  const boot = async (
    options: { queue?: boolean } = {},
  ): Promise<{ started: number[] }> => {
    ctx = await bootCodeRepo({
      providers: [
        { provide: NpmRegistry, use: FakeNpmRegistry },
        { provide: CronProvider, use: NoCrons },
      ],
      probes: [Snapshots, RuntimeViolationRecorder],
    });
    npm = ctx.alepha.inject(NpmRegistry) as FakeNpmRegistry;
    npm.publish("react", ["18.0.0", "19.0.0", "19.1.0"]);
    npm.publish("hono", ["4.0.0", "4.2.0", "5.0.0"]);
    npm.publish("vite", ["7.0.0", "7.0.1"]);
    npm.publish("zod", ["4.0.0"]);
    const started: number[] = [];
    if (!options.queue) {
      ctx.alepha.inject(CodeDependencyJobs).start = async (id: number) => {
        started.push(id);
      };
    }
    return { started };
  };

  const service = () => ctx.alepha.inject(CodeDependencyService);
  const names = () => npm.asked.map((it) => it.name).sort();
  const snapshot = () =>
    ctx.alepha
      .inject(Snapshots)
      .rows.findOne({ where: { repositoryId: { eq: ctx.repository.id } } });
  const api = () => ctx.alepha.inject(CodeDependencyController);
  const params = () => ({ projectId: ctx.projectId });
  const as = (user: object = ctx.owner) => ({ user: user as never });
  const read = async (user?: object) =>
    (await api().getCodeDependencies.fetch({ params: params() }, as(user)))
      .data;
  const detail = async () =>
    (
      await ctx.alepha
        .inject(CodeBrowserController)
        .getGitRepository.fetch({ params: params() }, as())
    ).data;

  const push = async (
    ref: string,
    oldId: string,
    newId: string,
    pushOptions: string[] = [],
  ) => {
    const line = (text: string) =>
      `${(text.length + 4).toString(16).padStart(4, "0")}${text}`;
    await ctx.alepha.inject(CodePushRecorder).record(
      {
        repository: ctx.repository,
        repoPath: ctx.repository.slug,
        user: ctx.owner as never,
        commands: [{ ref, oldId, newId }],
        capabilities: ["report-status"],
        pushOptions,
      },
      new TextEncoder().encode(
        `${line("unpack ok\n")}${line(`ok ${ref}\n`)}0000`,
      ),
    );
  };

  it("compares the default branch with npm, and answers the tab", async ({
    expect,
  }) => {
    await boot();
    const tip = ctx.history.commit(
      "deps",
      files({ react: "18.0.0", vite: "7.0.0", zod: "4.0.0", ghost: "1.0.0" }),
    );
    ctx.history.push();
    expect(await service().check(ctx.repository)).toBe(false);

    expect(await snapshot()).toMatchObject({
      commitSha: tip,
      state: "ok",
      manager: "npm",
      lockfile: "package-lock.json",
      total: 4,
      major: 1,
      minor: 0,
      patch: 1,
    });
    const answer = await read();
    expect(answer).toMatchObject({ state: "ok", checking: false });
    const byName = new Map(answer.packages.map((it) => [it.name, it]));
    expect(byName.get("react")).toMatchObject({
      installed: "18.0.0",
      latest: "19.1.0",
      update: "major",
      behindSince: "2026-01-02T00:00:00.000Z",
      usedIn: [{ manifest: "package.json", range: "^18.0.0", dev: false }],
    });
    expect(byName.get("vite")!.update).toBe("patch");
    expect(byName.get("zod")!.update).toBe("same");
    expect(byName.get("ghost")).toMatchObject({
      update: "unknown",
      unknown: "missing",
    });
    expect((await detail()).dependencies).toEqual({ state: "ok", behind: 2 });
  });

  it("tells the newest version in range when the latest is outside it", async ({
    expect,
  }) => {
    await boot();
    const tip = ctx.history.commit(
      "deps",
      files({ hono: "4.0.0", react: "18.0.0", vite: "7.0.0" }),
    );
    ctx.history.push();
    await service().check(ctx.repository);
    const answer = await read();
    expect(answer.commitSha).toBe(tip);
    expect(
      answer.packages.map((it) => [it.name, it.latest, it.inRange]),
    ).toEqual([
      ["hono", "5.0.0", "4.2.0"],
      // Nothing newer in 18, and a patch is in range already.
      ["react", "19.1.0", undefined],
      ["vite", "7.0.1", undefined],
    ]);
  });

  it("answers what a package missed, and only for one the repository has", async ({
    expect,
  }) => {
    await boot();
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    await service().check(ctx.repository);
    const releases = async (name: string, installed: string) =>
      (
        await api().getCodeDependencyReleases.fetch(
          { params: params(), query: { name, installed } },
          as(),
        )
      ).data;
    expect(await releases("react", "18.0.0")).toEqual({
      releases: [
        { version: "19.1.0", at: "2026-01-03T00:00:00.000Z" },
        { version: "19.0.0", at: "2026-01-02T00:00:00.000Z" },
      ],
      total: 2,
      installedAt: "2026-01-01T00:00:00.000Z",
    });
    await expect(releases("vite", "7.0.0")).rejects.toMatchObject({
      status: 404,
    });
    expect(names()).toEqual(["react"]);
  });

  it("never sends npm a package from another registry", async ({ expect }) => {
    await boot();
    ctx.history.commit("deps", {
      ...files({ react: "18.0.0", "@acme/kit": "1.0.0" }),
      ".npmrc": "@acme:registry=https://npm.acme.example/\n",
    });
    ctx.history.push();
    await service().check(ctx.repository);
    expect(names()).toEqual(["react"]);
    expect(
      (await read()).packages.find((it) => it.name === "@acme/kit"),
    ).toMatchObject({ update: "unknown", unknown: "registry" });
  });

  it("starts the first check on the first visit, and asks npm nothing without a package.json", async ({
    expect,
  }) => {
    const { started } = await boot();
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    expect((await detail()).dependencies).toEqual({
      state: "pending",
      behind: 0,
    });
    expect(started).toEqual([ctx.repository.id]);
    expect(await read()).toMatchObject({ state: "pending", checking: true });
    await service().check(ctx.repository);
    started.length = 0;
    await detail();
    expect(started).toEqual([]);

    npm.asked.length = 0;
    ctx.history.commit("no deps", {
      "package.json": null,
      "package-lock.json": null,
    });
    ctx.history.push();
    expect((await detail()).dependencies).toBeUndefined();
    await service().check(ctx.repository);
    started.length = 0;
    expect((await detail()).dependencies).toBeUndefined();
    expect(started).toEqual([]);
    expect(npm.asked).toEqual([]);
  });

  it("checks after any push that moves the default branch, and no other", async ({
    expect,
  }) => {
    const { started } = await boot();
    const first = ctx.history.commit("first", { "a.txt": "a\n" });
    const second = ctx.history.commit("second", { "a.txt": "b\n" });
    ctx.history.git("branch", "side");
    ctx.history.push();
    const id = ctx.repository.id;

    await push("refs/heads/main", ZERO, first);
    expect(started).toEqual([id]);
    await push("refs/heads/main", first, second);
    expect(started).toEqual([id, id]);
    await push("refs/heads/main", ZERO, second, ["lore-import"]);
    expect(started).toEqual([id, id, id]);
    await push("refs/heads/side", ZERO, second);
    await push("refs/tags/v1", ZERO, second);
    expect(started).toHaveLength(3);
  });

  it("a push asks npm only for the packages it never saw, and leaves the date of the last check", async ({
    expect,
  }) => {
    await boot();
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    await service().check(ctx.repository);
    const checkedAt = (await snapshot())!.checkedAt;
    npm.asked.length = 0;
    ctx.history.commit("more", files({ react: "19.0.0", vite: "7.0.1" }));
    ctx.history.push();
    await service().check(ctx.repository);
    expect(names()).toEqual(["vite"]);
    expect(await snapshot()).toMatchObject({ checkedAt, minor: 1, major: 0 });
  });

  it("loses neither a push nor a Check now that comes while it runs", async ({
    expect,
  }) => {
    await boot();
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    let during: (() => Promise<void>) | undefined = async () => {
      ctx.history.commit("more", files({ react: "19.1.0" }));
      ctx.history.push();
    };
    npm.gate = async () => {
      const run = during;
      during = undefined;
      await run?.();
    };
    expect(await service().check(ctx.repository)).toBe(true);
    expect(await service().check(ctx.repository)).toBe(false);
    expect(await snapshot()).toMatchObject({ major: 0, total: 1 });

    // A request older than the packages' freshness is served by asking again.
    const clock = ctx.alepha.inject(DateTimeProvider);
    await clock.travel([11, "minutes"]);
    ctx.history.commit("vite", files({ react: "19.1.0", vite: "7.0.0" }));
    ctx.history.push();
    during = async () => {
      expect(await service().request(ctx.repository.id)).toBe(true);
    };
    npm.asked.length = 0;
    expect(await service().check(ctx.repository)).toBe(true);
    expect(names()).toEqual(["vite"]);
    expect(await service().check(ctx.repository)).toBe(false);
    expect(names()).toEqual(["react", "vite"]);
  });

  it("runs again on its own when it is owed another check", async ({
    expect,
  }) => {
    await boot({ queue: true });
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    let moved = false;
    npm.gate = async () => {
      if (moved) return;
      moved = true;
      ctx.history.commit("more", files({ react: "19.1.0" }));
      ctx.history.push();
      // Dropped: its key is the one of the run in progress.
      await ctx.alepha.inject(CodeDependencyJobs).start(ctx.repository.id);
    };
    await ctx.alepha.inject(CodeDependencyJobs).start(ctx.repository.id);
    await expect
      .poll(async () => (await snapshot())?.packages[0]?.installed, {
        timeout: 8000,
      })
      .toBe("19.1.0");
  });

  it("Check now asks npm at most once per five minutes for a repository", async ({
    expect,
  }) => {
    const { started } = await boot();
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    await service().check(ctx.repository);
    const check = async () =>
      (await api().checkCodeDependencies.fetch({ params: params() }, as())).data
        .requested;

    // Two at once, as from two replicas: one write wins.
    expect(
      (await Promise.all([check(), check()])).filter(Boolean),
    ).toHaveLength(1);
    expect(started).toEqual([ctx.repository.id]);
    expect((await read()).checking).toBe(true);
    await service().check(ctx.repository);
    expect((await read()).checking).toBe(false);
    // Asked less than ten minutes ago: npm is left alone.
    expect(names()).toEqual(["react"]);

    const clock = ctx.alepha.inject(DateTimeProvider);
    await clock.travel([4, "minutes"]);
    expect(await check()).toBe(false);
    await clock.travel([7, "minutes"]);
    expect(await check()).toBe(true);
    await service().check(ctx.repository);
    expect(names()).toEqual(["react", "react"]);
  });

  it("checks at night every repository in use, whatever happens to one of them", async ({
    expect,
  }) => {
    const { started } = await boot();
    const repositories = ctx.alepha.inject(GitRepositoryService);
    const projects = ctx.alepha.inject(ProjectController);
    const project = async (title: string) => {
      const { id } = (
        await projects.createProject.fetch(
          { body: { title, capabilities: [{ key: "build" as const }] } },
          as(),
        )
      ).data;
      const row = await repositories.requireByProject(id);
      return { id, repositoryId: row.id };
    };
    const broken = await project("Broken");
    const used = await project("Used");
    const archived = await project("Archived");
    const off = await project("Off");
    await projects.archiveProject.fetch({ params: { id: archived.id } }, as());
    await ctx.alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: off.id, key: "build" },
        body: { enabled: false },
      },
      as(),
    );

    const checked: number[] = [];
    const dependencies = service();
    const check = dependencies.check.bind(dependencies);
    dependencies.check = async (repository) => {
      if (repository.id === broken.repositoryId) {
        throw new AlephaError("its disk is gone");
      }
      checked.push(repository.id);
      return await check(repository);
    };
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    await ctx.alepha.inject(CodeDependencyJobs).sweep.trigger();
    expect(checked.sort((a, b) => a - b)).toEqual([
      ctx.repository.id,
      used.repositoryId,
    ]);
    expect(await snapshot()).toMatchObject({ state: "ok", major: 1 });
    // The broken one is left to its own job, which tries again.
    expect(started).toEqual([broken.repositoryId]);

    // The night asks npm again, not only for a snapshot.
    npm.asked.length = 0;
    await ctx.alepha.inject(DateTimeProvider).travel([1, "day"]);
    await ctx.alepha.inject(CodeDependencyJobs).sweep.trigger();
    expect(names()).toEqual(["react"]);
  });

  it("checks more repositories at night than one run may repeat a query", async ({
    expect,
  }) => {
    await boot();
    const projects = ctx.alepha.inject(ProjectController);
    for (let i = 0; i < 12; i++) {
      await projects.createProject.fetch(
        {
          body: {
            title: `Team ${i}`,
            capabilities: [{ key: "build" as const }],
          },
        },
        as(),
      );
    }
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    ctx.alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    violations.clear();
    await ctx.alepha.inject(CodeDependencyJobs).sweep.trigger();
    violations.expectNone("db.repeated-query");
    const rows = await ctx.alepha.inject(Snapshots).rows.findMany({});
    expect(rows).toHaveLength(13);
    for (const row of rows) {
      expect(row.refreshRequestedAt).toBeDefined();
      expect(row.refreshServedAt).toBe(row.refreshRequestedAt);
    }
  });

  it("stops waiting for a repository no check can finish", async ({
    expect,
  }) => {
    await boot({ queue: true });
    const tip = ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    service().check = async () => {
      throw new AlephaError("never");
    };
    await service().request(ctx.repository.id);
    expect((await read()).checking).toBe(true);
    const clock = ctx.alepha.inject(DateTimeProvider);
    await expect
      .poll(
        async () => {
          await clock.travel([1, "minute"]);
          return (await snapshot())?.state;
        },
        { timeout: 8000 },
      )
      .toBe("unreadable");
    expect(await snapshot()).toMatchObject({ commitSha: tip, total: 0 });
    expect(await read()).toMatchObject({
      state: "unreadable",
      checking: false,
    });
  });

  it("says a check is running however old the last request is", async ({
    expect,
  }) => {
    await boot();
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    await service().request(ctx.repository.id);
    await service().check(ctx.repository);
    await ctx.alepha.inject(DateTimeProvider).travel([2, "hours"]);
    ctx.history.commit("more", files({ react: "19.1.0" }));
    ctx.history.push();
    expect((await read()).checking).toBe(true);
  });

  it("dates a check from the package npm answered for the longest ago", async ({
    expect,
  }) => {
    await boot();
    // Both packages are answered at one instant, or either may be the oldest.
    ctx.alepha.inject(DateTimeProvider).pause();
    ctx.history.commit("deps", files({ react: "18.0.0", vite: "7.0.0" }));
    ctx.history.push();
    await service().check(ctx.repository);
    const first = (await snapshot())!.checkedAt;
    await ctx.alepha.inject(DateTimeProvider).travel([1, "hour"]);
    npm.answers.set("vite", { kind: "failed", reason: "npm answered 500" });
    await service().request(ctx.repository.id);
    await service().check(ctx.repository);
    expect(await snapshot()).toMatchObject({ checkedAt: first });
    npm.publish("vite", ["7.0.0"]);
    await ctx.alepha.inject(DateTimeProvider).travel([1, "hour"]);
    await service().request(ctx.repository.id);
    await service().check(ctx.repository);
    expect((await snapshot())!.checkedAt! > first!).toBe(true);
  });

  it("refuses a stranger, and 404s with Build off", async ({ expect }) => {
    await boot();
    ctx.history.commit("deps", files({ react: "18.0.0" }));
    ctx.history.push();
    const calls = (user: object) => [
      () => api().getCodeDependencies.fetch({ params: params() }, as(user)),
      () =>
        api().getCodeDependencyReleases.fetch(
          { params: params(), query: { name: "react", installed: "18.0.0" } },
          as(user),
        ),
      () => api().checkCodeDependencies.fetch({ params: params() }, as(user)),
    ];
    for (const call of calls({ id: crypto.randomUUID(), roles: ["user"] })) {
      await expect(call()).rejects.toSatisfy((error: { status: number }) =>
        [403, 404].includes(error.status),
      );
    }
    await ctx.alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: ctx.projectId, key: "build" },
        body: { enabled: false },
      },
      as(),
    );
    for (const call of calls(ctx.owner)) {
      await expect(call()).rejects.toSatisfy((error: { status: number }) =>
        [400, 404].includes(error.status),
      );
    }
    expect(npm.asked).toEqual([]);
  });

  it("asks the database once for many packages, stays with a merge and goes with its project", async ({
    expect,
  }) => {
    await boot();
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`pkg-${i}`, "1.0.0"]),
    );
    for (const name of Object.keys(many)) npm.publish(name, ["1.0.0", "1.1.0"]);
    ctx.history.commit("deps", files(many));
    ctx.history.push();
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    ctx.alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    violations.clear();
    await ctx.alepha
      .inject(CodeDependencyJobs)
      .checkRepository.push(
        { repositoryId: ctx.repository.id },
        { inline: true },
      );
    violations.expectNone("db.repeated-query");
    expect(await snapshot()).toMatchObject({ total: 60, minor: 60 });

    // A merge moves the repository's row, and the snapshot stays on it.
    const target = (
      await ctx.alepha.inject(ProjectController).createProject.fetch(
        {
          body: { title: "Target", capabilities: [{ key: "build" as const }] },
        },
        as(),
      )
    ).data;
    await ctx.alepha.inject(GitRepositoryService).deleteAll(target.id);
    await ctx.alepha
      .inject(ProjectMergeService)
      .merge(ctx.projectId, target.id, { dryRun: false });
    expect(await snapshot()).toMatchObject({ total: 60 });

    await ctx.alepha
      .inject(ProjectDeletionService)
      .deleteProject(target.id, { force: true });
    expect(await snapshot()).toBeUndefined();
  });
});
