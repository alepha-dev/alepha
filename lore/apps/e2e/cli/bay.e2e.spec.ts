/**
 * The real Bay connector against the real Lore endpoint (epic #20, #1628).
 *
 * Everything before this is tested against a stub on one side or the other:
 * the connector's integration test drives a fake Lore, the Lore specs drive a
 * fake connector, and both can be green while the wire disagrees. This is the
 * one test where the Go binary talks to `/ws/estates` on a Lore booted from
 * `apps/lore/dist`, built from a checkout of `github.com/alepha-dev/bay`
 * (`bay/` beside `lore/`, or `BAY_DIR`), and the wire-format fixtures both suites pin are what
 * keeps the two from drifting between runs of it.
 *
 * ⚠️ It builds `bay` natively with `go build` and FAILS when `go` is missing.
 * No silent skip: a skipped Go test is exactly how `yarn w bay test` already
 * reports green while running none of the linux-only files. On a warm build
 * cache the build is under a second; the measured wall clock is printed.
 *
 * Requires `yarn build` first, like `lore.e2e.spec.ts`: Lore runs from
 * `apps/lore/dist`, the way `yarn start` runs it, on an in-memory database.
 * Bay serves from a temp root on a loopback address with its control socket
 * under that root, and dials the Lore sink over cleartext http, which the
 * connector allows for a loopback host only.
 *
 * Lore is driven over its HTTP API by action NAME: the token route answers
 * with the API registry the SPA itself uses, so no path is guessed here and a
 * moved route fails as "no such action" rather than as a 404 to interpret.
 *
 * A Bay on Docker (Bay epic E73) runs the app in a container, which is why
 * the demo app listens on `SERVER_HOST`: inside a container the address Bay
 * gives it is `0.0.0.0`, and a hard-coded 127.0.0.1 would be the container's
 * own loopback, unreachable through the published port. The host gauge
 * reports nothing off Linux by design, so the gauge on the host row is
 * asserted on Linux only; CI runs there.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { candidatePorts, e2ePort } from "../../../scripts/playwright.port.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
/**
 * The Bay source: `bay/` beside `lore/` in this repository, or `BAY_DIR`
 * to build another checkout.
 */
const BAY_DIR = process.env.BAY_DIR ?? join(ROOT, "..", "bay");
const LORE_DIR = join(ROOT, "apps", "lore");
const PASSWORD = "GoodPassw0rd!";
/** The stub agent CLIs' directory, recorded as the jobs' PATH. */
let stubBin = "";
/**
 * The agent account's token (#Q4636): reaches the stub agent's env, and
 * never Lore's copy of the log.
 */
const AGENT_TOKEN = "sk-ant-oat01-e2e-0123456789abcdefTOKEN";

// ---------------------------------------------------------------------------
// processes
// ---------------------------------------------------------------------------

interface Ran {
  code: number;
  out: string;
}

const run = (command: string, args: string[], cwd: string): Promise<Ran> =>
  new Promise((resolveRun, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => resolveRun({ code: code ?? -1, out }));
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const until = async <T>(
  what: string,
  probe: () => Promise<T | undefined>,
  timeoutMs = 30_000,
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
    await sleep(150);
  }
  throw new Error(
    `timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ""}`,
  );
};

const portIsFree = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
  });

// `e2ePort` memoises its answer into E2E_PORT for a config and its setup to
// agree, so the second server takes its own slot's candidates directly.
const freeSlotPort = async (app: "bay-proxy"): Promise<number> => {
  for (const port of candidatePorts(ROOT, app)) {
    if (await portIsFree(port)) return port;
  }
  throw new Error("no free port in the e2e band");
};

// ---------------------------------------------------------------------------
// the Lore side, over its HTTP API
// ---------------------------------------------------------------------------

interface Registry {
  prefix?: string;
  actions: Record<string, { path: string; method?: string }>;
}

interface Session {
  email: string;
  token: string;
  id: string;
  api: Registry;
}

interface Lore {
  url: string;
  dataDir: string;
  child: ChildProcess;
  log: () => string;
}

interface Answer<T> {
  status: number;
  data: T;
  text: string;
}

const bootLore = async (port: number): Promise<Lore> => {
  const dist = join(LORE_DIR, "dist");
  if (!existsSync(dist)) {
    throw new Error(`apps/lore/dist is missing: run \`yarn build\` first`);
  }
  const dataDir = mkdtempSync(join(tmpdir(), "lore-bay-e2e-"));
  const child = spawn("node", ["dist"], {
    cwd: LORE_DIR,
    env: {
      ...process.env,
      SERVER_PORT: String(port),
      // Loopback by address, not by name: on macOS `localhost` resolves to
      // ::1 first, and the connector dials the sink by the address below.
      SERVER_HOST: "127.0.0.1",
      DATABASE_URL: ":memory:",
      DATA_DIR: dataDir,
      APP_SECRET: "bay-e2e-secret",
      // Mail stays off, so the realm asks for no verification code and the
      // registration intent completes on its own; nothing reads a mailbox.
      REGISTRATION_IP_MAX_ATTEMPTS: "1000",
      LOG_LEVEL: "warn",
      LOG_FORMAT: "json",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));
  const url = `http://127.0.0.1:${port}`;
  await until(
    "Lore to listen",
    async () => {
      if (child.exitCode !== null) {
        throw new Error(
          `Lore exited ${child.exitCode}:\n${output.slice(-3000)}`,
        );
      }
      const res = await fetch(`${url}/version`, {
        signal: AbortSignal.timeout(1_000),
      }).catch((error: unknown) => {
        throw new Error(
          `${error instanceof Error ? error.message : "fetch failed"}\n${output.slice(-1500)}`,
        );
      });
      return res.ok ? true : undefined;
    },
    60_000,
  );
  return { url, dataDir, child, log: () => output.slice(-3000) };
};

const request = async <T = unknown>(
  lore: Lore,
  method: string,
  path: string,
  options: { token?: string; body?: unknown; form?: FormData } = {},
): Promise<Answer<T>> => {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let body: BodyInit | undefined;
  if (options.form) {
    body = options.form;
  } else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`${lore.url}${path}`, { method, headers, body });
  const text = await res.text();
  let data: T = undefined as T;
  try {
    data = JSON.parse(text) as T;
  } catch {}
  return { status: res.status, data, text };
};

/**
 * One action by name, resolved through the registry the sign-in returned.
 * `:param` segments are filled from `params`; the rest is the body or form.
 */
const call = async <T = unknown>(
  lore: Lore,
  session: Session,
  action: string,
  options: {
    params?: Record<string, string | number>;
    body?: unknown;
    form?: FormData;
  } = {},
): Promise<Answer<T>> => {
  const entry = session.api.actions[action];
  if (!entry) {
    throw new Error(`no API action named ${action} in the registry`);
  }
  let path = entry.path;
  for (const [key, value] of Object.entries(options.params ?? {})) {
    path = path.replace(`:${key}`, encodeURIComponent(String(value)));
  }
  return request<T>(
    lore,
    entry.method ?? "GET",
    `${session.api.prefix ?? "/api"}${path}`,
    {
      token: session.token,
      body: options.body,
      form: options.form,
    },
  );
};

const ok = async <T>(promise: Promise<Answer<T>>): Promise<T> => {
  const res = await promise;
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`${res.status}: ${res.text}`);
  }
  return res.data;
};

/**
 * Register through the intent flow and sign in through the token route, the
 * calls the SPA makes, with no browser in the way.
 */
const signUp = async (lore: Lore, label: string): Promise<Session> => {
  const email = `${label}-${Date.now()}@example.com`;
  const intent = await ok<{
    intentId: string;
    expectEmailVerification: boolean;
  }>(
    request(lore, "POST", "/api/users/register", {
      body: {
        email,
        password: PASSWORD,
        username: `${label}${Date.now() % 100000}`,
      },
    }),
  );
  if (intent.expectEmailVerification) {
    throw new Error(
      "the realm asked for a mailed code, which this suite runs without",
    );
  }
  const user = await ok<{ id: string }>(
    request(lore, "POST", "/api/users/register/complete", {
      body: { intentId: intent.intentId },
    }),
  );
  const tokens = await ok<{ access_token: string; api: Registry }>(
    request(lore, "POST", "/_auth/token?provider=credentials", {
      body: { username: email, password: PASSWORD },
    }),
  );
  return { email, token: tokens.access_token, id: user.id, api: tokens.api };
};

// ---------------------------------------------------------------------------
// the Bay side
// ---------------------------------------------------------------------------

interface Bay {
  bin: string;
  root: string;
  socket: string;
  port: number;
  child?: ChildProcess;
  log: string;
}

const startBay = async (bay: Bay): Promise<void> => {
  bay.log = "";
  const child = spawn(
    bay.bin,
    [
      "serve",
      "--root",
      bay.root,
      "--addr",
      `127.0.0.1:${bay.port}`,
      "--control-socket",
      bay.socket,
      "--base-domain",
      "bay.test",
      "--backup-interval",
      "0",
    ],
    { cwd: bay.root, env: process.env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout?.on("data", (d) => (bay.log += d));
  child.stderr?.on("data", (d) => (bay.log += d));
  bay.child = child;
  await until(
    "bay serve to listen",
    async () => {
      if (child.exitCode !== null) {
        throw new Error(`bay serve exited ${child.exitCode}:\n${bay.log}`);
      }
      const bound = !(await portIsFree(bay.port));
      return bound && existsSync(bay.socket) ? true : undefined;
    },
    30_000,
  );
};

const stopBay = async (bay: Bay): Promise<void> => {
  const child = bay.child;
  bay.child = undefined;
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  child.kill("SIGTERM");
  await Promise.race([exited, sleep(20_000).then(() => child.kill("SIGKILL"))]);
  // The next start binds the same port: wait for this one to have let go.
  await until("the bay port to be released", async () =>
    (await portIsFree(bay.port)) ? true : undefined,
  );
};

const bayCli = (bay: Bay, args: string[]): Promise<Ran> =>
  run(bay.bin, [...args, "--control-socket", bay.socket], bay.root);

const connectorCli = (bay: Bay, args: string[]): Promise<Ran> =>
  run(
    bay.bin,
    ["connector", ...args, "--root", bay.root, "--control-socket", bay.socket],
    bay.root,
  );

/**
 * The smallest app both sides accept: Lore's manifest schema wants `version`
 * and a `runtime` it knows, Bay's wants a project name, a runtime it can run
 * and an entry, which Bay launches as `node <entry>` from the release root.
 * The process answers /health on the port Bay hands it.
 */
const packApp = async (
  dir: string,
  marker: string,
  app = "demo",
): Promise<{ path: string; bytes: Buffer }> => {
  const src = join(dir, `app-${marker}`);
  // ⚠️ The archive root is the CONTENTS, not a `dist/` wrapper, and a slice's
  // `entry` names a file rather than a directory. Bay refuses the old shape by name
  // and tells the operator to redeploy, so an artifact built the old way here
  // tests nothing but that refusal.
  await mkdir(src, { recursive: true });
  await writeFile(
    join(src, "manifest.json"),
    JSON.stringify({
      project: app,
      runtimes: [
        { runtime: "node", entry: "index.node.js", runtimeVersion: "24" },
      ],
    }),
  );
  await writeFile(
    join(src, "index.node.js"),
    `const http = require("node:http");
const marker = ${JSON.stringify(marker)};
http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ status: "ok", ready: true, marker }));
}).listen(Number(process.env.SERVER_PORT || 0), process.env.SERVER_HOST || "127.0.0.1");
`,
  );
  const path = join(dir, `app-${marker}.tar.gz`);
  // Still gzip on purpose: Bay reads both compressions and must keep reading
  // this one, for the artifacts hosts already hold.
  const tar = await run("tar", ["-czf", path, "-C", src, "."], dir);
  if (tar.code !== 0) throw new Error(`tar failed: ${tar.out}`);
  return { path, bytes: readFileSync(path) };
};

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

const artifactForm = (
  bytes: Buffer,
  force = false,
  tag = "1.0.0",
  app = "demo",
): FormData => {
  const form = new FormData();
  form.append("app", app);
  form.append("tag", tag);
  if (force) form.append("force", "true");
  form.append(
    "file",
    new Blob([new Uint8Array(bytes)], { type: "application/gzip" }),
    "demo.tar.gz",
  );
  return form;
};

// ---------------------------------------------------------------------------
// the suite
// ---------------------------------------------------------------------------

interface HostRow {
  id: string;
  slug: string;
  online: boolean;
  deployAllowed: boolean;
  connectedAt?: string;
  lastSeenAt?: string;
  cpuPercent?: number;
  memoryPercent?: number;
  statsAt?: string;
  secretPrefix?: string;
}

interface CommandRow {
  id: string;
  kind: string;
  status: string;
  step?: string;
  reason?: string;
  runningAt?: string;
}

interface ArtifactRow {
  id: string;
  sha256: string;
  tag: string;
}

/**
 * The shape of what `getHostInventory` answers, as far as this file reads
 * it.
 *
 * Declared locally rather than imported from Lore for the reason every other
 * row type here is: this spec drives Lore over HTTP, by action name, and a
 * compile-time import would make it agree with the source it is supposed to
 * be testing from the outside. The field names it names are the contract.
 */
interface InventoryApp {
  app: string;
  env: string;
  running: boolean;
  stopped?: boolean;
  state?: string;
}

interface InventorySnapshot {
  at: string;
  reportedAt: string;
  bayVersion?: string;
  upgradeMode?: string;
  upgradeAvailable?: boolean;
  upgradeByHand?: boolean;
  apps: InventoryApp[];
}

interface InventoryResponse {
  inventory: InventorySnapshot | null;
}

describe("Bay connector against a real Lore", () => {
  const work = mkdtempSync(join(tmpdir(), "bay-e2e-"));
  const bay: Bay = {
    bin: join(work, "bay"),
    root: join(work, "root"),
    socket: join(work, "root", "control.sock"),
    port: 0,
    log: "",
  };
  let lore: Lore;
  let owner: Session;
  let host: HostRow;
  let secret: string;
  let projectId: number;
  /**
   * The host's home project (#E126): a host is created in a project.
   * The deploy cases below borrow it in a second one.
   */
  let homeId: number;
  /** The local repository read jobs are prepared from, and its commit. */
  let origin: string;
  let originHead: string;

  const readHost = (): Promise<HostRow> =>
    ok<HostRow>(call(lore, owner, "getHost", { params: { hostId: host.id } }));

  const commands = async (): Promise<CommandRow[]> =>
    (
      await ok<{ items: CommandRow[] }>(
        call(lore, owner, "listHostCommands", {
          params: { hostId: host.id },
        }),
      )
    ).items;

  const enqueue = (body: unknown) =>
    call<CommandRow>(lore, owner, "enqueueHostCommand", {
      params: { hostId: host.id },
      body,
    });

  const commandSettles = (id: string) =>
    until(
      `command ${id} to settle`,
      async () => {
        const row = (await commands()).find((c) => c.id === id);
        return row && (row.status === "done" || row.status === "failed")
          ? row
          : undefined;
      },
      90_000,
    );

  /**
   * `bay connector show` once the dial has been refused. A fresh serve brings
   * its apps back up before it dials, so the wait is generous, and the last
   * output is in the failure so a repeat is diagnosable.
   */
  const untilRefused = async (what: string): Promise<string> => {
    let lastShow = "";
    try {
      return await until(
        `${what} to be refused`,
        async () => {
          const show = await connectorCli(bay, ["show"]);
          lastShow = show.out;
          return show.out.includes("401") ? show.out : undefined;
        },
        90_000,
      );
    } catch (error) {
      throw new Error(
        `${error instanceof Error ? error.message : "timeout"}\nlast show:\n${lastShow}\nbay log:\n${bay.log.slice(-2000)}`,
      );
    }
  };

  const currentArtifact = async (tag: string): Promise<ArtifactRow> => {
    const listing = await ok<{
      groups: Array<{ tag: string; variants: ArtifactRow[] }>;
    }>(call(lore, owner, "listArtifacts", { params: { projectId } }));
    const group = listing.groups.find((g) => g.tag === tag);
    if (!group?.variants[0]) throw new Error(`no artifact under tag ${tag}`);
    return group.variants[0];
  };

  beforeAll(async () => {
    // The Go build, timed: the number the owner asked for.
    const started = Date.now();
    let built: Ran;
    try {
      built = await run("go", ["build", "-o", bay.bin, "./cmd/bay"], BAY_DIR);
    } catch (error) {
      throw new Error(
        "bay.e2e.spec.ts needs a Go toolchain to build Bay, and none was found on PATH. " +
          "Install Go (Bay's go.mod names the version) rather than skipping: a skipped Go test " +
          `is how a green run lies. (${error instanceof Error ? error.message : "spawn failed"})`,
      );
    }
    if (built.code !== 0) {
      throw new Error(`go build failed:\n${built.out}`);
    }
    console.info(`[bay e2e] go build (warm cache): ${Date.now() - started} ms`);

    // The repository a read job is prepared from (#E173): a local one, which
    // Lore names in place of the project's GitHub repository and a dev Bay
    // takes as a path. A released Bay refuses a path.
    origin = join(work, "origin");
    await mkdir(origin, { recursive: true });
    for (const args of [
      ["init", "--quiet", "-b", "main"],
      [
        "-c",
        "user.name=e2e",
        "-c",
        "user.email=e2e@example.com",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "first",
      ],
    ]) {
      const ran = spawnSync("git", args, { cwd: origin, encoding: "utf8" });
      if (ran.status !== 0) throw new Error(`git ${args[0]}: ${ran.stderr}`);
    }
    originHead = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: origin,
      encoding: "utf8",
    }).stdout.trim();
    process.env.JOBS_DEV_REPOSITORY_PATH = origin;

    const lorePort = e2ePort("bay");
    bay.port = await freeSlotPort("bay-proxy");
    lore = await bootLore(lorePort);
    owner = await signUp(lore, "owner");
    await mkdir(bay.root, { recursive: true });
    // Jobs (#Q3986): a Bay running as a user runs them as that user (#Q4640),
    // with a stub claude first on the jobs PATH the config records.
    const stubs = join(work, "stub-bin");
    await mkdir(stubs, { recursive: true });
    await writeFile(
      join(stubs, "claude"),
      [
        "#!/bin/sh",
        // The check asks the version first (#Q4219), then one prompt.
        `if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi`,
        // An agent job runs in its workspace with the key in its env only.
        `if [ -n "$LORE_JOB_KEY" ]; then echo "agent ran in $(basename "$PWD") with a key"; touch agent-ran; fi`,
        // The agent account reaches it in its env (#Q4636), and an agent
        // printing it leaves only Bay's mark in the log.
        `if [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]; then echo "signed in with $CLAUDE_CODE_OAUTH_TOKEN"; fi`,
        // A read job finds its code at ./src, already checked out (#E173).
        `if [ -d src ]; then echo "src at $(git -C src rev-parse HEAD)"; fi`,
        // Persistent chat session (#Q4892, #Q4893): emit one result per stdin
        // user line and stay open until Bay closes stdin or cancels the job.
        `case " $* " in *" --include-partial-messages "*) n=0; while IFS= read -r line; do n=$((n + 1)); printf '{"type":"result","subtype":"success","is_error":false,"result":"chat-turn-%d"}\\n' "$n"; done; exit 0 ;; esac`,
        `echo '{"type":"result","subtype":"success","is_error":false,"result":"OK"}'`,
        "",
      ].join("\n"),
    );
    await chmod(join(stubs, "claude"), 0o755);
    // A gh signed in, whatever the machine has: a CI runner's own gh is
    // installed and signed out, and Lore refuses a read job on a host that
    // reports it so (#Q4256).
    await writeFile(
      join(stubs, "gh"),
      [
        "#!/bin/sh",
        `if [ "$1" = "--version" ]; then echo "gh version 2.40.1"; fi`,
        "exit 0",
        "",
      ].join("\n"),
    );
    await chmod(join(stubs, "gh"), 0o755);
    stubBin = stubs;
    await startBay(bay);
  }, 180_000);

  afterAll(async () => {
    await stopBay(bay).catch(() => undefined);
    lore?.child.kill("SIGKILL");
    try {
      rmSync(work, { recursive: true, force: true });
      if (lore) rmSync(lore.dataDir, { recursive: true, force: true });
    } catch {}
  });

  it("enrols a real bay serve with a secret from the reveal-once flow, and the connection opens", async () => {
    const home = await ok<{ id: number }>(
      call(lore, owner, "createProject", {
        body: {
          title: "Bay E2E Home",
          // Prompts runs the agent jobs below (#E175).
          capabilities: [
            { key: "ship", options: { deploy: true } },
            { key: "prompts" },
          ],
        },
      }),
    );
    homeId = home.id;
    const minted = await ok<HostRow & { secret: string }>(
      call(lore, owner, "createProjectHost", {
        params: { projectId: homeId },
        body: { slug: "ovh-1" },
      }),
    );
    host = minted;
    secret = minted.secret;
    expect(secret.startsWith("est_")).toBe(true);
    // Reveal once: no read path returns it again.
    const again = await readHost();
    expect(again.secretPrefix).toBeDefined();
    expect(JSON.stringify(again)).not.toContain(secret);

    const set = await connectorCli(bay, ["set", lore.url, secret]);
    expect(set.code, set.out).toBe(0);
    expect(set.out).not.toContain(secret.slice(4));

    const connected = await until("the host to come online", async () => {
      const row = await readHost();
      return row.online ? row : undefined;
    });
    expect(connected.connectedAt).toBeDefined();
    expect(connected.lastSeenAt).toBeDefined();

    // The first stats push lands right after the welcome. The gauge is a
    // Linux reading; off Linux the connector reports nothing by design.
    if (process.platform === "linux") {
      const gauged = await until("the gauge to be stamped", async () => {
        const row = await readHost();
        return row.statsAt ? row : undefined;
      });
      expect(gauged.cpuPercent).toBeGreaterThanOrEqual(0);
      expect(gauged.memoryPercent).toBeGreaterThan(0);
    }

    const show = await connectorCli(bay, ["show"]);
    expect(show.code, show.out).toBe(0);
    expect(show.out).toContain("ovh-1");
    expect(show.out).toContain("up since");
    expect(show.out).not.toContain("est_");
  });

  it("picks up an enqueued restart, acks running then done, and Lore shows done", async () => {
    const app = await packApp(work, "first");
    const deployed = await bayCli(bay, [
      "deploy",
      app.path,
      "--name",
      "demo",
      "--env",
      "production",
    ]);
    expect(deployed.code, deployed.out).toBe(0);

    const queued = await ok(
      enqueue({ kind: "restart", app: "demo", environment: "production" }),
    );
    const settled = await commandSettles(queued.id);
    expect(settled.status, settled.reason).toBe("done");
    // `running` was acked on pickup: the row carries the stamp.
    expect(settled.runningAt).toBeDefined();

    const listed = await bayCli(bay, ["list"]);
    expect(listed.out).toContain("demo");
  });

  /**
   * The inventory loop, end to end: the machine reports, Lore stores, and a
   * refresh asks for a fresh one rather than waiting out the tick.
   *
   * The whole epic hangs off this frame and every other test of it drives a
   * stub on one side: the Go suite pushes into a fake Lore, the Lore specs
   * store a hand-written frame. Only here does a real `bay serve` fill
   * `host_inventories` through the real socket.
   *
   * ⚠️ `refreshHost` answers `{ asked: true }` and nothing else. The Worker
   * cannot read the machine's reply, so the proof a query was ANSWERED is a
   * second row with a later `reportedAt` - which is also the one assertion
   * that would fail if `query` were quietly ignored by the connector, since
   * the tick alone would eventually produce a later stamp anyway. Bay's own
   * 5 s coalescing floor is why this waits rather than reads once.
   */
  it("makes an Agent host whose status comes from its inventory, and an agent account the project's jobs sign in with (#Q4636)", async () => {
    const jobs = await bayCli(bay, [
      "config",
      "jobs",
      "--path",
      `${stubBin}:/usr/local/bin:/usr/bin:/bin`,
      "--root",
      bay.root,
    ]);
    expect(jobs.code, jobs.out).toBe(0);
    await ok(
      call(lore, owner, "updateHost", {
        params: { hostId: host.id },
        body: { jobsAllowed: true, agentHost: true },
      }),
    );
    // No check job (#Q4636): the stub claude in the inventory makes it
    // available, and the Bay announces agent accounts.
    const announced = await until(
      "the host to announce agent accounts",
      async () => {
        const row = (await readHost()) as HostRow & {
          jobsAgentAccounts?: boolean;
        };
        return row.jobsAgentAccounts ? row : undefined;
      },
      90_000,
    );
    expect(announced.jobsAgentAccounts).toBe(true);
    // Available once an inventory read with the recorded PATH finds the stub
    // claude: asked for, since the last inventory may predate the PATH and
    // the tick is minutes away, then polled.
    await ok(call(lore, owner, "refreshHost", { params: { hostId: host.id } }));
    const agentHost = await until(
      "the Agent host to be available",
      async () => {
        const listed = await ok<{
          items: Array<{ slug: string; status?: string; default: boolean }>;
        }>(
          call(lore, owner, "listProjectAgentHosts", {
            params: { projectId: homeId },
          }),
        );
        return listed.items[0]?.status === "available"
          ? listed.items[0]
          : undefined;
      },
      90_000,
    );
    expect(agentHost).toMatchObject({ status: "available", default: true });
    const account = await ok<{ name: string; isDefault: boolean }>(
      call(lore, owner, "createAgentAccount", {
        params: { projectId: homeId },
        body: { name: "e2e", kind: "subscription", secret: AGENT_TOKEN },
      }),
    );
    expect(account).toMatchObject({ name: "e2e", isDefault: true });

    // The inventory says what the jobs user has (#Q4220): the stub agent
    // with its version, the agents and tools it lacks as not found.
    const tools = await until(
      "the inventory to report the jobs user's tools",
      async () => {
        const row = (await readHost()) as HostRow & {
          jobsTools?: Array<{ name: string; found: boolean; version?: string }>;
        };
        return row.jobsTools?.length ? row.jobsTools : undefined;
      },
      60_000,
    );
    expect(tools.map((tool) => tool.name)).toEqual([
      "antigravity",
      "claude",
      "copilot",
      "docker",
      "node",
      "bun",
      "git",
      "gh",
      "playwright-cli",
      "cf",
      "lore",
    ]);
    expect(tools.find((tool) => tool.name === "claude")).toMatchObject({
      found: true,
      version: "9.9.9",
    });
  });

  it("runs an agent job in a durable workspace: no repository, the key in the agent's env, the end by its exit code (#Q4218, #Q4222)", async () => {
    // The project's default Agent host and agent account (#Q4636): the run
    // names neither.
    await ok(
      call(lore, owner, "setCapability", {
        params: { projectId: homeId, key: "plan" },
        body: { enabled: true, options: { feedback: true } },
      }),
    );
    const item = await ok<{ id: number; shortId: number }>(
      call(lore, owner, "submitFeedback", {
        params: { projectId: homeId },
        body: { title: "Save fails", description: "The button does nothing." },
      }),
    );
    const started = await ok<{ jobId?: string }>(
      call(lore, owner, "runPrompt", {
        params: { projectId: homeId, name: "work-feedback" },
        body: { args: { feedback: String(item.shortId) } },
      }),
    );
    expect(started.jobId).toBeDefined();
    const ended = await until(
      "the agent job to end",
      async () => {
        const listed = await ok<{
          items: Array<{ id: string; status: string; reason?: string }>;
        }>(
          call(lore, owner, "listProjectJobs", {
            params: { projectId: homeId },
          }),
        );
        const job = listed.items.find((it) => it.id === started.jobId);
        return job && !["queued", "running"].includes(job.status)
          ? job
          : undefined;
      },
      90_000,
    );
    expect(ended.status, `${ended.reason}\n${bay.log.slice(-2000)}`).toBe(
      "succeeded",
    );
    const log = await ok<{ stdout: string; stderr: string }>(
      call(lore, owner, "getJobLog", { params: { jobId: ended.id } }),
    );
    // A job on no quest naming no workspace has one of its own, never the
    // triage's (#Q4587).
    const workspace = `job-${ended.id.slice(0, 8)}`;
    expect(log.stdout).toContain(`agent ran in ${workspace} with a key`);
    // The account reached the agent, and only its redacted mark the log.
    expect(log.stdout).toContain("signed in with [redacted]");
    expect(`${log.stdout}${log.stderr}`).not.toContain(AGENT_TOKEN);
    expect(log.stderr).toMatch(
      new RegExp(`bay: \\S+ workspace \\S+/${workspace} ready`),
    );
    expect(log.stderr).toContain("agent exited with status 0");
    // The workspace stays on the host for the next run.
    const jobsBase = join(bay.root, "dev-jobs");
    const [projectDir] = readdirSync(jobsBase);
    expect(
      existsSync(join(jobsBase, projectDir ?? "", workspace, "agent-ran")),
    ).toBe(true);
  });

  it("runs a read job in the code at the default branch, already checked out at ./src, and keeps the commit (#Q4248)", async () => {
    await ok(
      call(lore, owner, "updateProjectById", {
        params: { id: homeId },
        body: { repositoryUrl: "https://github.com/acme/e2e" },
      }),
    );
    // The host's Bay says it prepares sources once its inventory landed.
    await until(
      "the host to report job sources",
      async () =>
        ((await readHost()) as { jobsSources?: boolean }).jobsSources ||
        undefined,
      60_000,
    );
    // And that its terminal acks carry the agent's final reply (#Q4288).
    expect(((await readHost()) as { jobsResult?: boolean }).jobsResult).toBe(
      true,
    );
    // A custom prompt that reads the code (#Q4282: `lore agent run text`
    // went; the source is set on the prompt).
    await ok(
      call(lore, owner, "createPrompt", {
        params: { projectId: homeId },
        body: { name: "read-code", text: "Read the code.", source: "read" },
      }),
    );
    const started = await ok<{ jobId?: string }>(
      call(lore, owner, "runPrompt", {
        params: { projectId: homeId, name: "read-code" },
        body: {},
      }),
    );
    const ended = await until(
      "the read job to end",
      async () => {
        const listed = await ok<{
          items: Array<{
            id: string;
            status: string;
            reason?: string;
            commit?: string;
            result?: string;
            input: {
              workspace?: string;
              source?: { mode: string };
              agentAccount?: { name: string };
            };
          }>;
        }>(
          call(lore, owner, "listProjectJobs", {
            params: { projectId: homeId },
          }),
        );
        const job = listed.items.find((it) => it.id === started.jobId);
        return job && !["queued", "running"].includes(job.status)
          ? job
          : undefined;
      },
      90_000,
    );
    expect(ended.status, `${ended.reason}\n${bay.log.slice(-2000)}`).toBe(
      "succeeded",
    );
    expect(ended.input.source).toEqual({ mode: "read" });
    // The job records the account it ran with (#Q4636).
    expect(ended.input.agentAccount?.name).toBe("e2e");
    // A job naming no workspace gets one of its own (#Q4587).
    expect(ended.input.workspace).toBe(`job-${ended.id.slice(0, 8)}`);
    expect(ended.commit).toBe(originHead);
    // The stub's final result line is the job's reply (#Q4288, #Q4275).
    expect(ended.result).toBe("OK");
    const log = await ok<{ stdout: string; stderr: string }>(
      call(lore, owner, "getJobLog", { params: { jobId: ended.id } }),
    );
    expect(log.stdout).toContain(`src at ${originHead}`);
    expect(log.stderr).toContain("mirror fetched");
    await ok(
      call(lore, owner, "updateProjectById", {
        params: { id: homeId },
        body: { repositoryUrl: null },
      }),
    );
  });

  it("runs a multi-turn persistent chat session over the real Bay chat lane (#Q4893)", async () => {
    await ok(
      call(lore, owner, "setCapability", {
        params: { projectId: homeId, key: "chat" },
        body: { enabled: true },
      }),
    );
    const rooms = await ok<{ items: Array<{ id: string; name: string }> }>(
      call(lore, owner, "listChatRooms", { params: { projectId: homeId } }),
    );
    const general = rooms.items.find((it) => it.name === "general")!;

    // Turn 1: fresh session starts a persistent chat-lane job on the real Bay.
    await ok(
      call(lore, owner, "sendChatMessage", {
        params: { projectId: homeId, roomId: general.id },
        body: { body: "@lore first live turn" },
      }),
    );
    type Msg = {
      id: string;
      agent?: string;
      body: string;
      agentRun?: { status: string; jobId?: string };
    };
    const answer1 = await until(
      "first live chat turn to finish",
      async () => {
        const page = await ok<{ items: Msg[] }>(
          call(lore, owner, "listChatMessages", {
            params: { projectId: homeId, roomId: general.id },
          }),
        );
        return page.items.find(
          (it) => it.agent === "lore" && it.agentRun?.status === "done",
        );
      },
      60_000,
    );
    expect(answer1.body).toBe("chat-turn-1");
    const jobId = answer1.agentRun?.jobId;
    expect(jobId).toBeTruthy();

    // Job stays live between turns on the chat lane in workspace `chat-<uuid>`.
    const liveJob = await ok<{
      id: string;
      status: string;
      input: { lane?: string; workspace?: string };
    }>(call(lore, owner, "getJob", { params: { jobId: jobId! } }));
    expect(liveJob.status).toBe("running");
    expect(liveJob.input.lane).toBe("chat");
    expect(liveJob.input.workspace).toMatch(/^chat-/);

    // Turn 2: reuses the live Bay job via `job-message` over the real WebSocket!
    await ok(
      call(lore, owner, "sendChatMessage", {
        params: { projectId: homeId, roomId: general.id },
        body: { body: "@lore second live turn" },
      }),
    );
    const answer2 = await until(
      "second live chat turn to finish on the same job",
      async () => {
        const page = await ok<{ items: Msg[] }>(
          call(lore, owner, "listChatMessages", {
            params: { projectId: homeId, roomId: general.id },
          }),
        );
        return page.items.find(
          (it) =>
            it.agent === "lore" &&
            it.id !== answer1.id &&
            it.agentRun?.status === "done",
        );
      },
      60_000,
    );
    expect(answer2.body).toBe("chat-turn-2");
    expect(answer2.agentRun?.jobId).toBe(jobId);

    // Cancel the persistent chat job cleanly so the suite moves on at once.
    await ok(call(lore, owner, "cancelJob", { params: { jobId: jobId! } }));
    await until(
      "chat job to cancel cleanly",
      async () => {
        const row = await ok<{ status: string }>(
          call(lore, owner, "getJob", { params: { jobId: jobId! } }),
        );
        return row.status !== "running" ? row : undefined;
      },
      30_000,
    );
  });

  it("reports an inventory after the welcome, and answers a query with a fresher one", async () => {
    const first = await until(
      "the first inventory to land",
      async () => {
        const read = await ok<InventoryResponse>(
          call(lore, owner, "getHostInventory", {
            params: { hostId: host.id },
          }),
        );
        return read.inventory ?? undefined;
      },
      60_000,
    );

    expect(first.reportedAt).toBeTruthy();
    expect(first.at).toBeTruthy();

    /*
     * The post-welcome push is the row above, and it is legitimately EMPTY:
     * it goes out before anything is deployed, and a host with no apps
     * reporting an empty list is the honest frame. So the app is waited for
     * rather than expected in that first row - which is also what the 5 s
     * coalescing floor means in practice, since the restart's own kick lands
     * after the ack the previous case already saw settle.
     */
    const listed = await until(
      "an inventory listing the app the restart case deployed",
      async () => {
        const read = await ok<InventoryResponse>(
          call(lore, owner, "getHostInventory", {
            params: { hostId: host.id },
          }),
        );
        return read.inventory?.apps.some(
          (a) => a.app === "demo" && a.env === "production",
        )
          ? read.inventory
          : undefined;
      },
      60_000,
    );

    const asked = await ok<{ asked: boolean }>(
      call(lore, owner, "refreshHost", { params: { hostId: host.id } }),
    );
    expect(asked.asked).toBe(true);

    const fresher = await until(
      "the query to be answered with a second inventory",
      async () => {
        const read = await ok<InventoryResponse>(
          call(lore, owner, "getHostInventory", {
            params: { hostId: host.id },
          }),
        );
        return read.inventory && read.inventory.reportedAt > listed.reportedAt
          ? read.inventory
          : undefined;
      },
      60_000,
    );
    expect(fresher.reportedAt > listed.reportedAt).toBe(true);
    // The refresh asked for the state, it did not reset it: an answer that
    // came back without the app would mean the query path builds a different
    // frame from the tick, which is the drift this case exists to catch.
    expect(fresher.apps.map((a) => `${a.app}/${a.env}`)).toContain(
      "demo/production",
    );
  });

  /**
   * Stop, then start, on the child runner, which is real on macOS too.
   *
   * Asserted through the inventory rather than through the ack: an ack says
   * the command finished, and the failure this guards against is the one
   * where it finished and the machine kept serving. `running: false` in a
   * frame the machine pushed itself is the only statement of that here.
   *
   * `stopped` beside it is the durable half. `running: false` alone is also
   * what a crashed app looks like, and the console draws the two differently
   * for a reason: only one of them survives a reboot on purpose.
   */
  it("stops an instance and starts it again, and the machine reports both", async () => {
    const instanceIn = (inv: InventorySnapshot) =>
      inv.apps.find((a) => a.app === "demo" && a.env === "production");

    const inventoryShows = (
      what: string,
      predicate: (app: InventoryApp) => boolean,
    ) =>
      until(
        what,
        async () => {
          const read = await ok<InventoryResponse>(
            call(lore, owner, "getHostInventory", {
              params: { hostId: host.id },
            }),
          );
          const app = read.inventory && instanceIn(read.inventory);
          return app && predicate(app) ? app : undefined;
        },
        60_000,
      );

    const stopped = await ok(
      enqueue({ kind: "stop", app: "demo", environment: "production" }),
    );
    const stopSettled = await commandSettles(stopped.id);
    expect(stopSettled.status, stopSettled.reason).toBe("done");

    const down = await inventoryShows(
      "the machine to report the instance down and stopped on purpose",
      (app) => app.running === false && app.stopped === true,
    );
    expect(down.running).toBe(false);
    expect(down.stopped).toBe(true);

    const started = await ok(
      enqueue({ kind: "start", app: "demo", environment: "production" }),
    );
    const startSettled = await commandSettles(started.id);
    expect(startSettled.status, startSettled.reason).toBe("done");

    const up = await inventoryShows(
      "the machine to report the instance back up with the intent cleared",
      (app) => app.running === true,
    );
    // Cleared, not merely overridden: the flag is what the boot loop reads,
    // so an app left `stopped: true` while running goes down at the next
    // restart of Bay for no reason anybody would connect to this click.
    expect(up.stopped).toBeFalsy();
  });

  it("refuses a deploy at enqueue while deployAllowed is off, then runs one to done with an empty secret set", async () => {
    const project = await ok<{ id: number }>(
      call(lore, owner, "createProject", {
        body: {
          title: "Bay E2E",
          // Apps with deploys on: a Bay deploy names the copy it is for.
          capabilities: [
            {
              key: "ship",
              options: { track: true, deploy: true, stacks: true },
            },
          ],
        },
      }),
    );
    projectId = project.id;

    const app = await packApp(work, "second");
    const pushed = await ok<{ artifact: ArtifactRow }>(
      call(lore, owner, "pushArtifact", {
        params: { projectId },
        form: artifactForm(app.bytes),
      }),
    );
    expect(pushed.artifact.sha256).toBe(sha256(app.bytes));

    await ok(
      call(lore, owner, "attachHost", {
        params: { projectId },
        body: { hostId: host.id },
      }),
    );
    // ⚠️ The copy the deploy is FOR (#Q2475). Its stored name is what Bay
    // composes the instance from, so a deploy with no copy is refused.
    await ok(
      call(lore, owner, "createApp", {
        params: { projectId },
        body: { app: "demo", env: "production" },
      }),
    );
    await ok(
      call(lore, owner, "updateApp", {
        params: { projectId, app: "demo", env: "production" },
        body: { hostId: host.id },
      }),
    );

    // Off by default: refused server-side, before anything reaches the machine.
    const refused = await enqueue({
      kind: "deploy",
      artifactId: pushed.artifact.id,
      environment: "production",
    });
    expect(refused.status, refused.text).toBe(403);

    await ok(
      call(lore, owner, "updateHost", {
        params: { hostId: host.id },
        body: { deployAllowed: true },
      }),
    );
    const queued = await ok(
      enqueue({
        kind: "deploy",
        artifactId: pushed.artifact.id,
        environment: "production",
      }),
    );
    const settled = await commandSettles(queued.id);
    expect(settled.status, settled.reason).toBe("done");
    // ⚠️ The machine has to run the copy under the name Lore looks it up by,
    // project segment included (#Q3285). The frame once dropped the segment:
    // the deploy still came back done, as `<app>/<env>`, and the copy's
    // Backups tab then asked the machine for an instance it did not have.
    const reported = await until(
      "the machine to report the copy under the name Lore looks up",
      async () => {
        const view = await ok<{ status: string; machineApp?: string }>(
          call(lore, owner, "getAppBackup", {
            params: { projectId, app: "demo", env: "production" },
          }),
        );
        return view.status === "reported" ? view : undefined;
      },
      60_000,
    );
    expect(reported.machineApp).toMatch(/.-demo$/);
    // Bay names a pulled artifact after its digest and the CURRENT suffix.
    // The suffix is only a file name — `untar` sniffs the compression from the
    // stream — but the cache lookup composes it, so the two have to agree.
    expect(
      existsSync(
        join(bay.root, "artifacts", `${pushed.artifact.sha256}.tar.zst`),
      ),
    ).toBe(true);
  });

  /**
   * The upgrade of Bay itself (#E152), on the one Bay this suite has: a
   * development build, started by hand. It says so on its inventory (`dev`,
   * `manual`), and Lore refuses to send it an upgrade, with the reason,
   * before a row exists. What a release under systemd does with the command
   * is Bay's own suite; what is proved here is that the two agree on the
   * inventory fields and that the refusal reaches the caller.
   */
  it("refuses to upgrade a development Bay started by hand, and says why", async () => {
    const reported = await until(
      "an inventory saying how this Bay can be upgraded",
      async () => {
        const read = await ok<InventoryResponse>(
          call(lore, owner, "getHostInventory", {
            params: { hostId: host.id },
          }),
        );
        return read.inventory?.upgradeMode ? read.inventory : undefined;
      },
      60_000,
    );
    expect(reported.bayVersion).toBe("dev");
    expect(reported.upgradeMode).toBe("manual");
    // A build with no release version is neither behind nor ahead.
    expect(reported.upgradeAvailable).toBe(false);
    expect(reported.upgradeByHand).toBe(false);

    const before = (await commands()).length;
    const refused = await enqueue({ kind: "upgrade", version: "9.9.9" });
    expect(refused.status, refused.text).toBe(400);
    expect(refused.text).toContain("no release version (dev)");
    // Not a version at all: stopped at the door, like any malformed body.
    const malformed = await enqueue({ kind: "upgrade", version: "latest" });
    expect(malformed.status, malformed.text).toBeGreaterThanOrEqual(400);
    expect((await commands()).length).toBe(before);
  });

  it("deploys a stack to the real Bay: variables pulled, routes applied, outcome recorded", async () => {
    // Runs after the deploy case above, which lent the host to the project
    // and allowed deploys on it.
    const stack = await ok<{ id: string }>(
      call(lore, owner, "createStack", {
        params: { projectId },
        body: { name: "e2estack", hostId: host.id },
      }),
    );
    const env = await ok<{ id: string }>(
      call(lore, owner, "createStackEnvironment", {
        params: { projectId, stackId: stack.id },
        body: { env: "production" },
      }),
    );
    const params = { projectId, stackId: stack.id, environmentId: env.id };
    await ok(
      call(lore, owner, "addStackRoute", {
        params,
        body: { service: "web", domain: "web-e2e.example.test" },
      }),
    );
    await ok(
      call(lore, owner, "setStackVariable", {
        params,
        body: { key: "GREETING", generate: 32 },
      }),
    );
    const compose = [
      "services:",
      "  web:",
      "    image: busybox:1.37",
      '    command: ["httpd", "-f", "-p", "8080"]',
      '    ports: ["8080"]',
      "    environment:",
      "      GREETING: ${GREETING}",
      "",
    ].join("\n");
    const form = new FormData();
    form.append("file", new Blob([compose]), "compose.yml");
    await ok(
      call(lore, owner, "uploadStackRevision", {
        params: { projectId, stackId: stack.id },
        form,
      }),
    );

    try {
      const deployed = await ok<{ commandId: string }>(
        call(lore, owner, "deployStackEnvironment", { params, body: {} }),
      );
      const settled = await commandSettles(deployed.commandId);
      expect(
        settled.status,
        `${settled.reason}\nbay log:\n${bay.log.slice(-2000)}`,
      ).toBe("done");

      const log = await ok<{
        items: Array<{ status: string; services?: string }>;
      }>(call(lore, owner, "listStackDeployments", { params }));
      expect(log.items[0].status).toBe("succeeded");
      const services = JSON.parse(log.items[0].services ?? "[]") as Array<{
        service: string;
        domains?: string[];
      }>;
      expect(services.find((s) => s.service === "web")?.domains).toContain(
        "web-e2e.example.test",
      );
    } finally {
      await bayCli(bay, [
        "stack",
        "destroy",
        "e2estack/production",
        "--purge",
        "--yes",
      ]).catch(() => undefined);
    }
  });

  it("runs Bob's stack from the lore CLI: create, a generated secret, a route, a bundled deploy", async () => {
    // The built bin, as a host runs it (#Q2700, #Q2701), against the host
    // the deploy case above lent and opened to deploys, with an API key as
    // CI would hold one.
    const bin = join(ROOT, "packages/@alepha/lore/dist/bin/index.js");
    if (!existsSync(bin)) {
      throw new Error(
        "packages/@alepha/lore/dist is missing: run `yarn build` first",
      );
    }
    const key = await ok<{ token: string }>(
      call(lore, owner, "createApiKey", { body: { name: "bob cli" } }),
    );
    const dir = join(work, "bob");
    await mkdir(join(dir, "site"), { recursive: true });
    await writeFile(join(dir, "site", "index.html"), "bob was here\n");
    await writeFile(
      join(dir, "compose.yml"),
      [
        "services:",
        "  web:",
        "    image: busybox:1.37",
        '    command: ["httpd", "-f", "-p", "8080", "-h", "/www"]',
        '    ports: ["8080"]',
        "    volumes:",
        '      - "./site:/www:ro"',
        "    environment:",
        "      APP_SECRET: ${APP_SECRET}",
        "",
      ].join("\n"),
    );
    const cli = (args: string[]): Promise<Ran> =>
      new Promise((resolveRun, reject) => {
        const child = spawn("node", [bin, ...args, "--name", "bob"], {
          cwd: dir,
          env: {
            ...process.env,
            // vitest's NODE_ENV=test would boot the CLI on an in-memory
            // file system, where the compose file does not exist.
            NODE_ENV: "development",
            LORE_URL: lore.url,
            LORE_API_KEY: key.token,
            LORE_PROJECT: String(projectId),
            CLAUDECODE: "",
            NO_COLOR: "1",
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.on("error", reject);
        child.on("close", (code) => resolveRun({ code: code ?? -1, out }));
      });

    try {
      const created = await cli(["stack", "create", "--host", "ovh-1"]);
      expect(created.code, created.out).toBe(0);
      // Set before the first deploy, which needs it: the environment is
      // created by the write.
      const secret = await cli([
        "stack",
        "secrets",
        "set",
        "APP_SECRET",
        "--generate",
        "--env",
        "production",
      ]);
      expect(secret.code, secret.out).toBe(0);
      const route = await cli([
        "stack",
        "route",
        "add",
        "web",
        "--domain",
        "bob-e2e.example.test",
        "--env",
        "production",
      ]);
      expect(route.code, route.out).toBe(0);

      const deployed = await cli(["stack", "deploy", "--env", "production"]);
      expect(
        deployed.code,
        `${deployed.out}\nbay log:\n${bay.log.slice(-2000)}`,
      ).toBe(0);
      expect(deployed.out).toContain("Uploaded revision 1");

      const ps = await cli(["stack", "ps", "--env", "production"]);
      expect(ps.code, ps.out).toBe(0);
      expect(ps.out).toContain("web");
    } finally {
      await bayCli(bay, [
        "stack",
        "destroy",
        "bob/production",
        "--purge",
        "--yes",
      ]).catch(() => undefined);
    }
  });

  it("fails a deploy whose digest no longer matches, with no partial state", async () => {
    // A tag Bay has never pulled: an artifact it already holds under its
    // digest would be deployed from the cache, which is the point of the
    // cache and not the case under test.
    const fresh = await packApp(work, "fourth");
    await ok(
      call(lore, owner, "pushArtifact", {
        params: { projectId },
        form: artifactForm(fresh.bytes, false, "2.0.0"),
      }),
    );
    const current = await currentArtifact("2.0.0");
    expect(
      existsSync(join(bay.root, "artifacts", `${current.sha256}.tar.gz`)),
    ).toBe(false);

    // Queue while the machine is away, so the command waits for the next hello.
    await stopBay(bay);
    const queued = await ok(
      enqueue({
        kind: "deploy",
        artifactId: current.id,
        environment: "production",
      }),
    );
    expect(queued.status).toBe("pending");

    // The tag moves onto other bytes before the machine comes back: the
    // command's snapshot names a digest the row no longer holds, and the
    // sink refuses to serve it.
    const moved = await packApp(work, "fifth");
    await ok(
      call(lore, owner, "pushArtifact", {
        params: { projectId },
        form: artifactForm(moved.bytes, true, "2.0.0"),
      }),
    );
    expect((await currentArtifact("2.0.0")).sha256).not.toBe(current.sha256);

    await startBay(bay);
    const settled = await commandSettles(queued.id);
    expect(settled.status).toBe("failed");
    expect(settled.reason ?? "").toMatch(/404|refus/i);
    expect(
      existsSync(join(bay.root, "artifacts", `${current.sha256}.tar.gz`)),
    ).toBe(false);
    // The app that was serving still is.
    const listed = await bayCli(bay, ["list"]);
    expect(listed.out).toContain("demo");
  });

  it("lets a borrowing project's member see the loan but never the secret, the console, or the home's other hosts", async () => {
    const other = await ok<HostRow>(
      call(lore, owner, "createProjectHost", {
        params: { projectId: homeId },
        body: { slug: "hetzner" },
      }),
    );
    const member = await signUp(lore, "member");
    await ok(
      call(lore, owner, "createInvitation", {
        body: {
          email: member.email,
          resourceType: "project",
          resourceId: String(projectId),
        },
      }),
    );
    const inbox = await ok<Array<{ id: string }>>(
      call(lore, member, "listMyInvitations"),
    );
    expect(inbox.length).toBe(1);
    await ok(
      call(lore, member, "acceptInvitation", { params: { id: inbox[0].id } }),
    );

    const lent = await ok<{ items: Array<Record<string, unknown>> }>(
      call(lore, member, "listProjectHosts", { params: { projectId } }),
    );
    expect(lent.items.map((i) => i.slug)).toEqual(["ovh-1"]);
    const text = JSON.stringify(lent);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("hetzner");

    // Not a member of the home project: refused the console (#E126).
    expect(
      (
        await call(lore, member, "getHost", {
          params: { hostId: host.id },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(lore, member, "getHost", {
          params: { hostId: other.id },
        })
      ).status,
    ).toBe(403);
    const mine = await ok<{ items: unknown[] }>(
      call(lore, member, "listMyHosts"),
    );
    expect(mine.items).toEqual([]);
  });

  it("walks a host through the lore CLI: added in one project, lent to a second, moved there, deleted", async () => {
    // #Q3282: the slug resolves per home project, the managing verbs act on
    // the hosts the project is the home of, and a move keeps the loans.
    const bin = join(ROOT, "packages/@alepha/lore/dist/bin/index.js");
    const key = await ok<{ token: string }>(
      call(lore, owner, "createApiKey", { body: { name: "host cli" } }),
    );
    const cli = (args: string[]): Promise<Ran> =>
      new Promise((resolveRun, reject) => {
        const child = spawn("node", [bin, ...args], {
          cwd: work,
          env: {
            ...process.env,
            NODE_ENV: "development",
            LORE_URL: lore.url,
            LORE_API_KEY: key.token,
            LORE_PROJECT: "",
            CLAUDECODE: "",
            NO_COLOR: "1",
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.on("error", reject);
        child.on("close", (code) => resolveRun({ code: code ?? -1, out }));
      });

    const added = await cli(["host", "add", "tmp-move", "-p", String(homeId)]);
    expect(added.code, added.out).toBe(0);
    const lent = await cli([
      "host",
      "lend",
      "tmp-move",
      "-p",
      String(projectId),
    ]);
    expect(lent.code, lent.out).toBe(0);
    // The borrowing project cannot delete what it only borrows.
    const notHome = await cli([
      "host",
      "delete",
      "tmp-move",
      "-p",
      String(projectId),
      "--yes",
    ]);
    expect(notHome.code).not.toBe(0);
    expect(notHome.out).toContain("is the home of no host named tmp-move");

    const moved = await cli([
      "host",
      "move",
      "tmp-move",
      "-p",
      String(homeId),
      "--to",
      String(projectId),
      "--yes",
    ]);
    expect(moved.code, moved.out).toBe(0);
    expect(moved.out).toContain("Still lent to:");
    const listed = await cli(["host", "list", "-p", String(projectId)]);
    expect(listed.out).toMatch(/tmp-move[\s\S]*home/);

    const deleted = await cli([
      "host",
      "delete",
      "tmp-move",
      "-p",
      String(projectId),
      "--yes",
    ]);
    expect(deleted.code, deleted.out).toBe(0);
  });

  it("deploys a copy of each project onto the host, moves it, and both deploy again", async () => {
    // #Q3284: the home project and the borrowing one each deploy a copy; the
    // host then moves to the borrower, and the previous home keeps
    // deploying through its loan, with the machine none the wiser.
    // Two copies named alike on one machine are ambiguous for the secret
    // pull, which refuses them on purpose, so the home's copy is `homeapp`.
    let pushes = 0;
    const deployIn = async (target: number, marker: string, name: string) => {
      const app = await packApp(work, marker, name);
      pushes += 1;
      const pushed = await ok<{ artifact: ArtifactRow }>(
        call(lore, owner, "pushArtifact", {
          params: { projectId: target },
          form: artifactForm(app.bytes, false, `3.0.${pushes}`, name),
        }),
      );
      const queued = await ok(
        enqueue({
          kind: "deploy",
          artifactId: pushed.artifact.id,
          environment: "production",
        }),
      );
      const settled = await commandSettles(queued.id);
      expect(settled.status, settled.reason).toBe("done");
    };

    // The home project's own copy: Apps with deploys, the copy pointed here.
    await ok(
      call(lore, owner, "setCapability", {
        params: { projectId: homeId, key: "ship" },
        body: { enabled: true, options: { track: true, deploy: true } },
      }),
    );
    await ok(
      call(lore, owner, "createApp", {
        params: { projectId: homeId },
        body: { app: "homeapp", env: "production" },
      }),
    );
    await ok(
      call(lore, owner, "updateApp", {
        params: { projectId: homeId, app: "homeapp", env: "production" },
        body: { hostId: host.id },
      }),
    );
    await deployIn(homeId, "home-before", "homeapp");
    await deployIn(projectId, "borrower-before", "demo");

    const moved = await ok<{
      host: { project?: { id: number }; slug: string };
      loans: Array<{ id: number }>;
    }>(
      call(lore, owner, "moveHost", {
        params: { hostId: host.id },
        body: { projectId },
      }),
    );
    expect(moved.host.project?.id).toBe(projectId);
    expect(moved.host.slug).toBe("ovh-1");
    expect(moved.loans.map((loan) => loan.id).sort((a, b) => a - b)).toEqual(
      [homeId, projectId].sort((a, b) => a - b),
    );

    await deployIn(homeId, "home-after", "homeapp");
    await deployIn(projectId, "borrower-after", "demo");
    // The machine noticed nothing: still online, same host.
    expect((await readHost()).online).toBe(true);
    // The delete case below expects one copy on the host, the borrower's.
    await ok(
      call(lore, owner, "updateApp", {
        params: { projectId: homeId, app: "homeapp", env: "production" },
        body: { hostId: null },
      }),
    );
  });

  it("rotating and then deleting the host make the next dial a 401 that hands over nothing", async () => {
    await ok(call(lore, owner, "rotateHost", { params: { hostId: host.id } }));

    // The live socket is not cut by a rotation; the next dial is what is
    // refused, so the machine is restarted to force one.
    await stopBay(bay);
    await startBay(bay);
    const refused = await untilRefused("the rotated secret");
    expect(refused).toContain("down");
    expect(refused).not.toContain("est_");

    // A host that is still some copy's deploy target cannot be deleted,
    // and the deploy test above pointed `demo/production` at this one.
    await ok(
      call(lore, owner, "updateApp", {
        params: { projectId, app: "demo", env: "production" },
        body: { hostId: null },
      }),
    );
    // Nor one a stack deploys to (#Q3131): the stack cases above made two.
    // Each environment is forgotten, then each stack deleted (#Q3136).
    const { items: stacks } = await ok<{
      items: Array<{ id: string; environments: Array<{ id: string }> }>;
    }>(call(lore, owner, "listStacks", { params: { projectId } }));
    for (const stack of stacks) {
      for (const environment of stack.environments) {
        await ok(
          call(lore, owner, "deleteStackEnvironment", {
            params: {
              projectId,
              stackId: stack.id,
              environmentId: environment.id,
            },
          }),
        );
      }
      await ok(
        call(lore, owner, "deleteStack", {
          params: { projectId, stackId: stack.id },
        }),
      );
    }
    const gone = await call(lore, owner, "deleteHost", {
      params: { hostId: host.id },
    });
    expect(gone.status, gone.text).toBe(200);
    await stopBay(bay);
    await startBay(bay);
    const stillRefused = await untilRefused("the deleted host");
    expect(stillRefused).toContain("down");
  });
});
