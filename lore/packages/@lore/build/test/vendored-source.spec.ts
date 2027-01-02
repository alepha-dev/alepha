import {
  existsSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { AlephaError } from "alepha";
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
  LocalGitBackend,
  NpmRegistry,
  VendorLockReader,
  VendorRemote,
} from "../src/api/index.ts";
import {
  bootCodeRepo,
  type CodeRepoContext,
  type GitHistory,
} from "./fixtures/codeRepo.ts";
import { FakeNpmRegistry } from "./fixtures/FakeNpmRegistry.ts";
import { LocalVendorRemote } from "./fixtures/LocalVendorRemote.ts";

class Snapshots {
  public readonly rows = $repository(codeDependencies);
}

class LockParser extends VendorLockReader {
  public testParse = this.parse;
}

/**
 * The class production runs, and what a git command of it is given.
 */
class RealRemote extends VendorRemote {
  public async environment(dir: string, fetch: boolean): Promise<string> {
    const show = "!env; git config --get http.followRedirects";
    return (
      await this.git(dir, ["-c", `alias.say-env=${show}`, "say-env"], { fetch })
    ).out;
  }
}

/**
 * The night comes when a spec triggers it, never by the clock.
 */
class NoCrons extends CronProvider {
  protected override run(): void {}
}

const REMOTE = "https://github.com/acme/kit";

describe("the vendored source (#Q6827)", () => {
  let ctx: CodeRepoContext;
  let remote: LocalVendorRemote;
  let npm: FakeNpmRegistry;
  let kit: GitHistory;

  afterEach(async () => {
    await ctx?.stop();
  });

  const boot = async () => {
    ctx = await bootCodeRepo({
      providers: [
        { provide: NpmRegistry, use: FakeNpmRegistry },
        { provide: VendorRemote, use: LocalVendorRemote },
        { provide: CronProvider, use: NoCrons },
      ],
      probes: [Snapshots, LockParser, RealRemote],
    });
    remote = ctx.alepha.inject(VendorRemote) as LocalVendorRemote;
    npm = ctx.alepha.inject(NpmRegistry) as FakeNpmRegistry;
    kit = remote.publish(join(ctx.dir, "github"), "acme/kit");
    ctx.alepha.inject(CodeDependencyJobs).start = async () => {};
  };

  /**
   * Pushes a project that vendors `acme/kit`, and checks it.
   */
  const vendor = async (
    lock: Record<string, unknown> | string,
    files: Record<string, string | null> = {},
  ) => {
    ctx.history.commit("vendor", {
      "package.json": "{}",
      "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: {} }),
      ".vendor/kit/package.json": "{}",
      ".vendor/@acme/ui/package.json": "{}",
      ".vendor/@acme/ui/src/index.ts": "",
      ".vendor/kit/nested/package.json": "{}",
      ".vendor/notes/readme.md": "",
      ".vendor/vendor.json":
        typeof lock === "string"
          ? lock
          : JSON.stringify({ remote: REMOTE, ...lock }),
      ...files,
    });
    ctx.history.push();
    return await check();
  };
  const check = async () => {
    await service().check(ctx.repository);
    return (await read()).vendored;
  };
  const service = () => ctx.alepha.inject(CodeDependencyService);
  const clock = () => ctx.alepha.inject(DateTimeProvider);
  const api = () => ctx.alepha.inject(CodeDependencyController);
  const params = () => ({ projectId: ctx.projectId });
  const as = () => ({ user: ctx.owner as never });
  const read = async () =>
    (await api().getCodeDependencies.fetch({ params: params() }, as())).data;
  const counted = async () =>
    (
      await ctx.alepha
        .inject(CodeBrowserController)
        .getGitRepository.fetch({ params: params() }, as())
    ).data.dependencies;
  const clones = () => {
    const root = join(ctx.dir, "data", "vendor");
    return existsSync(root) ? readdirSync(root).sort() : [];
  };
  const tag = (name: string) => kit.git("tag", name);
  const dateOf = (sha: string) =>
    new Date(
      Number(kit.git("show", "--no-patch", "--format=%ct", sha)) * 1000,
    ).toISOString();

  it("following latest, counts the commits of the branch it misses", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    tag("1.0.0");
    const second = kit.commit("fix: second\n\nIts body.");
    const third = kit.commit("feat: third");

    expect(
      await vendor({ commit: first, branch: "main", tag: "latest" }),
    ).toEqual({
      remote: REMOTE,
      tag: "latest",
      branch: "main",
      packages: ["@acme/ui", "kit"],
      current: { commit: first, version: "1.0.0" },
      target: { commit: third },
      update: "range",
      commits: 2,
      behindSince: dateOf(second),
      missed: [
        { commit: third, at: dateOf(third), subject: "feat: third" },
        { commit: second, at: dateOf(second), subject: "fix: second" },
      ],
      missedTotal: 2,
      checkedAt: expect.any(String),
    });
    expect(await counted()).toEqual({ state: "ok", behind: 1 });
    // The list's column is not what the count is read from.
    expect(
      await ctx.alepha.inject(Snapshots).rows.findOne({
        where: { repositoryId: { eq: ctx.repository.id } },
      }),
    ).toMatchObject({ vendoredBehind: 1, total: 0 });

    expect(await vendor({ commit: third })).toMatchObject({
      tag: "latest",
      branch: "main",
      update: "same",
      commits: 0,
      missed: [],
    });
    expect(await counted()).toEqual({ state: "ok", behind: 0 });
  });

  it("lists a hundred commits of the ones it misses", async ({ expect }) => {
    await boot();
    const first = kit.commit("first");
    const more = kit.commits(
      Array.from({ length: 130 }, (_, i) => ({ message: `n${i}`, files: {} })),
    );
    const found = await vendor({ commit: first });
    expect(found).toMatchObject({
      commits: 130,
      missedTotal: 130,
      behindSince: dateOf(more[0]!),
    });
    expect(found!.missed).toHaveLength(100);
    expect(found!.missed[0]!.subject).toBe("n129");
  });

  it("following release, is behind a release that contains its commit only", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    tag("1.9.0");
    const ahead = kit.commit("ahead");
    const lock = { commit: ahead, branch: "main", tag: "release" };

    // The newest release is older than what it has: a sync stays.
    expect(await vendor(lock)).toMatchObject({
      update: "same",
      commits: 0,
      current: { commit: ahead },
      target: { commit: first, version: "1.9.0" },
    });
    expect(await counted()).toMatchObject({ behind: 0 });

    const ten = kit.commit("ten");
    kit.git("tag", "--annotate", "--message", "ten", "1.10.0");
    kit.commit("after");
    tag("2.0.0-beta.1");
    tag("v3.0.0");
    await clock().travel([11, "minutes"]);
    await service().request(ctx.repository.id);
    expect(await check()).toMatchObject({
      update: "range",
      commits: 1,
      target: { commit: ten, version: "1.10.0" },
      behindSince: dateOf(ten),
      missed: [{ commit: ten, version: "1.10.0", at: dateOf(ten) }],
      missedTotal: 1,
    });
  });

  it("following release from a lower release no later one contains, is behind", async ({
    expect,
  }) => {
    await boot();
    kit.commit("first");
    tag("1.0.0");
    kit.checkout("-b", "fix");
    const fix = kit.commit("fix");
    tag("1.0.1");
    kit.checkout("main");
    const two = kit.commit("two");
    tag("1.1.0");
    expect(await vendor({ commit: fix, tag: "release" })).toMatchObject({
      update: "range",
      current: { commit: fix, version: "1.0.1" },
      target: { commit: two, version: "1.1.0" },
      commits: 1,
      missed: [{ version: "1.1.0" }],
    });
  });

  it("on an exact version, has nothing in range and a newer release as latest", async ({
    expect,
  }) => {
    await boot();
    const one = kit.commit("one");
    tag("1.0.0");
    const two = kit.commit("two");
    tag("1.1.0");
    const three = kit.commit("three");
    tag("2.0.0");
    expect(await vendor({ commit: one, tag: "1.0.0" })).toMatchObject({
      update: "latest",
      target: { commit: three, version: "2.0.0" },
      commits: 2,
      behindSince: dateOf(two),
      missed: [{ version: "2.0.0" }, { version: "1.1.0" }],
      missedTotal: 2,
    });
    expect(await counted()).toMatchObject({ behind: 1 });
    expect(await vendor({ commit: three, tag: "2.0.0" })).toMatchObject({
      update: "same",
    });
  });

  it("contacts nothing but a public address of github.com", async ({
    expect,
  }) => {
    await boot();
    const commit = kit.commit("first");
    const refused: Array<Record<string, unknown> | string> = [
      { remote: "https://gitlab.com/acme/kit" },
      { remote: "https://github.com.evil.example/acme/kit" },
      { remote: "https://github.com@evil.example/acme/kit" },
      { remote: "https://user:secret@github.com/acme/kit" },
      { remote: "http://github.com/acme/kit" },
      { remote: "ssh://git@github.com/acme/kit" },
      { remote: "git@github.com:acme/kit.git" },
      { remote: "file:///etc" },
      { remote: "ext::sh -c id" },
      { remote: "https://github.com/acme/.." },
      { remote: "https://github.com/../kit" },
      { remote: "https://github.com/acme/kit/../../x" },
      { remote: "https://github.com/acme/kit?x=1" },
      { remote: "https://github.com/acme/kit\n" },
      { remote: "--upload-pack=id" },
      { remote: 12 },
      { commit: "--output=x" },
      { commit: commit.slice(0, 12) },
      { commit: "HEAD" },
      { commit: undefined },
      { tag: "--all" },
      { tag: "1.x" },
      { tag: "v1.0.0" },
      { tag: 1 },
      { branch: "--upload-pack=id" },
      { branch: "a b" },
      { branch: "a\u0000b" },
      { branch: "" },
      { branch: null },
      "not json",
      "null",
      "[]",
    ];
    const parser = ctx.alepha.inject(LockParser);
    for (const lock of refused) {
      const text =
        typeof lock === "string"
          ? lock
          : JSON.stringify({ remote: REMOTE, commit, ...lock });
      expect(parser.testParse(text), text).toBeUndefined();
    }
    expect(
      await vendor({
        remote: "https://user:secret@github.com/acme/kit",
        commit,
      }),
    ).toEqual({
      packages: ["@acme/ui", "kit"],
      update: "unknown",
      unknown: "source",
      commits: 0,
      missed: [],
      missedTotal: 0,
    });
    expect(remote.asked).toEqual([]);

    // A final `.git` or `/` is the same source, and a branch may look odd.
    for (const address of [`${REMOTE}.git`, `${REMOTE}/`, `${REMOTE}.git/`]) {
      const text = JSON.stringify({ remote: address, commit });
      expect(parser.testParse(text)).toEqual({
        remote: REMOTE,
        commit,
        tag: "latest",
        branch: "main",
      });
    }
    for (const branch of ["@{-1}", "a..b", "HEAD", "none", "a~1"]) {
      expect(await vendor({ commit, branch })).toMatchObject({
        update: "unknown",
        unknown: "missing",
      });
    }
    expect(clones()).toEqual(["acme+kit.git"]);
  });

  it("gives git no credential, no redirect, and no protocol but https", async ({
    expect,
  }) => {
    await boot();
    const real = ctx.alepha.inject(RealRemote);
    const dir = mkdtempSync(join(ctx.dir, "env-"));
    process.env.GIT_ASKPASS = "/bin/leak";
    try {
      const fetch = await real.environment(dir, true);
      expect(fetch).toContain("GIT_ALLOW_PROTOCOL=https\n");
      expect(fetch).toContain("GIT_TERMINAL_PROMPT=0\n");
      expect(fetch).toMatch(/\nfalse\n$/);
      expect(fetch).not.toContain("leak");
      const reading = await real.environment(dir, false);
      expect(reading).toContain("GIT_NO_LAZY_FETCH=1\n");
      expect(reading).toContain("GIT_ALLOW_PROTOCOL=none\n");
    } finally {
      delete process.env.GIT_ASKPASS;
    }
  });

  it("stops a read that is too long or too big, and leaves nothing of it", async ({
    expect,
  }) => {
    await boot();
    const commit = kit.commit("first");
    remote.maxBytes = 100;
    expect(await vendor({ commit })).toMatchObject({
      update: "unknown",
      unknown: "unanswered",
      current: { commit },
    });
    expect(clones()).toEqual([]);

    remote.maxBytes = VendorRemote.MAX_BYTES;
    remote.stalledMs = 50;
    await clock().travel([11, "minutes"]);
    expect(await vendor({ commit })).toMatchObject({ unknown: "unanswered" });
    expect(clones()).toEqual([]);
    // One fetch too big, one too long.
    expect(remote.asked).toHaveLength(2);

    // Left alone for ten minutes, then read again.
    remote.stalledMs = undefined;
    expect(await vendor({ commit })).toMatchObject({ unknown: "unanswered" });
    expect(remote.asked).toHaveLength(2);
    await clock().travel([11, "minutes"]);
    expect(await vendor({ commit })).toMatchObject({ update: "same" });
  });

  it("keeps what was known while the remote does not answer, and npm's half goes on", async ({
    expect,
  }) => {
    await boot();
    npm.publish("react", ["18.0.0", "18.1.0"]);
    const react = {
      "package.json": JSON.stringify({ dependencies: { react: "^18.0.0" } }),
      "package-lock.json": JSON.stringify({
        lockfileVersion: 3,
        packages: { "": {}, "node_modules/react": { version: "18.0.0" } },
      }),
    };
    const first = kit.commit("first");
    const second = kit.commit("second");
    const known = await vendor({ commit: first }, react);
    expect(known).toMatchObject({ update: "range", commits: 1 });
    expect(await counted()).toEqual({ state: "ok", behind: 2 });

    // No clone left, and nobody at the address.
    await clock().travel([2, "hours"]);
    ctx.history.write({ "../data/vendor/acme+kit.git/lore.json": null });
    remote.github = join(ctx.dir, "nowhere");
    await service().request(ctx.repository.id);
    expect(await check()).toEqual(known);
    expect((await read()).checkedAt! > known!.checkedAt!).toBe(true);
    expect(await counted()).toEqual({ state: "ok", behind: 2 });

    // Another commit in the file: what was known is not about it.
    expect(await vendor({ commit: second }, react)).toMatchObject({
      update: "unknown",
      unknown: "unanswered",
      current: { commit: second },
    });
    expect(await counted()).toEqual({ state: "ok", behind: 1 });
  });

  it("reads the clone it has when a fetch fails, with the date it had", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    const second = kit.commit("second");
    const before = await vendor({ commit: first });
    await clock().travel([2, "hours"]);
    renameSync(join(ctx.dir, "github"), join(ctx.dir, "away"));
    await service().request(ctx.repository.id);
    expect(await vendor({ commit: second })).toMatchObject({
      update: "same",
      checkedAt: before!.checkedAt,
    });
  });

  it("does not know a commit the remote does not have, without asking for it", async ({
    expect,
  }) => {
    await boot();
    kit.commit("first");
    const gone = "b".repeat(40);
    expect(await vendor({ commit: gone })).toMatchObject({
      update: "unknown",
      unknown: "missing",
      current: { commit: gone },
    });
    expect(remote.asked).toHaveLength(1);
    expect(await vendor({ commit: gone, tag: "release" })).toMatchObject({
      unknown: "missing",
    });
  });

  it("fetches again for a commit published since the last fetch", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    await vendor({ commit: first });
    const second = kit.commit("second");
    // A push uses the clone as it is.
    await clock().travel([2, "minutes"]);
    expect(await vendor({ commit: first }, { "a.txt": "a" })).toMatchObject({
      update: "same",
    });
    expect(remote.asked).toHaveLength(1);
    expect(await vendor({ commit: second })).toMatchObject({ update: "same" });
    expect(remote.asked).toHaveLength(2);
  });

  it("fetches a remote once a night for every project that vendors it", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    await vendor({ commit: first });
    const second = kit.commit("second");
    const repository = ctx.repository;
    // The same repository three times: three projects, one remote.
    const sources = ctx.alepha.inject(CodeDependencyJobs) as unknown as {
      inUse: () => Promise<unknown[]>;
    };
    sources.inUse = async () => [repository, repository, repository];
    // Three rows in production, and one here: Postgres refuses to upsert the
    // same row three times in one statement.
    const requestAll = service().requestAll.bind(service());
    service().requestAll = (ids) => requestAll([...new Set(ids)]);
    await clock().travel([1, "day"]);
    remote.asked.length = 0;
    await ctx.alepha.inject(CodeDependencyJobs).sweep.trigger();
    expect(remote.asked).toHaveLength(1);
    expect((await read()).vendored).toMatchObject({
      update: "range",
      target: { commit: second },
    });
    expect(clones()).toEqual(["acme+kit.git"]);
  });

  it("Check now leaves a clone of less than ten minutes as it is", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    await vendor({ commit: first });
    kit.commit("second");
    await service().request(ctx.repository.id);
    expect(await check()).toMatchObject({ update: "same" });
    await clock().travel([11, "minutes"]);
    await service().request(ctx.repository.id);
    expect(await check()).toMatchObject({ update: "range" });
  });

  it("fetches once for a branch or a commit the remote does not have", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    const lost = { commit: first, branch: "gone" };
    expect(await vendor(lost)).toMatchObject({ unknown: "missing" });
    for (let i = 0; i < 3; i++) {
      await clock().travel([5, "minutes"]);
      await check();
    }
    expect(remote.asked).toHaveLength(1);
    // Somebody asks: read again, and found.
    kit.git("branch", "gone");
    await service().request(ctx.repository.id);
    expect(await check()).toMatchObject({ update: "same" });
    expect(remote.asked).toHaveLength(2);
  });

  it("fetches past the lock files of a git killed halfway", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    await vendor({ commit: first });
    kit.commit("second");
    ctx.history.write({
      "../data/vendor/acme+kit.git/refs/heads/main.lock": "",
      "../data/vendor/acme+kit.git/packed-refs.lock": "",
    });
    await clock().travel([11, "minutes"]);
    await service().request(ctx.repository.id);
    expect(await check()).toMatchObject({ update: "range", commits: 1 });
  });

  it("takes a commit dated past any year", async ({ expect }) => {
    await boot();
    const first = kit.commit("first");
    for (const seconds of ["253402300800", "99999999999999"]) {
      const tree = kit.git("rev-parse", "HEAD^{tree}").trim();
      const text = [
        `tree ${tree}`,
        `parent ${kit.git("rev-parse", "HEAD").trim()}`,
        `author a <a@example.app> ${seconds} +0000`,
        `committer a <a@example.app> ${seconds} +0000`,
        "",
        "late",
        "",
      ].join("\n");
      const file = join(ctx.dir, `late-${seconds}`);
      writeFileSync(file, text);
      const late = kit
        .git("hash-object", "-t", "commit", "-w", "--literally", file)
        .trim();
      kit.git("update-ref", "refs/heads/main", late);
    }
    const found = await vendor({ commit: first });
    expect(found).toMatchObject({
      update: "range",
      commits: 2,
      behindSince: "9999-12-31T23:59:59.000Z",
    });
    expect(found!.missed.map((it) => it.subject)).toEqual(["late", "late"]);
    expect(clones()).toEqual(["acme+kit.git"]);
  });

  it("deletes a clone nobody used for thirty days, and makes a damaged one again", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    await vendor({ commit: first });
    await clock().travel([29, "days"]);
    expect(await remote.deleteUnused()).toBe(0);
    await check();
    await clock().travel([29, "days"]);
    expect(await remote.deleteUnused()).toBe(0);
    await clock().travel([2, "days"]);
    expect(await remote.deleteUnused()).toBe(1);
    expect(clones()).toEqual([]);

    expect(await check()).toMatchObject({ update: "same" });
    const dir = join(ctx.dir, "data", "vendor", "acme+kit.git");
    expect(statSync(dir).isDirectory()).toBe(true);
    ctx.history.write({ "../data/vendor/acme+kit.git/HEAD": null });
    await clock().travel([2, "minutes"]);
    await check();
    expect(await check()).toMatchObject({ update: "same" });
  });

  it("is read without a lockfile, and not without a package.json", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    kit.commit("second");
    expect(
      await vendor({ commit: first }, { "package-lock.json": null }),
    ).toMatchObject({ update: "range" });
    expect(await read()).toMatchObject({ state: "no-lockfile", packages: [] });
    expect(await counted()).toEqual({ state: "no-lockfile", behind: 1 });
    expect(
      await vendor(
        { commit: first },
        { "package-lock.json": null, "package.json": null },
      ),
    ).toBeUndefined();
    expect(await counted()).toBeUndefined();
  });

  it("is gone with its file, and a failure of it stays its own", async ({
    expect,
  }) => {
    await boot();
    const first = kit.commit("first");
    await vendor({ commit: first });
    remote.use = async () => {
      throw new AlephaError("the disk is full");
    };
    expect(await check()).toMatchObject({ update: "same" });
    ctx.history.commit("no vendor", { ".vendor/vendor.json": null });
    ctx.history.push();
    expect(await check()).toBeUndefined();
    expect(await read()).toMatchObject({ state: "ok" });
  });

  it("leaves out what only a vendored package.json asks for", async ({
    expect,
  }) => {
    await boot();
    npm.publish("react", ["18.0.0", "19.0.0"]);
    npm.publish("hono", ["4.0.0", "5.0.0"]);
    const first = kit.commit("first");
    await vendor(
      { commit: first },
      {
        "package.json": JSON.stringify({
          workspaces: [".vendor/*"],
          dependencies: { react: "^18.0.0" },
        }),
        ".vendor/kit/package.json": JSON.stringify({
          name: "kit",
          dependencies: { react: "^18.0.0", hono: "^4.0.0" },
        }),
        "package-lock.json": JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": { workspaces: [".vendor/*"] },
            ".vendor/kit": { name: "kit" },
            "node_modules/kit": { resolved: ".vendor/kit", link: true },
            "node_modules/react": { version: "18.0.0" },
            "node_modules/hono": { version: "4.0.0" },
          },
        }),
      },
    );
    expect(
      (await read()).packages.map((it) => [
        it.name,
        it.usedIn.map((use) => use.manifest),
      ]),
    ).toEqual([["react", ["package.json"]]]);
    expect(npm.asked.map((it) => it.name)).toEqual(["react"]);
    expect(await counted()).toEqual({ state: "ok", behind: 1 });
    expect(ctx.backend).toBeInstanceOf(LocalGitBackend);
  });
});
