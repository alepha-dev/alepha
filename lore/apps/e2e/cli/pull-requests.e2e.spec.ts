import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const LORE_APP = resolve(HERE, "../../lore");
const CLI_BIN = resolve(
  HERE,
  "../../../packages/@alepha/lore/dist/bin/index.js",
);
const PASSWORD = "CliPrPassword123!";

interface Registry {
  prefix: string;
  actions: Record<string, { method?: string; path: string }>;
}

const freePort = () =>
  new Promise<number>((resolvePort, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() =>
        resolvePort(typeof addr === "object" && addr ? addr.port : 0),
      );
    });
    server.on("error", reject);
  });

const json = async <T>(res: Response): Promise<T> => {
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${res.status} ${res.url}: ${text}`);
  }
  return JSON.parse(text) as T;
};

const runCli = (
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<{ code: number; out: string; err: string }> =>
  new Promise((resolveRun) => {
    const child = spawn(process.execPath, [CLI_BIN, ...args], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolveRun({ code: code ?? 1, out, err }));
  });

describe("lore pr & lander CLI E2E (#Q5446)", () => {
  let child: ChildProcess | undefined;
  let dataDir = "";
  let home = "";
  let url = "";
  let token = "";
  let key = "";
  let slug = "";
  let projectId = 0;
  let registry: Registry;

  const env = () => ({
    ...process.env,
    HOME: home,
    LORE_URL: url,
    LORE_API_KEY: key,
    LORE_PROJECT: slug,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Ada Lore",
    GIT_AUTHOR_EMAIL: "ada@example.com",
    GIT_COMMITTER_NAME: "Ada Lore",
    GIT_COMMITTER_EMAIL: "ada@example.com",
  });

  const lore = (args: string[], cwd = home) => runCli(args, env(), cwd);

  const git = (args: string[], cwd = home) =>
    execFileSync("git", args, { cwd, env: env(), encoding: "utf8" }).trim();

  const call = async <T>(
    action: string,
    opts: {
      params?: Record<string, string | number>;
      body?: unknown;
    } = {},
  ): Promise<T> => {
    const def = registry.actions[action];
    if (!def) throw new Error(`Unknown action ${action}`);
    let path = `${registry.prefix}${def.path}`;
    for (const [k, v] of Object.entries(opts.params ?? {})) {
      path = path.replace(`:${k}`, encodeURIComponent(String(v)));
    }
    return json<T>(
      await fetch(`${url}${path}`, {
        method: def.method ?? "GET",
        headers: {
          authorization: `Bearer ${token}`,
          ...(opts.body !== undefined
            ? { "content-type": "application/json" }
            : {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      }),
    );
  };

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "lore-pr-cli-data-"));
    home = mkdtempSync(join(tmpdir(), "lore-pr-cli-home-"));
    const port = await freePort();
    url = `http://127.0.0.1:${port}`;
    let output = "";
    child = spawn("bun", ["dist"], {
      cwd: LORE_APP,
      env: {
        ...process.env,
        SERVER_PORT: String(port),
        SERVER_HOST: "127.0.0.1",
        DATABASE_URL: ":memory:",
        DATA_DIR: dataDir,
        APP_SECRET: "pr-cli-e2e-secret",
        REGISTRATION_IP_MAX_ATTEMPTS: "1000",
        LOG_LEVEL: "warn",
        LOG_FORMAT: "json",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (d) => (output += d));
    child.stderr?.on("data", (d) => (output += d));
    const started = Date.now();
    for (;;) {
      if (child.exitCode !== null) {
        throw new Error(`Lore exited ${child.exitCode}:\n${output}`);
      }
      const up = await fetch(`${url}/readyz`).then(
        (res) => res.ok,
        () => false,
      );
      if (up) break;
      if (Date.now() - started > 60_000) {
        throw new Error(`Lore did not listen:\n${output.slice(-2000)}`);
      }
      await new Promise((wait) => setTimeout(wait, 250));
    }

    const email = `clipr-${Date.now()}@example.com`;
    const intent = await json<{ intentId: string }>(
      await fetch(`${url}/api/users/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password: PASSWORD, username: "ada" }),
      }),
    );
    await json(
      await fetch(`${url}/api/users/register/complete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ intentId: intent.intentId }),
      }),
    );
    const tokens = await json<{ access_token: string; api: Registry }>(
      await fetch(`${url}/_auth/token?provider=credentials`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: email, password: PASSWORD }),
      }),
    );
    token = tokens.access_token;
    registry = tokens.api;

    const project = await call<{ id: number; slug: string }>("createProject", {
      body: {
        title: "CliPr",
        capabilities: [{ key: "build" }, { key: "plan" }, { key: "prompts" }],
      },
    });
    projectId = project.id;
    slug = project.slug;
    key = (
      await call<{ token: string }>("createApiKey", {
        body: { name: "pr cli e2e" },
      })
    ).token;

    const repo = await call<{ id: number; slug: string }>(
      "createGitRepository",
      {
        params: { projectId },
        body: { slug: "app" },
      },
    );
    await call("connectCodeRepository", {
      params: { projectId },
      body: { provider: "lore", repositoryId: repo.id },
    });
  }, 120_000);

  afterAll(() => {
    child?.kill();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it("runs pr create --draft, pr ready, code status, pr comment, and lore job land with zero GitHub", async () => {
    const quest = await call<{ id: number; shortId: number }>("createQuest", {
      body: {
        projectId,
        title: "Land PR from CLI",
        description: "CLI E2E quest",
        area: "Main",
        priority: "medium",
        objectives: [],
      },
    });
    await call("readyQuest", { params: { id: quest.id }, body: {} });
    await call("acceptQuest", { params: { id: quest.id }, body: {} });

    const work = join(home, "repo");
    git(["init", "--quiet", "-b", "main", work]);
    writeFileSync(join(work, "index.ts"), "export const v = 1;\n");
    git(["add", "-A"], work);
    git(["commit", "--quiet", "-m", "chore: initial"], work);

    const remoteUrl = new URL(`${url}/${slug}/app.git`);
    remoteUrl.username = "x";
    remoteUrl.password = key;
    git(["remote", "add", "lore", remoteUrl.toString()], work);
    git(["push", "--quiet", "lore", "main"], work);

    git(["checkout", "--quiet", "-b", "feat/cli-land"], work);
    writeFileSync(join(work, "index.ts"), "export const v = 2;\n");
    git(
      ["commit", "--quiet", "-am", `feat: bump v to 2 #Q${quest.shortId}`],
      work,
    );
    const headSha = git(["rev-parse", "HEAD"], work);
    git(["push", "--quiet", "lore", "feat/cli-land"], work);

    // 1. Create PR as draft
    const created = await lore([
      "pr",
      "create",
      "--repo",
      "app",
      "--head",
      "feat/cli-land",
      "--base",
      "main",
      "--title",
      `feat: bump v to 2 (#Q${quest.shortId})`,
      "--draft",
    ]);
    expect(created.code, created.err).toBe(0);
    expect(created.out).toContain("#1");
    expect(created.out).toContain("draft");

    // Complete quest while PR #1 is open so it enters `landing`.
    await call("completeQuest", {
      params: { id: quest.id },
      body: { message: "PR #1 open" },
    });
    const landingQuest = await call<{ metadata: { status: string } }>(
      "getQuestById",
      { params: { id: quest.id } },
    );
    expect(landingQuest.metadata.status).toBe("landing");

    // 2. Mark ready for review
    const ready = await lore(["pr", "ready", "1", "--repo", "app"]);
    expect(ready.code, ready.err).toBe(0);
    expect(ready.out).toContain("open");

    // 3. Report passing CI status
    const status = await lore([
      "code",
      "status",
      headSha,
      "--repo",
      "app",
      "--context",
      "ci/verify",
      "--state",
      "passing",
      "--description",
      "All checks green",
    ]);
    expect(status.code, status.err).toBe(0);
    expect(status.out).toContain("ci/verify");
    expect(status.out).toContain("passing");

    // 4. Post a PR comment
    const comment = await lore([
      "pr",
      "comment",
      "1",
      "--repo",
      "app",
      "--body",
      "Verified via CLI",
    ]);
    expect(comment.code, comment.err).toBe(0);

    // 5. Land immediately via `lore job land 1` (zero GitHub, zero Agent host)
    const landed = await lore(["job", "land", "1"]);
    expect(landed.code, landed.err).toBe(0);

    // 6. Verify PR #1 is fast-forward merged and quest transitioned to completed
    const fetched = await lore(["pr", "get", "1", "--repo", "app"]);
    expect(fetched.code, fetched.err).toBe(0);
    expect(fetched.out).toContain("merged");
    expect(fetched.out).toContain("checks:passing");

    const prAfter = await call<{
      state: string;
      mergeStrategy?: string;
      mergeCommitSha?: string;
      comments: Array<{ body: string }>;
    }>("getCodePullRequest", {
      params: { projectId, slug: "app", number: 1 },
    });
    expect(prAfter.state).toBe("merged");
    expect(prAfter.mergeStrategy).toBe("ff");
    expect(prAfter.mergeCommitSha).toBe(headSha);
    expect(prAfter.comments.some((c) => c.body === "Verified via CLI")).toBe(
      true,
    );

    const completedQuest = await call<{
      metadata: { status: string };
      commits?: Array<{ sha: string }>;
    }>("getQuestById", { params: { id: quest.id } });
    expect(completedQuest.metadata.status).toBe("completed");
    expect(
      (completedQuest.commits ?? []).some((c) =>
        c.sha.startsWith(headSha.slice(0, 7)),
      ),
    ).toBe(true);
  }, 60_000);
});
