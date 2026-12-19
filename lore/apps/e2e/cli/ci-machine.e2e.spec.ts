/**
 * End-to-end Lore CI loop against a real Bay runner (#Q5510, #E231):
 * - Creates a Lore Git repository, an encrypted CI secret, a `verify` DAG
 *   pipeline (`pull_request` trigger), and a `deploy` pipeline (`push` to
 *   `main` trigger).
 * - Connects a real Bay runner process to Lore over `/ws/machines`.
 * - Opens a PR -> verifies the `verify` DAG runs on Bay, redacts secrets in
 *   job logs, and turns PR `code_commit_statuses` green -> merges the PR via
 *   Lore's merge endpoint -> verifies the default-branch `push` trigger fires
 *   and completes the `deploy` pipeline automatically.
 *
 * Gated on `E2E_MACHINE === "1"` (run via `yarn e2e-machine`) so Docker-free
 * `yarn e2e-cli` stays green without requiring a Bay host runtime.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const LORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO_ROOT = resolve(LORE_ROOT, "..");
const LORE_DIR = join(LORE_ROOT, "apps", "lore");
const BAY_DIR = join(REPO_ROOT, "bay");
const PASSWORD = "GoodPassw0rd!";

interface Registry {
  prefix?: string;
  actions: Record<string, { path: string; method?: string }>;
}

interface Session {
  token: string;
  api: Registry;
}

interface Answer<T> {
  status: number;
  data: T;
  text: string;
}

interface Lore {
  url: string;
  dataDir: string;
  child: ChildProcess;
  log: (maxChars?: number) => string;
  fullLog: () => string;
}

const LOG_TAIL = 12_000;

const writeE2eLogs = (files: Record<string, string>) => {
  const logDir = process.env.E2E_LOG_DIR;
  if (!logDir) return;
  try {
    mkdirSync(logDir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(logDir, name), content);
    }
  } catch {}
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const until = async <T>(
  what: string,
  probe: () => Promise<T | undefined>,
  timeoutMs = 60_000,
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    await sleep(250);
  }
  throw new Error(
    `timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ""}`,
  );
};

const freePort = (): Promise<number> =>
  new Promise((done, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        done(typeof address === "object" && address ? address.port : 0),
      );
    });
  });

const bootLore = async (): Promise<Lore> => {
  if (!existsSync(join(LORE_DIR, "dist"))) {
    throw new Error("apps/lore/dist is missing: run `yarn build` first");
  }
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), "lore-ci-e2e-data-"));
  const child = spawn("bun", ["dist"], {
    cwd: LORE_DIR,
    env: {
      ...process.env,
      SERVER_PORT: String(port),
      SERVER_HOST: "127.0.0.1",
      DATABASE_URL: ":memory:",
      DATA_DIR: dataDir,
      APP_SECRET: "ci-machine-e2e-secret-01234567890123456789",
      REGISTRATION_IP_MAX_ATTEMPTS: "1000",
      LOG_FORMAT: "json",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));
  const url = `http://127.0.0.1:${port}`;
  await until("Lore to listen", async () => {
    if (child.exitCode !== null) {
      throw new Error(`Lore exited ${child.exitCode}:\n${output.slice(-3000)}`);
    }
    const res = await fetch(`${url}/readyz`, {
      signal: AbortSignal.timeout(1_000),
    });
    return res.ok ? true : undefined;
  });
  return {
    url,
    dataDir,
    child,
    log: (maxChars = LOG_TAIL) => output.slice(-maxChars),
    fullLog: () => output,
  };
};

const request = async <T = unknown>(
  lore: Lore,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<Answer<T>> => {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${lore.url}${path}`, { method, headers, body });
  const text = await res.text();
  let data = undefined as T;
  try {
    data = JSON.parse(text) as T;
  } catch {}
  return { status: res.status, data, text };
};

const call = <T = unknown>(
  lore: Lore,
  session: Session,
  action: string,
  options: {
    params?: Record<string, string | number>;
    query?: Record<string, string | number>;
    body?: unknown;
  } = {},
): Promise<Answer<T>> => {
  const entry = session.api.actions[action];
  if (!entry) throw new Error(`no API action named ${action}`);
  let path = entry.path;
  for (const [key, value] of Object.entries(options.params ?? {})) {
    path = path.replace(`:${key}`, encodeURIComponent(String(value)));
  }
  const qs = options.query
    ? `?${new URLSearchParams(
        Object.entries(options.query).map(([k, v]) => [k, String(v)]),
      ).toString()}`
    : "";
  return request<T>(
    lore,
    entry.method ?? "GET",
    `${session.api.prefix ?? "/api"}${path}${qs}`,
    { token: session.token, body: options.body },
  );
};

const ok = async <T>(promise: Promise<Answer<T>>): Promise<T> => {
  const res = await promise;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`${res.status}: ${res.text}`);
  }
  return res.data;
};

const signUp = async (lore: Lore): Promise<Session> => {
  const stamp = Date.now();
  const email = `ci-owner-${stamp}@example.app`;
  const intent = await ok<{ intentId: string }>(
    request(lore, "POST", "/api/users/register", {
      body: { email, password: PASSWORD, username: `ciowner${stamp % 1e5}` },
    }),
  );
  await ok(
    request(lore, "POST", "/api/users/register/complete", {
      body: { intentId: intent.intentId },
    }),
  );
  const tokens = await ok<{ access_token: string; api: Registry }>(
    request(lore, "POST", "/_auth/token?provider=credentials", {
      body: { username: email, password: PASSWORD },
    }),
  );
  return { token: tokens.access_token, api: tokens.api };
};

describe.skipIf(process.env.E2E_MACHINE !== "1")(
  "Lore CI end-to-end on real Bay machine (#Q5510)",
  () => {
    let dir = "";
    let lore: Lore | undefined;
    let bayProc: ChildProcess | undefined;
    let bayLog = "";

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "lore-ci-e2e-"));
      lore = await bootLore();
    }, 90_000);

    afterAll(async () => {
      writeE2eLogs({
        "ci-machine-bay.log": bayLog,
        "ci-machine-lore.log": lore?.fullLog() ?? "",
      });
      bayProc?.kill("SIGTERM");
      lore?.child.kill("SIGKILL");
      if (dir) rmSync(dir, { recursive: true, force: true });
      if (lore) rmSync(lore.dataDir, { recursive: true, force: true });
    });

    it("runs verify DAG on Bay, redacts secrets, gates PR green, and triggers deploy on merge", async () => {
      const server = lore!;
      const owner = await signUp(server);

      // 1. Create project with build & ship capabilities + Lore Git repo.
      const proj = await ok<{ id: number; slug: string }>(
        call(server, owner, "createProject", {
          body: {
            title: "CI E2E",
            capabilities: [
              { key: "build", options: {} },
              { key: "ship", options: { deploy: true, stacks: true } },
            ],
          },
        }),
      );

      await ok(
        call(server, owner, "createGitRepository", {
          params: { projectId: proj.id },
          body: { slug: "app", defaultBranch: "main" },
        }),
      );

      // 2. Enroll a real Bay machine against Lore with runners enabled.
      const minted = await ok<{
        machine: { id: string; slug: string };
        enrolmentToken: string;
      }>(
        call(server, owner, "createMachine", {
          params: { projectId: proj.id },
          body: { slug: "ci-bay-1", label: "CI Bay" },
        }),
      );

      // Build Bay stamped at 1.3.0 (the minimum Bay version Lore CI dispatches
      // to, #Q5679): `bay/package.json` on main holds a placeholder 0.37.0
      // version that release.yml only replaces on the release runner.
      const bayDist = join(dir, "bay-dist");
      execFileSync(
        "bun",
        ["scripts/build.ts", "--version", "1.3.0", "--outdir", bayDist],
        { cwd: BAY_DIR, stdio: "pipe" },
      );
      const bayBin = join(bayDist, "bay.js");

      const bayHome = join(dir, "bay-home");
      const bayJobsDir = join(dir, "bay-jobs");
      mkdirSync(bayHome, { recursive: true });
      mkdirSync(bayJobsDir, { recursive: true });
      const bayEnv = {
        ...process.env,
        BAY_HOME: bayHome,
        LOG_FORMAT: "json",
      };
      for (const args of [
        [bayBin, "set", "lore:url", server.url, "--user"],
        [bayBin, "set", "lore:token", minted.enrolmentToken, "--user"],
        [bayBin, "set", "runners:enabled", "true", "--user"],
        [bayBin, "set", "runners:workDir", bayJobsDir, "--user"],
      ]) {
        execFileSync("bun", args, {
          cwd: BAY_DIR,
          env: bayEnv,
          stdio: "pipe",
        });
      }

      bayLog = "";
      bayProc = spawn("bun", [bayBin, "start", "--user", "--foreground"], {
        cwd: BAY_DIR,
        env: bayEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      bayProc.stdout?.on("data", (d) => (bayLog += d));
      bayProc.stderr?.on("data", (d) => (bayLog += d));

      // Wait for machine to come online and report runners inventory to Lore.
      let lastMachineDetail: unknown;
      await until(
        "Bay machine to come online with runners inventory",
        async () => {
          if (bayProc?.exitCode !== null && bayProc?.exitCode !== undefined) {
            throw new Error(
              `Bay exited ${bayProc.exitCode}:\n${bayLog.slice(-3000)}`,
            );
          }
          const detail = await ok<{
            id: string;
            online: boolean;
            inventory?: { runners?: { error?: string } };
          }>(
            call(server, owner, "getMachine", {
              params: { projectId: proj.id, machine: minted.machine.slug },
            }),
          );
          lastMachineDetail = detail;
          return detail.online && detail.inventory?.runners ? true : undefined;
        },
        45_000,
      ).catch((error) => {
        writeE2eLogs({
          "ci-machine-bay.log": bayLog,
          "ci-machine-lore.log": server.fullLog(),
          "ci-machine-state.json": JSON.stringify(
            { stage: "machine-online", machine: lastMachineDetail },
            null,
            2,
          ),
        });
        throw new Error(
          `${(error as Error).message}\nMachine: ${JSON.stringify(lastMachineDetail)}\nBay:\n${bayLog.slice(-LOG_TAIL)}\nLore:\n${server.log()}`,
        );
      });

      const collectDiagnostics = async (
        stage: string,
        pipeline: string,
        polledRuns: Array<{ id: string; status: string }> | undefined,
      ): Promise<string> => {
        const machine = await ok(
          call(server, owner, "getMachine", {
            params: { projectId: proj.id, machine: minted.machine.slug },
          }),
        ).catch((err) => ({ error: String(err) }));
        const runs =
          polledRuns ??
          (await ok<{ runs: Array<{ id: string; status: string }> }>(
            call(server, owner, "listCiRuns", {
              params: { projectId: proj.id, slug: "app" },
              query: { pipeline },
            }),
          )
            .then((r) => r.runs)
            .catch(() => []));
        const latestRun = runs[0]
          ? await ok<{
              id: string;
              status: string;
              jobs?: Array<{
                id: string;
                jobKey: string;
                status: string;
                exitCode?: number | null;
              }>;
            }>(
              call(server, owner, "getCiRun", {
                params: {
                  projectId: proj.id,
                  slug: "app",
                  runRef: runs[0].id,
                },
              }),
            ).catch((err) => ({ error: String(err) }))
          : undefined;
        const jobLogs: Record<string, unknown> = {};
        if (latestRun && "jobs" in latestRun && Array.isArray(latestRun.jobs)) {
          for (const job of latestRun.jobs) {
            jobLogs[job.jobKey] = await ok<{
              stdout?: string;
              stderr?: string;
            }>(
              call(server, owner, "getCiJobLogs", {
                params: { projectId: proj.id, slug: "app", jobId: job.id },
              }),
            ).catch((err) => ({ error: String(err) }));
          }
        }
        const snapshot = { stage, pipeline, machine, runs, latestRun, jobLogs };
        writeE2eLogs({
          "ci-machine-bay.log": bayLog,
          "ci-machine-lore.log": server.fullLog(),
          [`ci-machine-${stage}.json`]: JSON.stringify(snapshot, null, 2),
        });
        return [
          `Machine: ${JSON.stringify(machine)}`,
          `Runs: ${JSON.stringify(runs)}`,
          `LatestRun: ${JSON.stringify(latestRun)}`,
          `JobLogs: ${JSON.stringify(jobLogs)}`,
          `Bay:\n${bayLog.slice(-LOG_TAIL)}`,
          `Lore:\n${server.log()}`,
        ].join("\n");
      };

      // 3. Create an unprotected CI secret + verify (DAG) & deploy pipelines.
      const secretVal = "super-secret-ci-e2e-value-987654";
      await ok(
        call(server, owner, "setCiSecret", {
          params: { projectId: proj.id, name: "CI_TEST_SECRET" },
          body: { value: secretVal, protectedOnly: false },
        }),
      );

      await ok(
        call(server, owner, "createCiPipeline", {
          params: { projectId: proj.id, slug: "app" },
          body: {
            slug: "verify",
            name: "Verify",
            triggers: { pull_request: { branches: ["main"] } },
            jobs: {
              lint: {
                name: "Lint",
                secrets: ["CI_TEST_SECRET"],
                steps: [
                  {
                    name: "Check secret redaction",
                    run: 'echo "secret=$CI_TEST_SECRET"',
                  },
                ],
              },
              test: {
                name: "Test",
                needs: ["lint"],
                steps: [{ name: "Run tests", run: 'echo "all tests green"' }],
              },
            },
          },
        }),
      );

      await ok(
        call(server, owner, "createCiPipeline", {
          params: { projectId: proj.id, slug: "app" },
          body: {
            slug: "deploy",
            name: "Deploy",
            triggers: { push: { branches: ["main"] } },
            jobs: {
              ship: {
                name: "Ship",
                steps: [{ name: "Deploy main", run: 'echo "deployed"' }],
              },
            },
          },
        }),
      );

      // 4. Push main and feat/ci-e2e over Lore Git HTTP, then open a PR.
      const work = join(dir, "work");
      const gitHome = join(dir, "git-home");
      mkdirSync(work, { recursive: true });
      mkdirSync(gitHome, { recursive: true });
      const { token } = await ok<{ token: string }>(
        call(server, owner, "createApiKey", {
          body: { name: "ci-machine-e2e-git" },
        }),
      );
      const remoteUrl = `http://x:${token}@127.0.0.1:${new URL(server.url).port}/${proj.slug}/app.git`;
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "credential.helper=", ...args], {
          cwd: work,
          env: {
            PATH: process.env.PATH,
            HOME: gitHome,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_TERMINAL_PROMPT: "0",
            GIT_AUTHOR_NAME: "CI E2E",
            GIT_AUTHOR_EMAIL: "ci@example.app",
            GIT_COMMITTER_NAME: "CI E2E",
            GIT_COMMITTER_EMAIL: "ci@example.app",
          },
          stdio: "pipe",
        });

      git("init", "-b", "main");
      writeFileSync(join(work, "README.md"), "# CI E2E\n");
      git("add", "-A");
      git("commit", "-m", "init");
      git("remote", "add", "origin", remoteUrl);
      git("push", "-u", "origin", "main");

      git("checkout", "-b", "feat/ci-e2e");
      writeFileSync(join(work, "hello.txt"), "hello ci\n");
      git("add", "-A");
      git("commit", "-m", "feat: ci test");
      const headSha = git("rev-parse", "HEAD").toString("utf8").trim();
      git("push", "-u", "origin", "feat/ci-e2e");

      const pr = await ok<{ number: number }>(
        call(server, owner, "createCodePullRequest", {
          params: { projectId: proj.id, slug: "app" },
          body: {
            title: "Verify CI E2E",
            headRef: "feat/ci-e2e",
            baseRef: "main",
          },
        }),
      );

      // 5. Wait for verify run to succeed on Bay.
      let lastVerifyRuns: Array<{ id: string; status: string }> | undefined;
      const verifyRun = await until(
        "verify CI run to succeed",
        async () => {
          const { runs } = await ok<{
            runs: Array<{ id: string; status: string }>;
          }>(
            call(server, owner, "listCiRuns", {
              params: { projectId: proj.id, slug: "app" },
              query: { pipeline: "verify" },
            }),
          );
          lastVerifyRuns = runs;
          const run = runs[0];
          if (!run) return undefined;
          if (run.status === "failed" || run.status === "cancelled") {
            throw new Error(`verify run ended with status ${run.status}`);
          }
          if (run.status !== "succeeded") return undefined;
          return ok<{
            id: string;
            status: string;
            jobs: Array<{ id: string; jobKey: string; status: string }>;
          }>(
            call(server, owner, "getCiRun", {
              params: { projectId: proj.id, slug: "app", runRef: run.id },
            }),
          );
        },
        60_000,
      ).catch(async (error) => {
        const diag = await collectDiagnostics(
          "verify",
          "verify",
          lastVerifyRuns,
        );
        throw new Error(`${(error as Error).message}\n${diag}`);
      });
      expect(verifyRun.status).toBe("succeeded");

      // Secret must be redacted in lint job logs.
      const lintJob = verifyRun.jobs.find((j) => j.jobKey === "lint")!;
      const logs = await ok<{ stdout: string }>(
        call(server, owner, "getCiJobLogs", {
          params: { projectId: proj.id, slug: "app", jobId: lintJob.id },
        }),
      );
      expect(logs.stdout).not.toContain(secretVal);

      // PR commit statuses must be passing for both jobs.
      const statuses = await ok<{
        statuses: Array<{ context: string; state: string }>;
      }>(
        call(server, owner, "listCodeCommitStatuses", {
          params: { projectId: proj.id, slug: "app", sha: headSha },
        }),
      );
      expect(
        statuses.statuses.some(
          (s) => s.context === "Verify / Lint" && s.state === "passing",
        ),
      ).toBe(true);
      expect(
        statuses.statuses.some(
          (s) => s.context === "Verify / Test" && s.state === "passing",
        ),
      ).toBe(true);

      // 6. Merge PR -> deploy pipeline must trigger on main and succeed!
      await ok(
        call(server, owner, "mergeCodePullRequest", {
          params: { projectId: proj.id, slug: "app", number: pr.number },
          body: { strategy: "squash" },
        }),
      );

      let lastDeployRuns: Array<{ id: string; status: string }> | undefined;
      const deployStatus = await until(
        "deploy CI run to succeed on main",
        async () => {
          const { runs } = await ok<{
            runs: Array<{ id: string; status: string }>;
          }>(
            call(server, owner, "listCiRuns", {
              params: { projectId: proj.id, slug: "app" },
              query: { pipeline: "deploy" },
            }),
          );
          lastDeployRuns = runs;
          const run = runs[0];
          if (!run) return undefined;
          if (run.status === "failed" || run.status === "cancelled") {
            throw new Error(`deploy run ended with status ${run.status}`);
          }
          return run.status === "succeeded" ? run.status : undefined;
        },
        60_000,
      ).catch(async (error) => {
        const diag = await collectDiagnostics(
          "deploy",
          "deploy",
          lastDeployRuns,
        );
        throw new Error(`${(error as Error).message}\n${diag}`);
      });
      expect(deployStatus).toBe("succeeded");
    }, 150_000);
  },
);
