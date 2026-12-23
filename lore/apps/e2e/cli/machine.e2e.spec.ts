/**
 * The TypeScript Bay as a machine installs it, against a real Lore (#Q5094).
 *
 * Every other Bay test runs the source. This one runs what `install.sh`
 * installs: Bay is built at three versions (`bay/scripts/build.ts
 * --version`), published to a verdaccio on loopback, installed by
 * `bay/install.sh` with the Bun it pins, and run from the shim it
 * writes. The registry carries no npm provenance, so the install runs with
 * `BAY_INSECURE_REGISTRY=1`, which Bay honours for a loopback registry only.
 *
 * Against a Lore booted from `apps/lore/dist` on an in-memory database:
 * enrolment with a one-time token, the machine-only `/api/_links`, the
 * `/ws/machines` link, Lore's configuration applied and acknowledged, metric
 * readings, apps the machine turned on itself kept through an ingress set
 * from Lore, a Compose stack Lore sends to the machine, an app deployed with
 * the installed `bay` (HTTP and WebSocket through Bay's proxy, a SQLite
 * backup to a folder and its restore), and Lore's upgrade to the next
 * version, then to one that never becomes ready, which Bay rolls back.
 *
 * Agent jobs and app deploys sent by Lore are not here: Lore cannot send
 * either to a machine yet (#Q4968, #Q5091).
 *
 * ⚠️ Linux with Docker (and Compose) only, and it FAILS elsewhere rather
 * than skip: a skipped e2e is a green that ran nothing. It downloads Bun's
 * release from GitHub. Requires `yarn build` first, like the other suites.
 * Run with `yarn e2e-machine` from `lore/`.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  createServer as createHttpServer,
  request as httpRequest,
} from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";

const LORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO = resolve(LORE_ROOT, "..");
const BAY_DIR = join(REPO, "bay");
const LORE_DIR = join(LORE_ROOT, "apps", "lore");
const PASSWORD = "GoodPassw0rd!";
/** The three versions published: installed, upgraded to, rolled back from. */
const FIRST = "9.0.0";
const NEXT = "9.0.1";
const BROKEN = "9.0.2";

// ---------------------------------------------------------------------------
// processes
// ---------------------------------------------------------------------------

interface Ran {
  code: number;
  out: string;
}

const run = (
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string>; input?: string } = {},
): Promise<Ran> =>
  new Promise((done, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? REPO,
      env: { ...process.env, ...options.env },
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => done({ code: code ?? -1, out }));
    if (options.input !== undefined) child.stdin?.end(options.input);
  });

const must = async (ran: Promise<Ran>, what: string): Promise<string> => {
  const r = await ran;
  if (r.code !== 0) throw new Error(`${what} exited ${r.code}:\n${r.out}`);
  return r.out;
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

/**
 * One request to Bay's proxy for `host`. Not `fetch`: it drops a `Host`
 * header, and the proxy routes by it.
 */
const viaProxy = (
  port: number,
  host: string,
  path: string,
  method = "GET",
): Promise<{ status: number; body: string }> =>
  new Promise((done, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, path, method, headers: { host } },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => done({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.setTimeout(5_000, () => req.destroy(new Error("timed out")));
    req.end();
  });

// ---------------------------------------------------------------------------
// Lore, over its HTTP API, by action name
// ---------------------------------------------------------------------------

interface Registry {
  prefix?: string;
  actions: Record<string, { path: string; method?: string }>;
}

interface Session {
  token: string;
  api: Registry;
}

interface Lore {
  url: string;
  dataDir: string;
  child: ChildProcess;
  log: () => string;
  fullLog: () => string;
}

interface Answer<T> {
  status: number;
  data: T;
  text: string;
}

const bootLore = async (): Promise<Lore> => {
  if (!existsSync(join(LORE_DIR, "dist"))) {
    throw new Error("apps/lore/dist is missing: run `yarn build` first");
  }
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), "lore-machine-e2e-"));
  const child = spawn("bun", ["dist"], {
    cwd: LORE_DIR,
    env: {
      ...process.env,
      SERVER_PORT: String(port),
      SERVER_HOST: "127.0.0.1",
      DATABASE_URL: ":memory:",
      DATA_DIR: dataDir,
      APP_SECRET: "machine-e2e-secret",
      REGISTRATION_IP_MAX_ATTEMPTS: "1000",
      // Blanked, not unset: bun reads `apps/lore/.env`, whose keys would turn
      // the captcha on and refuse the account registered below (#Q6257).
      TURNSTILE_SITE_KEY: "",
      TURNSTILE_SECRET_KEY: "",
      LOG_FORMAT: "json",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (d) => (output += d));
  child.stderr?.on("data", (d) => (output += d));
  const url = `http://127.0.0.1:${port}`;
  try {
    await until("Lore to listen", async () => {
      if (child.exitCode !== null) {
        throw new Error(
          `Lore exited ${child.exitCode}:\n${output.slice(-3000)}`,
        );
      }
      // `/readyz` checks `alepha.isReady()` directly and answers 503 until
      // migrations finish, even under Vitest where `ServerNotReadyProvider` is off.
      const res = await fetch(`${url}/readyz`, {
        signal: AbortSignal.timeout(1_000),
      });
      return res.ok ? true : undefined;
    });
  } catch (error) {
    // The caller never gets this server, so `afterAll` cannot stop it.
    child.kill("SIGKILL");
    rmSync(dataDir, { recursive: true, force: true });
    throw error;
  }
  return {
    url,
    dataDir,
    child,
    log: () => output.slice(-3000),
    fullLog: () => output,
  };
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
  if (options.form) body = options.form;
  else if (options.body !== undefined) {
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
    body?: unknown;
    form?: FormData;
  } = {},
): Promise<Answer<T>> => {
  const entry = session.api.actions[action];
  if (!entry) throw new Error(`no API action named ${action}`);
  let path = entry.path;
  for (const [key, value] of Object.entries(options.params ?? {})) {
    path = path.replace(`:${key}`, encodeURIComponent(String(value)));
  }
  return request<T>(
    lore,
    entry.method ?? "GET",
    `${session.api.prefix ?? "/api"}${path}`,
    { token: session.token, body: options.body, form: options.form },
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
  const email = `owner-${Date.now()}@example.com`;
  const intent = await ok<{ intentId: string }>(
    request(lore, "POST", "/api/users/register", {
      body: { email, password: PASSWORD, username: `owner${Date.now() % 1e5}` },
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

// ---------------------------------------------------------------------------
// the registry: verdaccio on loopback, three Bay versions published
// ---------------------------------------------------------------------------

/**
 * Bay built at `version` into a package folder shaped like the one npm
 * serves: `dist/bay.js`, the readme, and package.json at that version with
 * no devDependencies or scripts. `broken` replaces bay.js by one that
 * answers `version` and never serves: an upgrade to it must roll back.
 */
const packBay = async (
  work: string,
  version: string,
  broken = false,
): Promise<string> => {
  const dir = join(work, `bay-${version}`);
  mkdirSync(join(dir, "dist"), { recursive: true });
  const manifest = JSON.parse(
    readFileSync(join(BAY_DIR, "package.json"), "utf8"),
  ) as Record<string, unknown>;
  delete manifest.devDependencies;
  delete manifest.scripts;
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ ...manifest, version }, null, 2),
  );
  cpSync(join(BAY_DIR, "README.md"), join(dir, "README.md"));
  if (broken) {
    const bun = (manifest.bay as { bun: string }).bun;
    writeFileSync(
      join(dir, "dist", "bay.js"),
      `#!/usr/bin/env bun
if (process.argv.includes("version")) {
  console.log(JSON.stringify({ version: ${JSON.stringify(version)}, bun: Bun.version, pinnedBun: ${JSON.stringify(bun)} }));
  process.exit(0);
}
// Never ready: the handoff waits, then stops this successor.
setInterval(() => {}, 1 << 30);
`,
    );
    chmodSync(join(dir, "dist", "bay.js"), 0o755);
  } else {
    await must(
      run(
        "bun",
        [
          join(BAY_DIR, "scripts", "build.ts"),
          "--version",
          version,
          "--outdir",
          join(dir, "dist"),
        ],
        { cwd: BAY_DIR },
      ),
      `building Bay ${version}`,
    );
  }
  return dir;
};

interface Verdaccio {
  url: string;
  name: string;
}

const startVerdaccio = async (work: string): Promise<Verdaccio> => {
  const port = await freePort();
  const name = `bay-e2e-verdaccio-${port}`;
  const config = join(work, "verdaccio.yaml");
  // Our own package is never proxied: verdaccio serves what this suite
  // published and nothing else under that name.
  writeFileSync(
    config,
    [
      "storage: /verdaccio/storage",
      "listen: 0.0.0.0:4873",
      "uplinks:",
      "  npmjs:",
      "    url: https://registry.npmjs.org/",
      "packages:",
      '  "@alepha/bay":',
      "    access: $all",
      "    publish: $all",
      '  "**":',
      "    access: $all",
      "    proxy: npmjs",
      "log: { type: stdout, format: pretty, level: warn }",
      "",
    ].join("\n"),
  );
  chmodSync(config, 0o644);
  await must(
    run("docker", [
      "run",
      "-d",
      "--rm",
      "--name",
      name,
      "-p",
      `127.0.0.1:${port}:4873`,
      "-v",
      `${config}:/verdaccio/conf/config.yaml:ro`,
      "verdaccio/verdaccio:6",
    ]),
    "starting verdaccio",
  );
  const url = `http://127.0.0.1:${port}`;
  await until("verdaccio to answer", async () => {
    const res = await fetch(`${url}/-/ping`, {
      signal: AbortSignal.timeout(1_000),
    });
    return res.ok ? true : undefined;
  });
  return { url, name };
};

const publish = async (registry: string, dir: string): Promise<void> => {
  const host = registry.replace(/^https?:/, "");
  await must(
    run(
      "npm",
      [
        "publish",
        dir,
        "--registry",
        `${registry}/`,
        `--${host}/:_authToken=e2e`,
        "--access",
        "public",
      ],
      { cwd: dir },
    ),
    `publishing ${dir}`,
  );
};

// ---------------------------------------------------------------------------
// the app: Bun.serve with a WebSocket echo and a SQLite counter
// ---------------------------------------------------------------------------

const packApp = async (work: string): Promise<string> => {
  const src = join(work, "app");
  mkdirSync(src, { recursive: true });
  writeFileSync(
    join(src, "manifest.json"),
    JSON.stringify({
      project: "demo",
      runtimes: [{ runtime: "bun", entry: "index.js" }],
      // Bay gives the app a SQLite file in its data folder, the one it
      // backs up, as DATABASE_URL.
      resources: { hasDatabase: true },
    }),
  );
  writeFileSync(
    join(src, "index.js"),
    `import { Database } from "bun:sqlite";
const db = new Database(process.env.DATABASE_URL.replace("sqlite://", ""), { create: true });
db.run("create table if not exists hits (n integer)");
const count = () => db.query("select count(*) as n from hits").get().n;
Bun.serve({
  hostname: process.env.SERVER_HOST,
  port: Number(process.env.SERVER_PORT),
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/ws" && server.upgrade(req)) return;
    if (req.method === "POST" && url.pathname === "/hit") db.run("insert into hits values (1)");
    return Response.json({ status: "ok", hits: count() });
  },
  websocket: { message(ws, message) { ws.send("echo:" + message); } },
});
`,
  );
  const archive = join(work, "demo.tar.gz");
  await must(run("tar", ["-czf", archive, "-C", src, "."]), "packing the app");
  return archive;
};

// ---------------------------------------------------------------------------
// the suite
// ---------------------------------------------------------------------------

interface MachineRow {
  id: string;
  slug: string;
  online: boolean;
  enrolled: boolean;
  version?: string;
  configRevision?: number;
  configAckRevision?: number;
  configError?: string;
}

interface MachineDetail extends MachineRow {
  config?: Record<string, unknown>;
  stats: Array<Record<string, unknown>>;
  events: Array<{ kind: string; data?: Record<string, unknown> }>;
  commands: Array<{ id: string; kind: string; status: string }>;
}

interface BunMirror {
  url: string;
  close: () => Promise<void>;
}

/**
 * Serves pre-cached Bun release assets (`bun-v<version>/SHASUMS256.txt` and
 * `bun-v<version>/<asset>.zip`) over loopback so `bay/install.sh` still runs
 * its full HTTP download and SHA-256 verification path without hitting GitHub
 * Releases on every CI run (#Q5624).
 */
const startBunMirror = async (cacheDir: string): Promise<BunMirror> => {
  const root = resolve(cacheDir);
  const server = createHttpServer((req, res) => {
    const pathname = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
    const target = resolve(root, pathname.replace(/^\/+/, ""));
    if (
      (target !== root && !target.startsWith(`${root}${sep}`)) ||
      !existsSync(target) ||
      !statSync(target).isFile()
    ) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-length": String(statSync(target).size) });
    createReadStream(target).pipe(res);
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => done());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("failed to bind Bun release mirror");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
};

describe("a machine running the installed @alepha/bay", () => {
  let work = "";
  let lore: Lore;
  let owner: Session;
  let registry: Verdaccio | undefined;
  let bunMirror: BunMirror | undefined;
  let projectId = 0;
  let machine: MachineRow;
  let bay: ChildProcess | undefined;
  let bayLog = "";
  let proxyPort = 0;
  const env: Record<string, string> = {};

  const shim = () => join(work, "bin", "bay");
  const bayCli = (args: string[], input?: string) =>
    run(shim(), args, { env, input });
  const detail = () =>
    ok<MachineDetail>(
      call(lore, owner, "getMachine", {
        params: { projectId, machine: machine.slug },
      }),
    );

  beforeAll(async () => {
    if (process.platform !== "linux") {
      throw new Error(
        "the machine e2e runs on Linux with Docker: apps and stacks are Linux-only",
      );
    }
    await must(run("docker", ["compose", "version"]), "docker compose");

    work = mkdtempSync(join(tmpdir(), "bay-machine-e2e-"));
    registry = await startVerdaccio(work);
    for (const [version, broken] of [
      [FIRST, false],
      [NEXT, false],
      [BROKEN, true],
    ] as const) {
      await publish(registry.url, await packBay(work, version, broken));
    }

    lore = await bootLore();
    owner = await signUp(lore);
    const project = await ok<{ id: number }>(
      call(lore, owner, "createProject", {
        body: {
          title: "Machine E2E",
          capabilities: [
            { key: "ship", options: { deploy: true, stacks: true } },
          ],
        },
      }),
    );
    projectId = project.id;
    proxyPort = await freePort();

    if (
      !process.env.BAY_BUN_RELEASES &&
      process.env.BAY_BUN_CACHE_DIR &&
      existsSync(process.env.BAY_BUN_CACHE_DIR)
    ) {
      bunMirror = await startBunMirror(process.env.BAY_BUN_CACHE_DIR);
    }

    Object.assign(env, {
      BAY_HOME: join(work, "home"),
      BAY_PREFIX: join(work, "prefix"),
      BAY_SHIM: join(work, "bin", "bay"),
      BAY_REGISTRY: registry.url,
      BAY_INSECURE_REGISTRY: "1",
      ...(process.env.BAY_BUN_RELEASES
        ? { BAY_BUN_RELEASES: process.env.BAY_BUN_RELEASES }
        : bunMirror
          ? { BAY_BUN_RELEASES: bunMirror.url }
          : {}),
      // Never the runner's own Bun cache: these packages exist only here.
      BUN_INSTALL_CACHE_DIR: join(work, "bun-cache"),
    });
  }, 600_000);

  afterAll(async () => {
    const logDir = process.env.E2E_LOG_DIR;
    if (logDir) {
      try {
        mkdirSync(logDir, { recursive: true });
        writeFileSync(join(logDir, "machine-bay.log"), bayLog);
        writeFileSync(join(logDir, "machine-lore.log"), lore?.fullLog() ?? "");
      } catch {}
    }
    // The Bay that answers now may be a successor this suite never spawned.
    if (existsSync(shim()))
      await bayCli(["stop", "--user"]).catch(() => undefined);
    bay?.kill("SIGKILL");
    lore?.child.kill("SIGKILL");
    await bunMirror?.close();
    if (registry) spawnSync("docker", ["rm", "-f", registry.name]);
    // The app's containers, then the stack's Compose project and network.
    spawnSync("sh", [
      "-c",
      [
        "docker ps -aq --filter name=bay- | xargs -r docker rm -f",
        "docker ps -aq --filter label=com.docker.compose.project=shop-production | xargs -r docker rm -f",
        "docker network ls -q --filter label=com.docker.compose.project=shop-production | xargs -r docker network rm",
      ].join("; "),
    ]);
    rmSync(work, { recursive: true, force: true });
    if (lore) rmSync(lore.dataDir, { recursive: true, force: true });
  });

  it("installs with install.sh and enrols with a one-time token", async () => {
    const minted = await ok<{ machine: MachineRow; enrolmentToken: string }>(
      call(lore, owner, "createMachine", {
        params: { projectId },
        body: { slug: "e2e-box" },
      }),
    );
    machine = minted.machine;

    const installed = await run("sh", [join(BAY_DIR, "install.sh")], {
      env: {
        ...env,
        BAY_USER: "1",
        BAY_VERSION: FIRST,
        BAY_SKIP_SERVICE: "1",
        LORE_URL: lore.url,
        LORE_TOKEN: minted.enrolmentToken,
      },
    });
    expect(installed.code, installed.out).toBe(0);
    expect(installed.out).toContain("WITHOUT checking its provenance");

    const version = JSON.parse(
      await must(bayCli(["version", "--json"]), "bay version"),
    );
    expect(version.version).toBe(FIRST);

    bayLog = "";
    bay = spawn(shim(), ["start", "--user", "--foreground"], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    bay.stdout?.on("data", (d) => (bayLog += d));
    bay.stderr?.on("data", (d) => (bayLog += d));

    machine = await until(
      "the machine to come online",
      async () => {
        const row = await detail();
        return row.online && row.version === FIRST ? row : undefined;
      },
      60_000,
    ).catch((error) => {
      throw new Error(
        `${(error as Error).message}\nBay:\n${bayLog.slice(-3000)}`,
      );
    });
    expect(machine.enrolled).toBe(true);

    // The token was traded: config.json now holds the machine's bearer.
    const token = (
      await must(bayCli(["get", "lore:token", "--reveal", "--user"]), "bay get")
    ).trim();
    expect(token.startsWith("mch_live_")).toBe(true);
    // A second enrolment with the same one-time token is refused.
    const again = await request(lore, "POST", "/api/machines/enrol", {
      token: minted.enrolmentToken,
      body: { version: FIRST, platform: "linux", arch: "x64" },
    });
    expect(again.status).toBeGreaterThanOrEqual(400);

    // The machine API is listed to a machine only.
    const links = async (bearer?: string) =>
      Object.keys(
        (
          await request<Registry>(lore, "GET", "/api/_links", {
            token: bearer,
          })
        ).data.actions,
      );
    expect(await links(token)).toEqual(
      expect.arrayContaining([
        "machineEnrol",
        "machineResult",
        "machineGitToken",
      ]),
    );
    expect(await links()).not.toContain("machineResult");
  });

  it("keeps apps on that the machine turned on itself through an ingress set from Lore (#Q5130)", async () => {
    // On the machine, as an operator does after install.sh: Lore's copy
    // of the config starts from what the machine reports (#Q5123).
    await must(
      bayCli(["set", "apps:proxy:port", String(proxyPort), "--user"]),
      "bay set apps:proxy:port",
    );
    await must(bayCli(["set", "apps", "true", "--user"]), "bay set apps");
    await until("Lore's copy to hold apps on", async () => {
      const apps = (await detail()).config?.apps as
        | { enabled?: boolean }
        | undefined;
      return apps?.enabled === true ? true : undefined;
    });

    const before = (await detail()).configRevision ?? 0;
    const [httpPort, httpsPort] = [await freePort(), await freePort()];
    await ok(
      call(lore, owner, "setMachineIngress", {
        params: { projectId, machine: machine.slug },
        body: {
          mode: "caddy",
          acmeEmail: "ops@example.app",
          httpPort,
          httpsPort,
        },
      }),
    );
    await until("the ingress push to be acknowledged", async () => {
      const row = await detail();
      if (row.configError) throw new Error(row.configError);
      const revision = row.configRevision ?? 0;
      return revision > before && row.configAckRevision === revision
        ? true
        : undefined;
    });

    expect(
      (await must(bayCli(["get", "apps:enabled", "--user"]), "bay get")).trim(),
    ).toBe("true");
    expect(
      (
        await must(bayCli(["get", "apps:ingress:mode", "--user"]), "bay get")
      ).trim(),
    ).toBe("caddy");
    const { events, config } = await detail();
    expect(events.filter((e) => e.kind === "config.overridden")).toEqual([]);
    expect((config?.apps as { enabled?: boolean } | undefined)?.enabled).toBe(
      true,
    );

    // Back to no ingress: the stack below is reached through Bay's proxy.
    await ok(
      call(lore, owner, "setMachineIngress", {
        params: { projectId, machine: machine.slug },
        body: { mode: "none" },
      }),
    );
    await until("the ingress removal to be acknowledged", async () => {
      const row = await detail();
      return row.configAckRevision === row.configRevision &&
        (row.config?.apps as { ingress?: { mode?: string } } | undefined)
          ?.ingress?.mode !== "caddy"
        ? true
        : undefined;
    });
  });

  it("runs the Compose stack Lore sends it, on apps the machine turned on itself", async () => {
    const stack = await ok<{ id: string }>(
      call(lore, owner, "createStack", {
        params: { projectId },
        body: { name: "shop", machineId: machine.id },
      }),
    );
    const environment = await ok<{ id: string }>(
      call(lore, owner, "createStackEnvironment", {
        params: { projectId, stackId: stack.id },
        body: { env: "production", baseDomain: "shop.e2e.test" },
      }),
    );
    const form = new FormData();
    form.set(
      "file",
      new File(
        [
          [
            "services:",
            "  web:",
            "    image: nginx:1.27-alpine",
            "    x-lore:",
            "      routes: ['@']",
            "      port: 80",
            "",
          ].join("\n"),
        ],
        "compose.yml",
      ),
    );
    await ok(
      call(lore, owner, "uploadStackRevision", {
        params: { projectId, stackId: stack.id },
        form,
      }),
    );
    const params = {
      projectId,
      stackId: stack.id,
      environmentId: environment.id,
    };
    await ok(call(lore, owner, "deployStackEnvironment", { params, body: {} }));
    const status = await until(
      "the stack deploy to finish",
      async () => {
        const { items } = await ok<{ items: Array<{ status: string }> }>(
          call(lore, owner, "listStackDeployments", { params }),
        );
        const last = items[0]?.status;
        return last === "succeeded" || last === "failed" ? last : undefined;
      },
      300_000,
    );
    expect(status, bayLog.slice(-3000)).toBe("succeeded");
    const page = await until("the stack behind the proxy", async () => {
      const res = await viaProxy(proxyPort, "shop.e2e.test", "/");
      return res.status === 200 ? res.body : undefined;
    });
    expect(page).toContain("nginx");
  });

  it("applies Lore's configuration, and reports metrics", async () => {
    const backups = mkdtempSync(join("/dev/shm", "bay-e2e-backups-"));
    const { revision } = await ok<{ revision: number }>(
      call(lore, owner, "configureMachine", {
        params: { projectId, machine: machine.slug },
        body: {
          config: {
            metrics: { enabled: true, interval: "5s" },
            apps: {
              enabled: true,
              proxy: { port: proxyPort },
              backup: { enabled: true, target: "dir", path: backups },
            },
          },
        },
      }),
    );
    await until("the config to be acknowledged", async () => {
      const row = await detail();
      if (row.configError) throw new Error(row.configError);
      return row.configAckRevision === revision ? true : undefined;
    });
    expect(
      (
        await must(bayCli(["get", "apps:backup:path", "--user"]), "bay get")
      ).trim(),
    ).toBe(backups);

    const stats = await until(
      "a metrics reading",
      async () => {
        const read = (await detail()).stats;
        return read.length > 0 ? read : undefined;
      },
      60_000,
    );
    expect(stats.length).toBeGreaterThan(0);
  });

  it("serves an app over HTTP and WebSocket through its proxy, backs up and restores its SQLite", async () => {
    const archive = await packApp(work);
    const deployed = await run(
      "sh",
      [
        "-c",
        `"${shim()}" apps deploy - --user --name demo --env production --domain demo.e2e.test --json < "${archive}"`,
      ],
      { env },
    );
    expect(deployed.code, deployed.out).toBe(0);

    const hit = async (method = "GET") => {
      const res = await viaProxy(proxyPort, "demo.e2e.test", "/hit", method);
      if (res.status !== 200) throw new Error(`${res.status}: ${res.body}`);
      return JSON.parse(res.body) as { hits: number };
    };
    expect((await until("the app behind the proxy", () => hit())).hits).toBe(0);
    await hit("POST");
    await hit("POST");
    expect((await hit()).hits).toBe(2);

    // A WebSocket through the proxy, the Host header picking the app.
    const echoed = await new Promise<string>((done, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/ws`, {
        headers: { host: "demo.e2e.test" },
      });
      ws.on("open", () => ws.send("ping"));
      ws.on("message", (data: Buffer) => {
        done(data.toString("utf8"));
        ws.close();
      });
      ws.on("error", reject);
    });
    expect(echoed).toBe("echo:ping");

    const backup = await run(
      shim(),
      ["apps", "backup", "demo/production", "--user", "--now"],
      { env },
    );
    expect(backup.code, backup.out).toBe(0);
    await hit("POST");
    expect((await hit()).hits).toBe(3);

    const restored = await run(
      shim(),
      ["apps", "restore", "demo/production", "--user", "--reason", "e2e"],
      { env },
    );
    expect(restored.code, restored.out).toBe(0);
    expect(
      (
        await until("the restored app", async () => {
          const read = await hit();
          return read.hits === 2 ? read : undefined;
        })
      ).hits,
    ).toBe(2);
  });

  it("upgrades to the next version when Lore asks", async () => {
    await ok(
      call(lore, owner, "upgradeMachine", {
        params: { projectId, machine: machine.slug },
        body: { version: NEXT },
      }),
    );
    await until(
      "the machine to report the next version",
      async () => {
        const row = await detail();
        return row.online && row.version === NEXT ? true : undefined;
      },
      180_000,
    ).catch((error) => {
      throw new Error(
        `${(error as Error).message}\nBay:\n${bayLog.slice(-3000)}`,
      );
    });
    // The app kept serving through the handoff.
    const res = await viaProxy(proxyPort, "demo.e2e.test", "/hit");
    expect(res.status, res.body).toBe(200);
  });

  it("rolls back an upgrade whose successor never becomes ready", async () => {
    const { commandId } = await ok<{ commandId: string }>(
      call(lore, owner, "upgradeMachine", {
        params: { projectId, machine: machine.slug },
        body: { version: BROKEN },
      }),
    );
    const command = await until(
      "the upgrade command to end",
      async () => {
        const found = (await detail()).commands.find((c) => c.id === commandId);
        return found && ["failed", "succeeded"].includes(found.status)
          ? found
          : undefined;
      },
      300_000,
    );
    const { events } = await detail();
    const why = JSON.stringify({ command, events }, null, 2);
    expect(command.status, why).toBe("failed");
    // Failed for the reason under test: the successor never became ready.
    const failed = events.find(
      (e) => e.kind === "upgrade-failed" && e.data?.to === BROKEN,
    );
    const reason = failed?.data?.reason;
    expect(typeof reason === "string" ? reason : "", why).toContain(
      "was not ready within",
    );
    const row = await detail();
    expect(row.online).toBe(true);
    expect(row.version).toBe(NEXT);
    const version = JSON.parse(
      await must(bayCli(["version", "--json"]), "bay version"),
    );
    expect(version.version).toBe(NEXT);
  });
});
