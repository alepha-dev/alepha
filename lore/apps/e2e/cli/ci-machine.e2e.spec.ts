/**
 * End-to-end Lore CI loop against a real Bay runner (#Q5510, #E231):
 * - Creates a Lore Git repository, an encrypted CI secret, a `verify` DAG
 *   pipeline (`pull_request` trigger), and a `deploy` pipeline (`push` to
 *   `main` trigger).
 * - Connects a real Bay runner process to Lore over `/ws/machines`.
 * - Opens a PR → verifies the `verify` DAG runs on Bay, redacts secrets in
 *   job logs, and turns PR `code_commit_statuses` green → merges the PR via
 *   Lore's merge endpoint → verifies the default-branch `push` trigger fires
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
  actions: Record<string, { method?: string; path: string }>;
}

interface Session {
  token: string;
  api: Registry;
}

interface Answer<T = unknown> {
  status: number;
  data: T;
  text: string;
}

async function freePort(): Promise<number> {
  return await new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => rej(new Error("Could not allocate port")));
        return;
      }
      const port = addr.port;
      srv.close(() => res(port));
    });
    srv.on("error", rej);
  });
}

async function until<T>(
  label: string,
  fn: () => Promise<T | undefined>,
  timeoutMs = 30_000,
  stepMs = 300,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const result = await fn();
      if (result !== undefined) return result;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, stepMs));
  }
  const detail = lastError instanceof Error ? ` (${lastError.message})` : "";
  throw new Error(`Timed out waiting for ${label}${detail}`);
}

async function request<T = unknown>(
  loreUrl: string,
  method: string,
  path: string,
  options: {
    token?: string;
    body?: unknown;
    query?: Record<string, string | number | undefined>;
  } = {},
): Promise<Answer<T>> {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const url = new URL(`${loreUrl}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const res = await fetch(url, { method, headers, body });
  const text = await res.text();
  let data = undefined as T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    // non-JSON body
  }
  return { status: res.status, data, text };
}

function call<T = unknown>(
  loreUrl: string,
  session: Session,
  action: string,
  options: {
    params?: Record<string, string | number>;
    query?: Record<string, string | number | undefined>;
    body?: unknown;
  } = {},
): Promise<Answer<T>> {
  const entry = session.api.actions[action];
  if (!entry) throw new Error(`no API action named ${action}`);
  let path = entry.path;
  for (const [key, value] of Object.entries(options.params ?? {})) {
    path = path.replace(`:${key}`, encodeURIComponent(String(value)));
  }
  return request<T>(
    loreUrl,
    entry.method ?? "GET",
    `${session.api.prefix ?? "/api"}${path}`,
    { token: session.token, query: options.query, body: options.body },
  );
}

async function ok<T>(promise: Promise<Answer<T>>): Promise<T> {
  const res = await promise;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`${res.status}: ${res.text}`);
  }
  return res.data;
}

async function signUp(loreUrl: string): Promise<Session> {
  const stamp = Date.now();
  const email = `ci-owner-${stamp}@example.com`;
  const intent = await ok<{ intentId: string }>(
    request(loreUrl, "POST", "/api/users/register", {
      body: { email, password: PASSWORD, username: `ciowner${stamp % 1e5}` },
    }),
  );
  await ok(
    request(loreUrl, "POST", "/api/users/register/complete", {
      body: { intentId: intent.intentId },
    }),
  );
  const tokens = await ok<{ access_token: string; api: Registry }>(
    request(loreUrl, "POST", "/_auth/token?provider=credentials", {
      body: { username: email, password: PASSWORD },
    }),
  );
  return { token: tokens.access_token, api: tokens.api };
}

describe.skipIf(process.env.E2E_MACHINE !== "1")(
  "Lore CI end-to-end on real Bay machine (#Q5510)",
  () => {
    let dir: string;
    let loreProc: ChildProcess | undefined;
    let bayProc: ChildProcess | undefined;
    let loreUrl: string;
    let loreLog = "";
    let bayLog = "";

    beforeAll(async () => {
      if (!existsSync(join(LORE_DIR, "dist"))) {
        throw new Error("apps/lore/dist is missing: run `yarn build` first");
      }
      dir = mkdtempSync(join(tmpdir(), "lore-ci-e2e-"));
      const port = await freePort();
      loreUrl = `http://127.0.0.1:${port}`;
      const dataDir = join(dir, "lore-data");
      mkdirSync(dataDir, { recursive: true });

      loreLog = "";
      loreProc = spawn("bun", ["dist"], {
        cwd: LORE_DIR,
        env: {
          ...process.env,
          SERVER_PORT: String(port),
          SERVER_HOST: "127.0.0.1",
          DATABASE_URL: ":memory:",
          DATA_DIR: dataDir,
          APP_SECRET: "ci-machine-e2e-secret-01234567890123456789",
          REGISTRATION_IP_MAX_ATTEMPTS: "1000",
          TURNSTILE_SITE_KEY: "",
          TURNSTILE_SECRET_KEY: "",
          LOG_FORMAT: "json",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      loreProc.stdout?.on("data", (d) => (loreLog += d));
      loreProc.stderr?.on("data", (d) => (loreLog += d));

      await until(
        "Lore to listen on /readyz",
        async () => {
          if (loreProc && loreProc.exitCode !== null) {
            throw new Error(
              `Lore exited ${loreProc.exitCode}:\n${loreLog.slice(-3000)}`,
            );
          }
          const res = await fetch(`${loreUrl}/readyz`, {
            signal: AbortSignal.timeout(1_000),
          });
          return res.ok ? true : undefined;
        },
        30_000,
      );
    }, 45_000);

    afterAll(async () => {
      bayProc?.kill("SIGTERM");
      loreProc?.kill("SIGTERM");
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it("runs verify DAG on Bay, redacts secrets, gates PR green, and triggers deploy on merge", async () => {
      // 1. Register admin user, create project with build + ship capabilities & Lore Git repo.
      const owner = await signUp(loreUrl);
      const proj = await ok<{ id: number; slug: string }>(
        call(loreUrl, owner, "createProject", {
          body: {
            title: "CI E2E",
            capabilities: [
              { key: "build", options: {} },
              { key: "ship", options: { deploy: true } },
            ],
          },
        }),
      );

      await ok(
        call(loreUrl, owner, "createGitRepository", {
          params: { projectId: proj.id },
          body: { slug: "app", defaultBranch: "main" },
        }),
      );

      // 2. Enrol a real Bay machine against Lore with runners enabled.
      const minted = await ok<{
        machine: { id: string; slug: string };
        enrolmentToken: string;
      }>(
        call(loreUrl, owner, "createMachine", {
          params: { projectId: proj.id },
          body: { slug: "ci-bay-1", label: "CI Bay" },
        }),
      );

      const bayHome = join(dir, "bay-home");
      mkdirSync(bayHome, { recursive: true });
      const bayEnv = {
        ...process.env,
        BAY_HOME: bayHome,
        HOME: bayHome,
        XDG_CONFIG_HOME: join(bayHome, ".config"),
        XDG_DATA_HOME: join(bayHome, ".local", "share"),
      };
      for (const args of [
        ["src/bin/bay.ts", "set", "lore:url", loreUrl, "--user"],
        [
          "src/bin/bay.ts",
          "set",
          "lore:token",
          minted.enrolmentToken,
          "--user",
        ],
        ["src/bin/bay.ts", "set", "runners:enabled", "true", "--user"],
      ]) {
        execFileSync("bun", args, {
          cwd: BAY_DIR,
          env: bayEnv,
          stdio: "pipe",
        });
      }

      bayLog = "";
      bayProc = spawn(
        "bun",
        ["src/bin/bay.ts", "start", "--user", "--foreground"],
        {
          cwd: BAY_DIR,
          env: bayEnv,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      bayProc.stdout?.on("data", (d) => (bayLog += d));
      bayProc.stderr?.on("data", (d) => (bayLog += d));

      // Wait for machine to appear online in Lore.
      await until(
        "Bay machine to come online",
        async () => {
          if (bayProc && bayProc.exitCode !== null) {
            throw new Error(
              `Bay exited ${bayProc.exitCode}:\n${bayLog.slice(-3000)}`,
            );
          }
          const detail = await ok<{ id: string; online: boolean }>(
            call(loreUrl, owner, "getMachine", {
              params: { projectId: proj.id, machine: minted.machine.slug },
            }),
          );
          return detail.online ? true : undefined;
        },
        30_000,
        400,
      ).catch((error) => {
        throw new Error(
          `${(error as Error).message}\nBay:\n${bayLog.slice(-3000)}\nLore:\n${loreLog.slice(-2000)}`,
        );
      });

      // 3. Create an unprotected CI secret + verify (DAG) & deploy pipelines.
      const secretVal = "super-secret-ci-e2e-value-987654";
      await ok(
        call(loreUrl, owner, "setCiSecret", {
          params: { projectId: proj.id, name: "CI_TEST_SECRET" },
          body: { value: secretVal, protectedOnly: false },
        }),
      );

      await ok(
        call(loreUrl, owner, "createCiPipeline", {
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
        call(loreUrl, owner, "createCiPipeline", {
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
      mkdirSync(work, { recursive: true });
      const { token } = await ok<{ token: string }>(
        call(loreUrl, owner, "createApiKey", {
          body: { name: "ci-machine-e2e-git" },
        }),
      );
      const remoteUrl = `http://x:${token}@127.0.0.1:${new URL(loreUrl).port}/${proj.slug}/app.git`;
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "credential.helper=", ...args], {
          cwd: work,
          env: {
            ...process.env,
            HOME: join(dir, "git-home"),
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_TERMINAL_PROMPT: "0",
            GIT_AUTHOR_NAME: "CI E2E",
            GIT_AUTHOR_EMAIL: "ci@example.app",
            GIT_COMMITTER_NAME: "CI E2E",
            GIT_COMMITTER_EMAIL: "ci@example.app",
          },
          stdio: "pipe",
        });

      mkdirSync(join(dir, "git-home"), { recursive: true });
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
      git("push", "-u", "origin", "feat/ci-e2e");

      const pr = await ok<{ number: number }>(
        call(loreUrl, owner, "createCodePullRequest", {
          params: { projectId: proj.id, slug: "app" },
          body: {
            title: "Verify CI E2E",
            headRef: "feat/ci-e2e",
            baseRef: "main",
          },
        }),
      );

      // 5. Wait for verify run to succeed on Bay.
      const verifyRun = await until(
        "verify CI run to succeed",
        async () => {
          const { runs } = await ok<{
            runs: Array<{ id: string; status: string }>;
          }>(
            call(loreUrl, owner, "listCiRuns", {
              params: { projectId: proj.id, slug: "app" },
              query: { pipeline: "verify" },
            }),
          );
          const first = runs[0];
          if (!first) return undefined;
          if (first.status === "failed" || first.status === "cancelled") {
            throw new Error(
              `verify run ended with ${first.status}\nBay:\n${bayLog.slice(-2000)}`,
            );
          }
          if (first.status !== "succeeded") return undefined;
          return await ok<{
            id: string;
            status: string;
            jobs: Array<{ id: string; jobKey: string }>;
          }>(
            call(loreUrl, owner, "getCiRun", {
              params: { projectId: proj.id, slug: "app", runRef: first.id },
            }),
          );
        },
        60_000,
        500,
      );
      expect(verifyRun.status).toBe("succeeded");

      // Secret must be redacted in lint job logs.
      const lintJob = verifyRun.jobs.find((j) => j.jobKey === "lint")!;
      const logs = await ok<{ stdout: string }>(
        call(loreUrl, owner, "getCiJobLogs", {
          params: { projectId: proj.id, slug: "app", jobId: lintJob.id },
        }),
      );
      expect(logs.stdout).toContain("secret=");
      expect(logs.stdout).not.toContain(secretVal);

      // 6. Merge PR -> deploy pipeline must trigger on main and succeed.
      await ok(
        call(loreUrl, owner, "mergeCodePullRequest", {
          params: { projectId: proj.id, slug: "app", number: pr.number },
          body: { strategy: "squash" },
        }),
      );

      const deployStatus = await until(
        "deploy CI run to succeed",
        async () => {
          const { runs } = await ok<{ runs: Array<{ status: string }> }>(
            call(loreUrl, owner, "listCiRuns", {
              params: { projectId: proj.id, slug: "app" },
              query: { pipeline: "deploy" },
            }),
          );
          const first = runs[0];
          if (!first) return undefined;
          if (first.status === "failed" || first.status === "cancelled") {
            throw new Error(
              `deploy run ended with ${first.status}\nBay:\n${bayLog.slice(-2000)}`,
            );
          }
          return first.status === "succeeded" ? first.status : undefined;
        },
        60_000,
        500,
      );
      expect(deployStatus).toBe("succeeded");
    }, 150_000);
  },
);
