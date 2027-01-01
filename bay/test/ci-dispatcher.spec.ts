import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Alepha } from "alepha";
import { AlephaServerLinksClient } from "alepha/server/links";

import { DockerClient } from "../src/apps/DockerClient.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { Ledger } from "../src/daemon/Ledger.ts";
import {
  type CiJobSpec,
  JobSpecError,
  laneOf,
  parseJobSpec,
} from "../src/helpers/jobSpec.ts";
import { AlephaBay } from "../src/index.ts";
import { CiDispatcher } from "../src/runners/CiDispatcher.ts";
import { GitCli } from "../src/runners/GitCli.ts";
import { JobInput } from "../src/runners/JobInput.ts";
import { JobLog } from "../src/runners/JobLog.ts";
import { JobTemps } from "../src/runners/JobTemps.ts";
import { ProcessRunner } from "../src/runners/ProcessRunner.ts";
import { StreamRedactor } from "../src/runners/redact.ts";
import { Runners } from "../src/runners/Runners.ts";
import { Workspaces } from "../src/runners/Workspaces.ts";

const LORE = "https://lore.example.app";
const PARENT_CMD = "0193a9c2-6c55-7000-8000-0000000000a1";
const CHILD_CMD = "0193a9c2-6c55-7000-8000-0000000000a2";

function ciSpec(overrides: Record<string, unknown> = {}) {
  return {
    kind: "ci",
    project: "acme",
    repoSlug: "web",
    source: {
      mode: "read",
      repository: "https://lore.example.app/git/acme/web.git",
      ref: "main",
    },
    steps: [{ name: "Test", run: "echo hello" }],
    timeoutSeconds: 300,
    ...overrides,
  };
}

async function createLocalGitRepo(
  base: string,
  files: Record<string, string> = { "hello.txt": "hello world\n" },
  name = "origin",
): Promise<{
  origin: string;
  sha: string;
}> {
  const origin = join(base, `${name}.git`);
  const work = join(base, "work");
  await mkdir(origin, { recursive: true });
  await mkdir(work, { recursive: true });
  execFileSync("git", ["init", "--bare", "--initial-branch=main", origin], {
    stdio: "pipe",
  });
  execFileSync("git", ["init", "--initial-branch=main", work], {
    stdio: "pipe",
  });
  execFileSync("git", ["-C", work, "config", "user.name", "Test"], {
    stdio: "pipe",
  });
  execFileSync(
    "git",
    ["-C", work, "config", "user.email", "test@example.app"],
    {
      stdio: "pipe",
    },
  );
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(work, path)), { recursive: true });
    await writeFile(join(work, path), content);
  }
  execFileSync("git", ["-C", work, "add", "."], { stdio: "pipe" });
  execFileSync("git", ["-C", work, "commit", "-m", "initial"], {
    stdio: "pipe",
  });
  execFileSync("git", ["-C", work, "remote", "add", "origin", origin], {
    stdio: "pipe",
  });
  execFileSync("git", ["-C", work, "push", "-u", "origin", "main"], {
    stdio: "pipe",
  });
  const sha = execFileSync("git", ["-C", work, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  return { origin, sha };
}

/**
 * A job's PATH with `node` on it: the folder of the one running these tests,
 * then the system's. A job does not get the tests' own PATH, and a version
 * manager (nvm) keeps `node` in none of the folders it gets by default. Node
 * answers for itself, since the `node` first on the PATH may be Yarn's shim.
 */
function pathWithNode(): string {
  const node = execFileSync("node", ["-p", "process.execPath"], {
    encoding: "utf8",
  }).trim();
  return [dirname(node), "/usr/local/bin", "/usr/bin", "/bin"].join(":");
}

async function bootBay(base: string, runners: { path?: string } = {}) {
  const paths: BayPathSet = {
    mode: "user",
    config: join(base, "config.json"),
    state: join(base, "state.json"),
    socket: join(base, "control.sock"),
    pidFile: join(base, "bay.pid"),
    dataDir: join(base, "data"),
  };
  await mkdir(paths.dataDir, { recursive: true });
  await writeFile(
    paths.config,
    JSON.stringify({
      lore: { url: LORE },
      metrics: { enabled: false },
      runners: {
        enabled: true,
        workDir: join(base, "jobs"),
        concurrency: { write: 1, read: 2, chat: 1 },
        ...runners,
      },
    }),
  );
  const alepha = Alepha.create().with(AlephaServerLinksClient).with(AlephaBay);
  await alepha.inject(ConfigStore).load(paths.config);
  await alepha.inject(StateStore).load(paths.state);
  await alepha.start();
  const runner = alepha.inject(ProcessRunner);
  runner.jobsBase = join(base, "jobs");
  return { alepha, paths, runner };
}

describe("CI jobSpec validation (#Q5505)", () => {
  it("parses a valid ci spec and routes it to the write lane", () => {
    const spec = parseJobSpec(
      ciSpec({
        parentCommandId: PARENT_CMD,
        env: { NODE_ENV: "test" },
        secrets: { API_TOKEN: "super-secret-value" },
        cachePaths: ["node_modules", ".yarn/cache"],
        services: [
          {
            name: "postgres",
            image: "postgres:17-alpine",
            ports: [5432],
            env: { POSTGRES_PASSWORD: "test" },
          },
        ],
      }),
      LORE,
    );
    expect(spec.kind).toBe("ci");
    expect(laneOf(spec)).toBe("write");
  });

  it("rejects reserved env/secret names, path traversal, and invalid fields", () => {
    for (const badEnv of [
      "PATH",
      "HOME",
      "USER",
      "LOGNAME",
      "LD_PRELOAD",
      "LD_LIBRARY_PATH",
      "DYLD_INSERT_LIBRARIES",
      "GIT_CONFIG_PARAMETERS",
      "BAY_SECRET",
    ]) {
      expect(() =>
        parseJobSpec(ciSpec({ env: { [badEnv]: "x" } }), LORE),
      ).toThrow(JobSpecError);
      expect(() =>
        parseJobSpec(ciSpec({ secrets: { [badEnv]: "x" } }), LORE),
      ).toThrow(JobSpecError);
    }

    expect(() =>
      parseJobSpec(
        ciSpec({ steps: [{ name: "Bad", run: "ls", cwd: "../escape" }] }),
        LORE,
      ),
    ).toThrow(JobSpecError);
    expect(() =>
      parseJobSpec(
        ciSpec({ steps: [{ name: "Bad", run: "ls", cwd: "/etc" }] }),
        LORE,
      ),
    ).toThrow(JobSpecError);
    expect(() =>
      parseJobSpec(ciSpec({ cachePaths: ["../outside"] }), LORE),
    ).toThrow(JobSpecError);
    expect(() =>
      parseJobSpec(ciSpec({ cachePaths: ["/tmp/cache"] }), LORE),
    ).toThrow(JobSpecError);
    expect(() =>
      parseJobSpec(ciSpec({ parentCommandId: "not-a-uuid" }), LORE),
    ).toThrow(JobSpecError);
    expect(() => parseJobSpec(ciSpec({ steps: [] }), LORE)).toThrow(
      JobSpecError,
    );
    expect(() => parseJobSpec(ciSpec({ lane: "read" }), LORE)).toThrow(
      JobSpecError,
    );

    // OCI service image validation (#Q5731)
    for (const badImage of [
      "../containers/json",
      "postgres:17#fragment",
      "postgres:17?all=1",
      "postgres:17&foo=bar",
      "postgres%2f..",
      "postgres:1..2",
      "postgres:17 alpine",
      "",
    ]) {
      expect(() =>
        parseJobSpec(
          ciSpec({
            services: [{ name: "db", image: badImage, ports: [5432] }],
          }),
          LORE,
        ),
      ).toThrow(JobSpecError);
    }
    for (const goodImage of [
      "postgres:17-alpine",
      "ghcr.io/alepha-dev/lore:1.2.3",
      "localhost:5000/org/app:v1.0@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    ]) {
      expect(() =>
        parseJobSpec(
          ciSpec({
            services: [{ name: "db", image: goodImage, ports: [5432] }],
          }),
          LORE,
        ),
      ).not.toThrow();
    }
  });
});

describe("Multi-secret StreamRedactor and JobLog (#Q5505)", () => {
  it("redacts multiple secrets longest-first and across chunk boundaries", () => {
    const redactor = new StreamRedactor(["abc", "abcdef", "", "xyz123"]);
    const out1 = redactor.write("prefix abc");
    const out2 = redactor.write("def mid xy");
    const out3 = redactor.write("z123 tail abc!");
    const out4 = redactor.flush();
    expect(out1 + out2 + out3 + out4).toBe(
      "prefix [redacted] mid [redacted] tail [redacted]!",
    );
    expect(
      StreamRedactor.redactString("token=abcdef and xyz123", [
        "abc",
        "abcdef",
        "xyz123",
      ]),
    ).toBe("token=[redacted] and [redacted]");
  });
});

describe("DockerClient multi-port loopback bindings (#Q5505)", () => {
  it("maps hostPort 0 and omitted hostPort to ephemeral 127.0.0.1:0", () => {
    const body = DockerClient.createBody({
      key: "ci-test-postgres",
      image: "postgres:17-alpine",
      env: { POSTGRES_PASSWORD: "test" },
      mounts: [],
      noRestart: true,
      ports: [{ containerPort: 5432, hostPort: 0 }, { containerPort: 6379 }],
      extraLabels: { [DockerClient.CI_JOB_LABEL]: CHILD_CMD },
    });
    expect(body.ExposedPorts).toEqual({ "5432/tcp": {}, "6379/tcp": {} });
    expect(body.HostConfig.PortBindings).toEqual({
      "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }],
      "6379/tcp": [{ HostIp: "127.0.0.1", HostPort: "0" }],
    });
    expect(body.HostConfig.RestartPolicy).toEqual({ Name: "no" });
    expect(body.Labels[DockerClient.CI_JOB_LABEL]).toBe(CHILD_CMD);
  });
});

describe("CiDispatcher execution, caches, redaction, and services (#Q5505)", () => {
  it("runs sequential steps with ::group:: markers, redacts secrets, persists caches, and removes worktree", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-test-")));
    try {
      const { origin, sha } = await createLocalGitRepo(base);
      const { alepha, runner } = await bootBay(base);
      try {
        const ci = alepha.inject(CiDispatcher);
        const logDir = join(base, "log1");
        const log = new JobLog("job-1", logDir);
        const secretA = "super-secret-alpha-999";
        const secretB = "super-secret-beta-888";
        log.redact([secretA, secretB]);

        const spec = parseJobSpec(
          ciSpec({
            source: { mode: "read", repository: origin, ref: sha },
            env: { GREETING: "hi-ci" },
            secrets: { SECRET_A: secretA, SECRET_B: secretB },
            cachePaths: [".cache-dir"],
            steps: [
              {
                name: "Inspect & Cache",
                run: 'cat hello.txt; echo "$GREETING $SECRET_A $SECRET_B" >&2; echo "cached-v1" > .cache-dir/stamp.txt',
              },
              {
                name: "Second Step",
                run: "cat .cache-dir/stamp.txt",
              },
            ],
          }),
          LORE,
          { allowLocalRepositories: true },
        ) as CiJobSpec;

        const outcome = await ci.run({
          id: "job-1",
          spec,
          log,
          input: new JobInput(),
          signal: new AbortController().signal,
          dataDir: join(base, "data"),
        });

        expect(outcome.exitCode).toBe(0);
        expect(outcome.commit).toBe(sha);
        expect(outcome.ciSteps).toHaveLength(2);
        expect(outcome.ciSteps?.[0]?.status).toBe("succeeded");
        expect(outcome.ciSteps?.[0]?.exitCode).toBe(0);
        expect(outcome.ciSteps?.[1]?.status).toBe("succeeded");

        const stdout = await readFile(log.path("stdout"), "utf8");
        expect(stdout).toContain("::group::0:Inspect & Cache\n");
        expect(stdout).toContain("hello world");
        expect(stdout).toContain("hi-ci [redacted] [redacted]");
        expect(stdout).not.toContain(secretA);
        expect(stdout).not.toContain(secretB);
        expect(stdout).toContain("::endgroup::0:0:");
        expect(stdout).toContain("::group::1:Second Step\n");
        expect(stdout).toContain("cached-v1");

        // Ephemeral worktree was unconditionally removed.
        expect(existsSync(join(base, "jobs", "acme", "ci-job-1"))).toBe(false);

        // Run a second job and verify cache persisted.
        const log2 = new JobLog("job-2", join(base, "log2"));
        const spec2 = parseJobSpec(
          ciSpec({
            source: { mode: "read", repository: origin, ref: sha },
            cachePaths: [".cache-dir"],
            steps: [{ name: "Read Cache", run: "cat .cache-dir/stamp.txt" }],
          }),
          LORE,
          { allowLocalRepositories: true },
        ) as CiJobSpec;
        const outcome2 = await ci.run({
          id: "job-2",
          spec: spec2,
          log: log2,
          input: new JobInput(),
          signal: new AbortController().signal,
          dataDir: join(base, "data"),
        });
        expect(outcome2.exitCode).toBe(0);
        expect(await readFile(log2.path("stdout"), "utf8")).toContain(
          "cached-v1",
        );

        // WorkspaceCleaner.gc prunes orphaned ci-* worktrees and stale .ci-cache.
        const user = await runner.jobsUser();
        const orphanCi = join(base, "jobs", "acme", "ci-orphan-99");
        await mkdir(orphanCi, { recursive: true });
        await writeFile(join(orphanCi, "junk.txt"), "junk");
        const cacheRoot = alepha.inject(GitCli).ciCacheDir(user, "acme", "web");
        const past = new Date(Date.now() - 10 * 86_400_000);
        for (const entry of GitCli.listDir(cacheRoot)) {
          await utimes(join(cacheRoot, entry), past, past);
        }
        const gc = await alepha
          .inject(Workspaces)
          .gc(user, { ttlMs: 86_400_000 });
        expect(gc.workspaces.some((w) => w.includes("ci-orphan-99"))).toBe(
          true,
        );
        expect(gc.workspaces.some((w) => w.includes(".ci-cache"))).toBe(true);
        expect(existsSync(orphanCi)).toBe(false);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("runs a job's steps with a temp folder of its own, removed when it ends or fails (#Q6209)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-temp-")));
    try {
      const { origin, sha } = await createLocalGitRepo(base);
      const { alepha, paths } = await bootBay(base);
      try {
        const runners = alepha.inject(Runners);
        (runners as any).dataDir = paths.dataDir;
        (runners as any).env.BAY_ALLOW_LOCAL_REPOSITORIES = "1";
        const seen = join(base, "seen");
        const run = async (id: string, last: string) => {
          // Not awaited: it then waits on a link this test has not.
          void (runners as any).jobRun(id, {
            api: {
              machineJob: async () =>
                ciSpec({
                  source: { mode: "read", repository: origin, ref: sha },
                  steps: [
                    {
                      name: "One",
                      run: `echo kept > "$TMPDIR/file"; echo "$TMPDIR $TMP $TEMP" > ${seen}`,
                    },
                    {
                      name: "Two",
                      run: `cat "$TMPDIR/file" >> ${seen}; ${last}`,
                    },
                  ],
                }),
              machineResult: async () => ({}),
            } as any,
            ack: () => {},
          });
          while (!(runners as any).outcome(id)) await Bun.sleep(20);
          const [dirs, kept] = (await readFile(seen, "utf8"))
            .trim()
            .split("\n");
          expect(kept).toBe("kept");
          const [dir, ...same] = dirs!.split(" ");
          expect(same).toEqual([dir!, dir!]);
          expect(dir).toStartWith(join(base, "jobs", JobTemps.DIR));
          await alepha.inject(JobTemps).settled();
          expect(existsSync(dir!)).toBe(false);
          return (runners as any).outcome(id).status;
        };
        expect(await run(PARENT_CMD, "true")).toBe("done");
        expect(await run(CHILD_CMD, "exit 3")).toBe("failed");
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("builds an app under the repository's name, the same at every run (#Q6059)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-name-")));
    try {
      const { origin, sha } = await createLocalGitRepo(
        base,
        {
          "package.json": JSON.stringify({ private: true, type: "module" }),
          "src/main.server.ts": `import { Alepha } from "alepha";
console.log("bundle=" + Alepha.create().name);
`,
        },
        // The project was renamed since: its URL changed, its repository's
        // name did not.
        "renamed",
      );
      const { alepha, runner } = await bootBay(base, {
        path: pathWithNode(),
      });
      try {
        const modules = join(import.meta.dir, "../../node_modules");
        const manifest = `node -p '"manifest=" + JSON.parse(require("fs").readFileSync("dist/manifest.json")).project'`;
        const user = await runner.jobsUser();
        for (const id of ["job-name-1", "job-name-2"]) {
          const log = new JobLog(id, join(base, id));
          const outcome = await alepha.inject(CiDispatcher).run({
            id,
            spec: parseJobSpec(
              ciSpec({
                repoSlug: "my-app",
                source: { mode: "read", repository: origin, ref: sha },
                steps: [
                  {
                    name: "Build",
                    run: `ln -s "${modules}" node_modules
node_modules/.bin/alepha build --runtime node
${manifest}
node dist/index.node.js`,
                  },
                ],
              }),
              LORE,
              { allowLocalRepositories: true },
            ) as CiJobSpec,
            log,
            input: new JobInput(),
            signal: new AbortController().signal,
            dataDir: join(base, "data"),
            onPrepared: () => {
              // A running job's checkout is a worktree, one folder down.
              const listed = alepha.inject(Workspaces).list(user);
              expect(listed.find((it) => it.name === `ci-${id}`)?.kind).toBe(
                "worktree",
              );
            },
          });
          const out = await readFile(log.path("stdout"), "utf8");
          expect(out).toContain("manifest=my-app\n");
          expect(out).toContain("bundle=my-app\n");
          expect(outcome.exitCode).toBe(0);
          expect(existsSync(join(base, "jobs", "acme", `ci-${id}`))).toBe(
            false,
          );
        }
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 60_000);

  it("names the checkout as a clone of the repository does (#Q6059)", () => {
    for (const [repository, name] of [
      ["https://lore.example.app/git/acme/web.git", "web"],
      ["https://github.com/acme/My.App", "My.App"],
      ["https://gitlab.example.app/group/sub/api.git/", "api"],
      ["git@github.com:api.git", "api"],
      ["https://example.app/..", undefined],
      ["https://example.app/.git", undefined],
    ] as const) {
      expect(GitCli.repositoryName(repository)).toBe(name);
    }
  });

  it("shows a job the remote's tags only: never one an earlier run made and did not push, always one it pushed (#Q6098)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-test-")));
    try {
      const { origin } = await createLocalGitRepo(base);
      const { alepha } = await bootBay(base);
      try {
        expect(
          alepha.inject(ConfigStore).current.runners.fetchTtlSeconds,
        ).toBeGreaterThan(60);
        const run = async (id: string, script: string) => {
          const log = new JobLog(id, join(base, id));
          const outcome = await alepha.inject(CiDispatcher).run({
            id,
            spec: parseJobSpec(
              ciSpec({
                source: { mode: "read", repository: origin, ref: "main" },
                steps: [{ name: "Release", run: script }],
              }),
              LORE,
              { allowLocalRepositories: true },
            ) as CiJobSpec,
            log,
            input: new JobInput(),
            signal: new AbortController().signal,
            dataDir: join(base, "data"),
          });
          const stdout = await readFile(log.path("stdout"), "utf8");
          expect(outcome.exitCode).toBe(0);
          return stdout;
        };
        const tags = 'echo "tags=[$(git tag | xargs)]"';

        // A dry run tags its checkout and pushes nothing.
        expect(await run("dry", `${tags}; git tag 0.2.0; ${tags}`)).toContain(
          "tags=[0.2.0]",
        );

        // The real run, at once, still finds no tag, and pushes its own. The
        // identity it configures stays its own too.
        const real = await run(
          "real",
          `${tags}; git config user.name Robot; git tag 0.2.0; git push --quiet origin 0.2.0; git rev-parse --abbrev-ref origin/HEAD`,
        );
        expect(real).toContain("tags=[]");
        expect(real).toContain("origin/main");

        // The next one, at once again, reads the tag that was pushed.
        const next = await run(
          "next",
          `${tags}; echo "name=[$(git config --local user.name)]"`,
        );
        expect(next).toContain("tags=[0.2.0]");
        expect(next).toContain("name=[]");
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 20_000);

  it("shows a job the remote's branches only: never one an agent has on this machine (#Q6119)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-test-")));
    try {
      const { origin } = await createLocalGitRepo(base);
      const { alepha, runner } = await bootBay(base);
      try {
        const workspaces = alepha.inject(Workspaces);
        const user = await runner.jobsUser();
        const prepare = (id: string) =>
          workspaces.prepareCi(
            { user },
            id,
            parseJobSpec(
              ciSpec({
                source: { mode: "read", repository: origin, ref: "main" },
              }),
              LORE,
              { allowLocalRepositories: true },
            ) as CiJobSpec,
            new JobLog(id, join(base, id)),
          );
        const git = (dir: string, ...args: string[]) =>
          execFileSync("git", ["-C", dir, ...args], {
            encoding: "utf8",
          }).trim();

        await (await prepare("first")).release();
        // An agent's branch lives in the mirror until it is pushed. One of the
        // remote's sits under the same name.
        const { dir: mirror } = await alepha
          .inject(GitCli)
          .resolveCiMirrorDir({ user }, "acme", origin, "web");
        git(mirror, "branch", "release", "refs/remotes/origin/main");
        git(origin, "branch", "release/1", "main");

        const second = await prepare("second");
        expect(
          git(
            second.dir,
            "for-each-ref",
            "--format=%(refname)",
            "refs/remotes",
          ).split("\n"),
        ).toEqual([
          "refs/remotes/origin/HEAD",
          "refs/remotes/origin/main",
          "refs/remotes/origin/release/1",
        ]);
        await second.release();
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 20_000);

  it("does not let a job that starts take the tag of one that runs (#Q6098)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-test-")));
    try {
      const { origin } = await createLocalGitRepo(base);
      const { alepha, runner } = await bootBay(base);
      try {
        const workspaces = alepha.inject(Workspaces);
        const user = await runner.jobsUser();
        const prepare = (id: string) =>
          workspaces.prepareCi(
            { user },
            id,
            parseJobSpec(
              ciSpec({
                source: { mode: "read", repository: origin, ref: "main" },
              }),
              LORE,
              { allowLocalRepositories: true },
            ) as CiJobSpec,
            new JobLog(id, join(base, id)),
          );
        const tagsOf = (dir: string) =>
          execFileSync("git", ["-C", dir, "tag"], { encoding: "utf8" }).trim();

        const first = await prepare("first");
        execFileSync("git", ["-C", first.dir, "tag", "1.0.0"]);
        const second = await prepare("second");
        expect(tagsOf(second.dir)).toBe("");
        expect(tagsOf(first.dir)).toBe("1.0.0");
        expect(
          workspaces
            .list(user)
            .filter((it) => it.kind === "worktree")
            .map((it) => it.name)
            .toSorted(),
        ).toEqual(["ci-first", "ci-second"]);
        await first.release();
        await second.release();
        expect(existsSync(join(base, "jobs", "acme", "ci-first"))).toBe(false);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 20_000);

  it("gives a job its cached node_modules as a real folder, kept only when it passed (#Q5938)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-nm-")));
    try {
      const { origin, sha } = await createLocalGitRepo(base);
      const { alepha, runner } = await bootBay(base, {
        path: pathWithNode(),
      });
      try {
        const ci = alepha.inject(CiDispatcher);
        let count = 0;
        const run = async (script: string) => {
          const id = `job-nm-${++count}`;
          const log = new JobLog(id, join(base, id));
          const outcome = await ci.run({
            id,
            spec: parseJobSpec(
              ciSpec({
                source: { mode: "read", repository: origin, ref: sha },
                cachePaths: ["node_modules"],
                steps: [{ name: "Run", run: script }],
              }),
              LORE,
              { allowLocalRepositories: true },
            ) as CiJobSpec,
            log,
            input: new JobInput(),
            signal: new AbortController().signal,
            dataDir: join(base, "data"),
          });
          return {
            code: outcome.exitCode,
            out: await readFile(log.path("stdout"), "utf8"),
          };
        };
        // What an install with workspaces writes: a hoisted dependency, and
        // a relative link to the workspace. The workspace is the checkout's.
        const workspace = `mkdir -p packages/lib
echo '{"name":"lib","main":"index.js"}' > packages/lib/package.json
echo 'module.exports = "lib"' > packages/lib/index.js
`;
        const install = `${workspace}
mkdir -p node_modules/a node_modules/b
echo 'module.exports = "a+" + require("b")' > node_modules/a/index.js
echo 'module.exports = "b"' > node_modules/b/index.js
ln -s ../packages/lib node_modules/lib
`;
        const use = `node -e 'console.log("got", require("a"), require("lib"))'`;

        const cold = await run(`test ! -e node_modules\n${install}${use}`);
        expect(cold.out).toContain("got a+b lib");
        expect(cold.code).toBe(0);

        // From the cache: a folder of the checkout, not a link out of it.
        const warm = await run(
          `test -d node_modules && test ! -L node_modules\n${workspace}${use}`,
        );
        expect(warm.out).toContain("got a+b lib");
        expect(warm.code).toBe(0);

        // Two at once: one holds it, the other installs for itself.
        const attach = `${workspace}if [ -e node_modules ]; then echo warm; else echo cold; ${install.replaceAll("\n", "\n ")} fi\nsleep 1\n${use}`;
        const both = await Promise.all([run(attach), run(attach)]);
        expect(both.map((it) => it.code)).toEqual([0, 0]);
        expect(
          new Set(both.map((it) => /^(warm|cold)$/m.exec(it.out)?.[1])),
        ).toEqual(new Set(["cold", "warm"]));

        // What a failed job leaves may be half an install: not kept.
        expect((await run("rm -rf node_modules/b; exit 3")).code).toBe(3);
        expect((await run("test ! -e node_modules")).code).toBe(0);
        const cacheRoot = alepha
          .inject(GitCli)
          .ciCacheDir(await runner.jobsUser(), "acme", "web");
        expect(GitCli.listDir(cacheRoot)).toEqual([]);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  }, 30_000);

  it("stops on failing step, marks remaining skipped, and tears down Docker services on failure", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-svc-")));
    try {
      const { origin, sha } = await createLocalGitRepo(base);
      const { alepha } = await bootBay(base);
      try {
        const docker = alepha.inject(DockerClient);
        const created: string[] = [];
        const removed: string[] = [];
        docker.create = async (name) => {
          created.push(name);
        };
        docker.publishedPorts = async () => new Map([[5432, 45432]]);
        docker.waitHealthy = async () => ({ declared: true });
        docker.removeContainer = async (name, options) => {
          expect(options).toEqual({ volumes: true });
          removed.push(name);
        };
        const ci = alepha.inject(CiDispatcher);
        ci.dockerSocketExists = () => true;

        const log = new JobLog("job-fail", join(base, "log-fail"));
        const spec = parseJobSpec(
          ciSpec({
            source: { mode: "read", repository: origin, ref: sha },
            services: [
              { name: "db", image: "postgres:17-alpine", ports: [5432] },
            ],
            steps: [
              {
                name: "Check Service Env",
                run: 'echo "HOST=$SERVICES_DB_HOST PORT=$SERVICES_DB_PORT_5432"; echo "boom failure" >&2; exit 2',
              },
              {
                name: "Never Runs",
                run: "echo should-not-run",
              },
            ],
          }),
          LORE,
          { allowLocalRepositories: true },
        ) as CiJobSpec;

        const outcome = await ci.run({
          id: "job-fail",
          spec,
          log,
          input: new JobInput(),
          signal: new AbortController().signal,
          dataDir: join(base, "data"),
        });

        expect(outcome.exitCode).toBe(2);
        expect(outcome.errorResult).toContain("boom failure");
        expect(outcome.ciSteps?.[0]?.status).toBe("failed");
        expect(outcome.ciSteps?.[0]?.exitCode).toBe(2);
        expect(outcome.ciSteps?.[1]?.status).toBe("skipped");

        const stdout = await readFile(log.path("stdout"), "utf8");
        expect(stdout).toContain("HOST=127.0.0.1 PORT=45432");
        expect(stdout).not.toContain("should-not-run");

        // Service container created and torn down unconditionally in finally.
        expect(created).toHaveLength(1);
        expect(removed).toEqual(created);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("supports parentCommandId write-slot inheritance and aborts child on parent exit", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-parent-")));
    try {
      const { alepha, paths } = await bootBay(base);
      try {
        const runners = alepha.inject(Runners);
        const ledger = alepha.inject(Ledger);
        // Set dataDir directly on Runners for unit test isolation.
        (runners as any).dataDir = paths.dataDir;

        let parentRelease!: () => void;
        const parentGate = new Promise<void>((r) => {
          parentRelease = r;
        });
        let childStarted!: () => void;
        const childStartedPromise = new Promise<void>((r) => {
          childStarted = r;
        });
        let childSignalAborted = false;

        runners.dispatcher({
          kinds: ["agent"],
          run: async () => {
            await parentGate;
            return { exitCode: 0 };
          },
        });
        runners.dispatcher({
          kinds: ["ci"],
          run: async (job) => {
            childStarted();
            await new Promise<void>((resolveWait) => {
              if (job.signal.aborted) {
                childSignalAborted = true;
                resolveWait();
                return;
              }
              job.signal.addEventListener("abort", () => {
                childSignalAborted = true;
                resolveWait();
              });
            });
            return { exitCode: 1 };
          },
        });

        const specs: Record<string, Record<string, unknown>> = {
          [PARENT_CMD]: {
            kind: "agent",
            agent: "claude",
            project: "acme",
            workspace: "q1",
            source: {
              mode: "write",
              repository: "https://lore.example.app/git/acme/web.git",
              branch: "lore/q1",
            },
            key: "ak_lorejob_1234567890abcdef",
            mcpUrl: `${LORE}/mcp`,
            prompt: "work",
            timeoutSeconds: 600,
          },
          [CHILD_CMD]: ciSpec({ parentCommandId: PARENT_CMD }),
        };

        const acks: Array<{ id: string; status: string; step?: string }> = [];
        const makeCtx = (id: string) => ({
          api: {
            machineJob: async () => specs[id],
            machineResult: async () => ({}),
          } as any,
          ack: (status: string, extra?: { step?: string }) => {
            acks.push({ id, status, step: extra?.step });
          },
        });

        // Start parent write job (takes the 1 write slot).
        const parentRun = (runners as any).jobRun(
          PARENT_CMD,
          makeCtx(PARENT_CMD),
        );
        // Wait until parent is registered in running.
        while (!runners.runningIds().includes(PARENT_CMD)) {
          await Bun.sleep(5);
        }

        // Start child CI job inheriting parent's write slot — must NOT get busy!
        const childRun = (runners as any).jobRun(CHILD_CMD, makeCtx(CHILD_CMD));
        await childStartedPromise;
        expect(runners.runningIds()).toContain(CHILD_CMD);
        // Both parent and child are tracked in Ledger.
        expect(ledger.running()).toContain(`job ${PARENT_CMD}`);
        expect(ledger.running()).toContain(`job ${CHILD_CMD}`);

        // End parent -> child must be aborted automatically!
        parentRelease();
        await Promise.all([parentRun, childRun]);
        expect(childSignalAborted).toBe(true);
        expect(
          acks.some((a) => a.id === CHILD_CMD && a.step === GitCli.STEP_BUSY),
        ).toBe(false);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("URL-encodes Docker Engine image paths and aborts in-flight pulls via AbortSignal (#Q5731)", async () => {
    const calls: Array<{ method: string; url: string; signal?: AbortSignal }> =
      [];
    const fakeHttp = {
      fetchRaw: async (
        url: string,
        init: { method?: string; signal?: AbortSignal },
      ) => {
        calls.push({
          method: init.method ?? "GET",
          url,
          signal: init.signal,
        });
        if (url.includes("/images/create")) {
          await new Promise<void>((resolveWait, rejectWait) => {
            if (init.signal?.aborted) {
              rejectWait(new Error("aborted"));
              return;
            }
            init.signal?.addEventListener("abort", () => {
              rejectWait(new Error("aborted"));
            });
            setTimeout(resolveWait, 10_000);
          });
          return new Response("", { status: 200 });
        }
        if (init.method === "GET" && url.includes("/images/")) {
          return new Response("not found", { status: 404 });
        }
        return new Response("", { status: 200 });
      },
    };
    const docker = new DockerClient("/tmp/fake.sock", fakeHttp as any);

    await docker.removeImage("ghcr.io/alepha-dev/lore:1.0.0");
    expect(calls[0]?.url).toBe(
      `http://docker/v${DockerClient.DOCKER_API_VERSION}/images/${encodeURIComponent("ghcr.io/alepha-dev/lore:1.0.0")}`,
    );

    const ac = new AbortController();
    const pullPromise = docker.ensureImage(
      "ghcr.io/alepha-dev/lore:1.0.0",
      undefined,
      ac.signal,
    );
    await Bun.sleep(10);
    ac.abort("cancel");
    await expect(pullPromise).rejects.toThrow("aborted");

    expect(calls[1]?.url).toBe(
      `http://docker/v${DockerClient.DOCKER_API_VERSION}/images/${encodeURIComponent("ghcr.io/alepha-dev/lore:1.0.0")}/json`,
    );
    expect(calls[2]?.url).toContain("/images/create?");
    expect(calls[2]?.signal).toBe(ac.signal);
  });

  it("rejects checkout-root and symlinked-ancestor cachePaths without creating outside directories (#Q5731)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-cache-")));
    try {
      const outside = join(base, "outside");
      const checkout = join(base, "checkout");
      await mkdir(outside, { recursive: true });
      await mkdir(checkout, { recursive: true });
      await symlink(outside, join(checkout, "escape"));

      const { alepha, runner } = await bootBay(base);
      try {
        const ci = alepha.inject(CiDispatcher);
        const user = await runner.jobsUser();
        const log = new JobLog("job-cache", join(base, "log"));

        // Checkout root "." must be rejected before touching checkout.
        const rootSpec = {
          ...(parseJobSpec(ciSpec(), LORE) as CiJobSpec),
          cachePaths: ["."],
        };
        await expect(
          (ci as any).attachCaches(user, rootSpec, checkout, log),
        ).rejects.toThrow(/escapes or targets the checkout directory/i);
        expect(existsSync(checkout)).toBe(true);

        // Symlinked ancestor "escape/sub/dir" must fail BEFORE mkdir -p creates outside/sub.
        const symSpec = {
          ...(parseJobSpec(ciSpec(), LORE) as CiJobSpec),
          cachePaths: ["escape/sub/dir"],
        };
        await expect(
          (ci as any).attachCaches(user, symSpec, checkout, log),
        ).rejects.toThrow(/traverses a symbolic link/i);
        expect(existsSync(join(outside, "sub"))).toBe(false);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("hardens CI service containers with dropCapabilities, nanoCpus, and passes job.signal (#Q5731)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-hard-")));
    try {
      const { origin, sha } = await createLocalGitRepo(base);
      const { alepha } = await bootBay(base);
      try {
        const docker = alepha.inject(DockerClient);
        let capturedSpec: any;
        let capturedSignal: AbortSignal | undefined;
        docker.create = async (_name, spec, signal) => {
          capturedSpec = spec;
          capturedSignal = signal;
        };
        docker.publishedPorts = async () => new Map([[5432, 45432]]);
        docker.waitHealthy = async () => ({ declared: true });
        docker.removeContainer = async () => {};

        const ci = alepha.inject(CiDispatcher);
        ci.dockerSocketExists = () => true;
        const ac = new AbortController();
        const spec = parseJobSpec(
          ciSpec({
            source: { mode: "read", repository: origin, ref: sha },
            services: [
              { name: "db", image: "postgres:17-alpine", ports: [5432] },
            ],
            steps: [{ name: "OK", run: "echo ok" }],
          }),
          LORE,
          { allowLocalRepositories: true },
        ) as CiJobSpec;

        const outcome = await ci.run({
          id: "job-hard",
          spec,
          log: new JobLog("job-hard", join(base, "log-hard")),
          input: new JobInput(),
          signal: ac.signal,
          dataDir: join(base, "data"),
        });

        expect(outcome.exitCode).toBe(0);
        expect(capturedSpec.dropCapabilities).toBe(true);
        expect(capturedSpec.addCapabilities).toEqual(
          CiDispatcher.SERVICE_ADD_CAPABILITIES,
        );
        expect(capturedSpec.nanoCpus).toBeGreaterThan(0);
        expect(capturedSignal).toBe(ac.signal);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("bounds concurrent child CI jobs per parent in Runners (#Q5731)", async () => {
    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-cap-")));
    try {
      const { alepha, paths } = await bootBay(base);
      try {
        const runners = alepha.inject(Runners);
        (runners as any).dataDir = paths.dataDir;
        runners.maxChildrenPerParent = 2;

        let releaseParent!: () => void;
        const parentGate = new Promise<void>((r) => {
          releaseParent = r;
        });
        const childGates: Array<() => void> = [];
        let startedChildren = 0;

        runners.dispatcher({
          kinds: ["agent"],
          run: async () => {
            await parentGate;
            return { exitCode: 0 };
          },
        });
        runners.dispatcher({
          kinds: ["ci"],
          run: async () => {
            startedChildren++;
            await new Promise<void>((r) => {
              childGates.push(r);
            });
            return { exitCode: 0 };
          },
        });

        const CHILD_1 = "0193a9c2-6c55-7000-8000-0000000000b1";
        const CHILD_2 = "0193a9c2-6c55-7000-8000-0000000000b2";
        const CHILD_3 = "0193a9c2-6c55-7000-8000-0000000000b3";
        const specs: Record<string, Record<string, unknown>> = {
          [PARENT_CMD]: {
            kind: "agent",
            agent: "claude",
            project: "acme",
            workspace: "q1",
            source: {
              mode: "write",
              repository: "https://lore.example.app/git/acme/web.git",
              branch: "lore/q1",
            },
            key: "ak_lorejob_1234567890abcdef",
            mcpUrl: `${LORE}/mcp`,
            prompt: "work",
            timeoutSeconds: 600,
          },
          [CHILD_1]: ciSpec({ parentCommandId: PARENT_CMD }),
          [CHILD_2]: ciSpec({ parentCommandId: PARENT_CMD }),
          [CHILD_3]: ciSpec({ parentCommandId: PARENT_CMD }),
        };
        const acks: Array<{ id: string; status: string; step?: string }> = [];
        const makeCtx = (id: string) => ({
          api: {
            machineJob: async () => specs[id],
            machineResult: async () => ({}),
          } as any,
          ack: (status: string, extra?: { step?: string }) => {
            acks.push({ id, status, step: extra?.step });
          },
        });

        const parentRun = (runners as any).jobRun(
          PARENT_CMD,
          makeCtx(PARENT_CMD),
        );
        while (!runners.runningIds().includes(PARENT_CMD)) {
          await Bun.sleep(5);
        }

        const c1 = (runners as any).jobRun(CHILD_1, makeCtx(CHILD_1));
        const c2 = (runners as any).jobRun(CHILD_2, makeCtx(CHILD_2));
        while (startedChildren < 2) {
          await Bun.sleep(5);
        }

        // 3rd child exceeds maxChildrenPerParent=2 -> rejected with STEP_BUSY.
        await (runners as any).jobRun(CHILD_3, makeCtx(CHILD_3));
        expect(
          acks.some((a) => a.id === CHILD_3 && a.step === GitCli.STEP_BUSY),
        ).toBe(true);

        for (const r of childGates) r();
        releaseParent();
        await Promise.all([parentRun, c1, c2]);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("runs an exclusive job as the only write job, and leaves the read lane alone (Lore #Q6816)", async () => {
    expect(parseJobSpec(ciSpec({ exclusive: true }), LORE)).toMatchObject({
      exclusive: true,
    });
    expect(
      "exclusive" in parseJobSpec(ciSpec({ exclusive: false }), LORE),
    ).toBe(false);
    for (const bad of [
      { exclusive: "yes" },
      { exclusive: true, parentCommandId: PARENT_CMD },
    ]) {
      expect(() => parseJobSpec(ciSpec(bad), LORE)).toThrow(JobSpecError);
    }

    const base = realpathSync(await mkdtemp(join(tmpdir(), "bay-ci-excl-")));
    try {
      const { alepha, paths } = await bootBay(base);
      try {
        const runners = alepha.inject(Runners);
        (runners as any).dataDir = paths.dataDir;
        alepha.inject(ConfigStore).current.runners.concurrency.write = 3;
        const gates = new Map<string, () => void>();
        runners.dispatcher({
          kinds: ["ci", "agent"],
          run: async ({ id }) => {
            await new Promise<void>((resolve) => gates.set(id, resolve));
            return { exitCode: 0 };
          },
        });
        const id = (n: number) => `0193a9c2-6c55-7000-8000-0000000000c${n}`;
        const specs: Record<string, Record<string, unknown>> = {
          [id(1)]: ciSpec(),
          [id(2)]: ciSpec({ exclusive: true }),
          [id(3)]: ciSpec({ exclusive: true }),
          [id(4)]: ciSpec(),
          [id(5)]: {
            kind: "agent",
            agent: "claude",
            project: "acme",
            workspace: "r1",
            key: "ak_lorejob_1234567890abcdef",
            mcpUrl: `${LORE}/mcp`,
            prompt: "read",
            timeoutSeconds: 600,
          },
        };
        const busy: Record<string, string> = {};
        const run = (n: number): Promise<void> =>
          (runners as any).jobRun(id(n), {
            api: {
              machineJob: async () => specs[id(n)],
              machineResult: async () => ({}),
            },
            ack: (_: string, extra?: { step?: string; reason?: string }) => {
              if (extra?.step === GitCli.STEP_BUSY) busy[id(n)] = extra.reason!;
            },
          });
        const started = async (n: number) => {
          while (!gates.has(id(n))) await Bun.sleep(5);
        };

        const ordinary = run(1);
        await started(1);
        await run(2);
        expect(busy[id(2)]).toContain("1 still run");
        gates.get(id(1))!();
        await ordinary;

        // Two pulled at once: one runs, the other is refused.
        delete busy[id(2)];
        const both = [run(2), run(3)];
        while (gates.size < 2) await Bun.sleep(5);
        await Bun.sleep(20);
        expect(Object.keys(busy)).toHaveLength(1);
        expect(runners.runningIds("write")).toHaveLength(1);
        const holder = runners.runningIds("write")[0]!;
        await run(4);
        expect(busy[id(4)]).toContain(
          `an exclusive job runs on this bay (${holder})`,
        );
        const reader = run(5);
        await started(5);
        expect(runners.runningIds("read")).toEqual([id(5)]);
        gates.get(holder)!();
        await Promise.all(both);

        const after = run(4);
        await started(4);
        gates.get(id(4))!();
        gates.get(id(5))!();
        await Promise.all([after, reader]);
      } finally {
        await alepha.stop();
      }
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
