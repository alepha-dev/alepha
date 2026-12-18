import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

async function createLocalGitRepo(base: string): Promise<{
  origin: string;
  sha: string;
}> {
  const origin = join(base, "origin.git");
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
  await writeFile(join(work, "hello.txt"), "hello world\n");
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

async function bootBay(base: string) {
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
        docker.removeContainer = async (name) => {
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
});
