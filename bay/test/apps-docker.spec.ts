import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  realpathSync as realpath,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MACHINE_WS_PATH } from "@lore/core/machine";
import { Alepha } from "alepha";
import { AlephaServerLinksClient } from "alepha/server/links";

import { AppDeployer } from "../src/apps/AppDeployer.ts";
import { AppProxy } from "../src/apps/AppProxy.ts";
import { Apps } from "../src/apps/Apps.ts";
import { AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { DockerClient } from "../src/apps/DockerClient.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { AlephaBay } from "../src/index.ts";
import { reachableDocker } from "./fixtures/docker.ts";
import { serverArtifact } from "./fixtures/tarball.ts";

/**
 * Real containers, through the Docker socket this machine has; skipped
 * where there is none (a CI job inside a container).
 */
const socket = await reachableDocker();
const hasDocker = Boolean(socket);

setDefaultTimeout(240_000);

describe.skipIf(!hasDocker)("apps on Docker", () => {
  // Under the home folder: Docker Desktop shares it, not every temp folder.
  let dir: string;
  let root: string;
  let supervisor: AppSupervisor;
  let deployer: AppDeployer;
  let store: AppStore;
  let n = 0;
  const env = `t${process.pid}`;
  const key = `acme/${env}`;

  const deploy = async (script?: string) => {
    const artifact = join(dir, `a${n++}.tar.zst`);
    writeFileSync(artifact, serverArtifact({ script }));
    return deployer.run({
      root,
      artifact,
      env,
      domains: [`acme-${env}.example.app`],
    });
  };
  // Through Bay's proxy, as a visitor would: it routes by Host and holds across a switch.
  let proxy: AppProxy;
  const get = async () => {
    const response = await fetch(`http://127.0.0.1:${proxy.port}/`, {
      headers: { host: `acme-${env}.example.app` },
      signal: AbortSignal.timeout(5000),
    });
    if (response.status >= 500)
      throw new Error(`proxy answered ${response.status}`);
    return response.text();
  };
  const script = (word: string, extra = "") =>
    `const s = require("node:http").createServer((q, r) => r.end("${word}")).listen(Number(process.env.SERVER_PORT), process.env.SERVER_HOST); ${extra}`;

  beforeAll(async () => {
    dir = mkdtempSync(
      join(
        process.platform === "darwin" ? process.env.HOME! : tmpdir(),
        ".bay-apps-docker-",
      ),
    );
    root = join(dir, "data");
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    supervisor = alepha.inject(AppSupervisor);
    deployer = alepha.inject(AppDeployer);
    store = alepha.inject(AppStore);
    supervisor.use(root, new DockerClient(socket));
    proxy = alepha.inject(AppProxy);
    proxy.start(root, "127.0.0.1", 0);
    supervisor.readyTimeoutMillis = 30_000;
  });

  afterAll(async () => {
    await proxy?.stop();
    const app = store?.get(key);
    if (app) await supervisor.remove(app).catch(() => {});
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("starts a release hardened, on loopback, as an unprivileged user", async () => {
    const first = await deploy(script("one"));
    await supervisor.prepareRuntime(first.app);
    await supervisor.start(first.app);
    expect(await get()).toBe("one");
    expect(store.get(key)!.replicas!.map((r) => r.container)).toEqual([
      `bay-acme-${env}-blue-1`,
    ]);
    const inspect = await supervisor.docker.inspect(`bay-acme-${env}-blue-1`);
    expect(inspect?.Config.Env).toContain("BAY_REPLICA_INDEX=1");
    expect(inspect?.HostConfig).toMatchObject({
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      Init: true,
    });
    expect(inspect?.Config.User).not.toMatch(/^0:/);
    expect(
      inspect?.HostConfig.PortBindings[`${first.app.port}/tcp`][0].HostIp,
    ).toBe("127.0.0.1");
  });

  it("replaces it blue/green with no failed request", async () => {
    const second = await deploy(script("two"));
    let stop = false;
    // A step that hangs never reaches the finally below: the loop also ends when the test times out.
    const until = Date.now() + 240_000;
    const failures: string[] = [];
    const seen = new Set<string>();
    const probe = (async () => {
      while (!stop && Date.now() < until) {
        try {
          seen.add(await get());
        } catch (error) {
          failures.push((error as Error).message);
        }
        await Bun.sleep(20);
      }
    })();
    try {
      await supervisor.replace(second.app);
      await Bun.sleep(300);
    } finally {
      // A failed replace must not leave the probe running past the test.
      stop = true;
      await probe;
    }
    expect(failures).toEqual([]);
    expect(seen.has("two")).toBe(true);
    expect(await get()).toBe("two");
    // The other slot serves; the first one is gone.
    expect(store.get(key)!.slot).toBe("green");
    expect(
      await supervisor.docker.inspect(`bay-acme-${env}-blue-1`),
    ).toBeUndefined();
  });

  it("discards a candidate that never becomes ready, the live one serving on", async () => {
    supervisor.readyTimeoutMillis = 3000;
    const broken = await deploy("setInterval(() => {}, 1000);");
    const error = await supervisor.replace(broken.app).then(
      () => "",
      (e: Error) => e.message,
    );
    supervisor.readyTimeoutMillis = 30_000;
    expect(error).toContain("never became ready");
    expect(await get()).toBe("two");
    expect(
      await supervisor.docker.inspect(`bay-acme-${env}-blue-1`),
    ).toBeUndefined();
    // Put the store back on the release that serves, as Apps does.
    await supervisor.rollbackTo(store.get(key)!, broken.previous!);
    expect(await get()).toBe("two");
  });

  it("rolls back a release that dies within its window", async () => {
    const good = store.get(key)!.release;
    const dying = await deploy(
      script(
        "three",
        "setTimeout(() => s.close(), 1500); setInterval(() => {}, 1000);",
      ),
    );
    await supervisor.replace(dying.app);
    supervisor.rollbackWindowMillis = 20_000;
    supervisor.rollbackIntervalMillis = 1000;
    const verdict = await supervisor.watchAndRollback(store.get(key)!, good);
    expect(verdict).toBe("rolled-back");
    expect(store.get(key)!.release).toBe(good);
    expect(await get()).toBe("two");
  });

  it("runs an image app as its image defines it, by digest only", async () => {
    const key2 = `web/${env}`;
    const image =
      "nginx:1.28-alpine@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236";
    expect(
      await deployer
        .runImage({
          root,
          name: "web",
          env,
          image: "nginx:1.28-alpine",
          containerPort: 80,
          domains: ["w.example.app"],
        })
        .then(
          () => "",
          (e: Error) => e.message,
        ),
    ).toContain("has no digest");
    const { app } = await deployer.runImage({
      root,
      name: "web",
      env,
      image,
      containerPort: 80,
      domains: [`web-${env}.example.app`],
    });
    try {
      await supervisor.prepareRuntime(app);
      await supervisor.start(app);
      const page = await (
        await fetch(
          `http://127.0.0.1:${AppStore.upstreamPort(store.get(key2)!)}/`,
        )
      ).text();
      expect(page).toContain("nginx");
      expect(store.get(key2)?.healthCheck).toBe("http");
      const inspect = await supervisor.docker.inspect(
        store.get(key2)!.replicas![0]!.container,
      );
      expect(inspect?.HostConfig.Mounts ?? []).toEqual([]);
      expect(inspect?.HostConfig.Memory).toBe(512 * 1024 * 1024);
    } finally {
      await supervisor.remove(store.get(key2)!);
    }
  });

  it("stops durably and starts again", async () => {
    await supervisor.stop(store.get(key)!);
    expect(store.get(key)!.stopped).toBe(true);
    expect(
      await supervisor.docker.state(store.get(key)!.replicas![0]!.container),
    ).toBe("exited");
    await supervisor.start(store.get(key)!);
    expect(await get()).toBe("two");
  });
});

describe.skipIf(!hasDocker)("replicas on Docker", () => {
  let dir: string;
  let root: string;
  let supervisor: AppSupervisor;
  let deployer: AppDeployer;
  let store: AppStore;
  let apps: Apps;
  let proxy: AppProxy;
  const env = `r${process.pid}`;
  const key = `pool/${env}`;
  // Each replica answers its own index, so a test sees which one served.
  const script = `require("node:http").createServer((q, r) => { if (q.url === "/crash") process.exit(1); console.log("hit " + q.url); r.end(process.env.BAY_REPLICA_INDEX + "/" + process.env.BAY_REPLICAS); }).listen(Number(process.env.SERVER_PORT), process.env.SERVER_HOST);`;
  const ask = async (port: number) =>
    (
      await fetch(`http://127.0.0.1:${port}/x`, {
        signal: AbortSignal.timeout(5000),
      })
    ).text();

  beforeAll(async () => {
    dir = mkdtempSync(
      join(
        process.platform === "darwin" ? process.env.HOME! : tmpdir(),
        ".bay-replicas-docker-",
      ),
    );
    root = join(dir, "data");
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    supervisor = alepha.inject(AppSupervisor);
    deployer = alepha.inject(AppDeployer);
    store = alepha.inject(AppStore);
    apps = alepha.inject(Apps);
    supervisor.use(root, new DockerClient(socket));
    supervisor.readyTimeoutMillis = 30_000;
    proxy = alepha.inject(AppProxy);
    proxy.start(root, "127.0.0.1", 0);
  });

  afterAll(async () => {
    await proxy?.stop();
    const app = store?.get(key);
    if (app) await supervisor.remove(app).catch(() => {});
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("starts N replicas, each on its own port with its own index", async () => {
    const artifact = join(dir, "a.tar.zst");
    writeFileSync(artifact, serverArtifact({ project: "pool", script }));
    const { app } = await deployer.run({
      root,
      artifact,
      env,
      domains: [`pool-${env}.example.app`],
      replicas: 3,
    });
    expect(app.replicaCount).toBe(3);
    await supervisor.prepareRuntime(app);
    await supervisor.start(app);
    const replicas = store.get(key)!.replicas!;
    expect(replicas.map((r) => r.container)).toEqual([
      `bay-pool-${env}-blue-1`,
      `bay-pool-${env}-blue-2`,
      `bay-pool-${env}-blue-3`,
    ]);
    expect(new Set(replicas.map((r) => r.port)).size).toBe(3);
    expect(await Promise.all(replicas.map((r) => ask(r.port)))).toEqual([
      "1/3",
      "2/3",
      "3/3",
    ]);
  });

  it("restarts a replica that dies alone, its siblings serving on", async () => {
    const [one, two, three] = store.get(key)!.replicas!;
    // A crash, not a kill: Docker never restarts a container stopped by hand.
    await fetch(`http://127.0.0.1:${two!.port}/crash`).catch(() => {});
    expect(await ask(one!.port)).toBe("1/3");
    expect(await ask(three!.port)).toBe("3/3");
    const deadline = Date.now() + 20_000;
    let back = "";
    while (!back && Date.now() < deadline) {
      back = await ask(two!.port).catch(() => "");
      if (!back) await Bun.sleep(250);
    }
    expect(back).toBe("2/3");
    expect(await supervisor.docker.restartCount(two!.container)).toBe(1);
  });

  it("multiplexes the replicas' logs, [#idx] first, or one replica's", async () => {
    const lines = await apps.logs(key, 50);
    const text = lines.map((l) => l.text);
    for (const i of [1, 2, 3]) expect(text).toContain(`[#${i}] hit /x`);
    const one = await apps.logs(key, 50, 3);
    expect(one.length).toBeGreaterThan(0);
    expect(one.every((l) => l.text.startsWith("[#3] hit /"))).toBe(true);
    expect(
      await apps.logs(key, 50, 9).then(
        () => "",
        (e: Error) => e.message,
      ),
    ).toContain("no replica #9");
  });

  it("scales down by draining the highest indexes, then up behind a health check", async () => {
    const before = store.get(key)!.replicas!;
    expect(await apps.scale(key, 1)).toMatchObject({
      from: 3,
      to: 1,
      applied: true,
    });
    expect(store.get(key)!.replicas!.map((r) => r.index)).toEqual([1]);
    expect(
      await supervisor.docker.inspect(before[2]!.container),
    ).toBeUndefined();
    expect(await apps.scale(key, 2)).toMatchObject({ from: 1, to: 2 });
    const after = store.get(key)!.replicas!;
    expect(after.map((r) => r.index)).toEqual([1, 2]);
    expect(await ask(after[1]!.port)).toBe("2/2");
    expect(store.get(key)!.replicaCount).toBe(2);
  });

  it("replaces every replica at once on a redeploy, at the count it kept, dropping no request", async () => {
    const app = structuredClone(store.get(key)!);
    let stop = false;
    // A step that hangs never reaches the finally below: the loop also ends when the test times out.
    const until = Date.now() + 240_000;
    const failures: string[] = [];
    let served = 0;
    const worker = async () => {
      while (!stop && Date.now() < until) {
        try {
          const response = await fetch(`http://127.0.0.1:${proxy.port}/load`, {
            headers: { host: `pool-${env}.example.app` },
            signal: AbortSignal.timeout(10_000),
          });
          await response.text();
          if (response.status !== 200) failures.push(String(response.status));
          else served++;
        } catch (error) {
          failures.push((error as Error).message);
        }
      }
    };
    const workers = [worker(), worker(), worker()];
    try {
      await Bun.sleep(200);
      await supervisor.replace(store.get(key)!);
      await Bun.sleep(300);
    } finally {
      // A failed replace must not leave the workers running past the test.
      stop = true;
      await Promise.all(workers);
    }
    expect(failures).toEqual([]);
    expect(served).toBeGreaterThan(20);
    const now = store.get(key)!;
    expect(now.slot).toBe("green");
    expect(now.replicas!.map((r) => r.container)).toEqual([
      `bay-pool-${env}-green-1`,
      `bay-pool-${env}-green-2`,
    ]);
    for (const r of app.replicas!)
      expect(await supervisor.docker.inspect(r.container)).toBeUndefined();
  });
});

describe.skipIf(!hasDocker)("a pool's whole-release rollback", () => {
  let dir: string;
  let root: string;
  let supervisor: AppSupervisor;
  let deployer: AppDeployer;
  let store: AppStore;
  const env = `w${process.pid}`;
  const key = `roll/${env}`;
  const deploy = (script: string, n: number) => {
    const artifact = join(dir, `a${n}.tar.zst`);
    writeFileSync(artifact, serverArtifact({ project: "roll", script }));
    return deployer.run({
      root,
      artifact,
      env,
      domains: [`roll-${env}.example.app`],
      replicas: 2,
    });
  };

  beforeAll(async () => {
    dir = mkdtempSync(
      join(
        process.platform === "darwin" ? process.env.HOME! : tmpdir(),
        ".bay-roll-docker-",
      ),
    );
    root = join(dir, "data");
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    supervisor = alepha.inject(AppSupervisor);
    deployer = alepha.inject(AppDeployer);
    store = alepha.inject(AppStore);
    supervisor.use(root, new DockerClient(socket));
    supervisor.readyTimeoutMillis = 30_000;
  });

  afterAll(async () => {
    const app = store?.get(key);
    if (app) await supervisor.remove(app).catch(() => {});
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("puts every replica back on the previous release when one crash-loops", async () => {
    const good = await deploy(
      `require("node:http").createServer((q, r) => r.end("good")).listen(Number(process.env.SERVER_PORT), process.env.SERVER_HOST);`,
      1,
    );
    await supervisor.prepareRuntime(good.app);
    await supervisor.start(good.app);
    // Replica 2 of the new release dies after it passed its first check.
    const bad = await deploy(
      `const s = require("node:http").createServer((q, r) => r.end("bad")).listen(Number(process.env.SERVER_PORT), process.env.SERVER_HOST); if (process.env.BAY_REPLICA_INDEX === "2") setTimeout(() => process.exit(1), 1500);`,
      2,
    );
    await supervisor.replace(store.get(key)!);
    supervisor.rollbackWindowMillis = 20_000;
    supervisor.rollbackIntervalMillis = 700;
    const verdict = await supervisor.watchAndRollback(
      store.get(key)!,
      good.release,
    );
    expect(verdict).toBe("rolled-back");
    const now = store.get(key)!;
    expect(now.release).toBe(good.release);
    expect(now.replicas).toHaveLength(2);
    for (const r of now.replicas!)
      expect(await (await fetch(`http://127.0.0.1:${r.port}/`)).text()).toBe(
        "good",
      );
    expect(bad.release).not.toBe(good.release);
  });
});

describe.skipIf(!hasDocker)("app commands over the machine link", () => {
  it("deploys from Lore's artifact, escrows the minted key, and reports the outcome", async () => {
    const dir = realpath(
      mkdtempSync(
        join(
          process.platform === "darwin" ? process.env.HOME! : tmpdir(),
          ".bay-apps-link-",
        ),
      ),
    );
    const artifact = serverArtifact({ database: true });
    const sha256 = createHash("sha256").update(artifact).digest("hex");
    const DEPLOY = "0193a9c2-6c55-7000-8000-0000000000e1";
    const BAD = "0193a9c2-6c55-7000-8000-0000000000e2";
    const LOGS = "0193a9c2-6c55-7000-8000-0000000000e3";
    const REMOVE = "0193a9c2-6c55-7000-8000-0000000000e4";
    const env = `l${process.pid}`;
    const received: Array<Record<string, any>> = [];
    const results: Record<string, any> = {};
    const escrowed: string[] = [];
    let socket: { send: (text: string) => void } | undefined;
    const lore = Bun.serve({
      port: 0,
      async fetch(request, server) {
        const { pathname } = new URL(request.url);
        if (pathname === MACHINE_WS_PATH)
          return server.upgrade(request)
            ? undefined
            : new Response("no", { status: 400 });
        if (pathname === "/api/_links") {
          return Response.json({
            prefix: "/api",
            actions: {
              machineArtifact: { path: "/machines/commands/:id/artifact" },
              machineSecrets: { path: "/machines/commands/:id/secrets" },
              machineAppSecret: { path: "/machines/commands/:id/app-secret" },
              machinePushAppSecret: {
                path: "/machines/commands/:id/app-secret",
                method: "PUT",
              },
              machineResult: {
                path: "/machines/commands/:id/result",
                method: "POST",
                contentType: "multipart/form-data",
              },
            },
          });
        }
        const [, id, what] =
          /\/machines\/commands\/([^/]+)\/(.+)$/.exec(pathname) ?? [];
        if (what === "artifact") {
          // The second deploy's bytes do not match the digest it names.
          const body =
            id === BAD
              ? Buffer.concat([artifact, Buffer.from("tampered")])
              : artifact;
          return new Response(new Uint8Array(body), {
            headers: {
              "content-type": "application/octet-stream",
              "x-artifact-sha256": sha256,
            },
          });
        }
        if (what === "secrets")
          return Response.json({
            API_KEY: "k1",
            APP_SECRET: "never-from-here",
          });
        if (what === "app-secret" && request.method === "GET")
          return Response.json({});
        if (what === "app-secret" && request.method === "PUT") {
          escrowed.push(((await request.json()) as { value: string }).value);
          return Response.json({ stored: true, replaced: false });
        }
        if (what === "result") {
          const form = await request.formData();
          results[id!] = JSON.parse(await (form.get("file") as File).text());
          return Response.json({ stored: true });
        }
        return new Response(`unknown ${pathname}`, { status: 404 });
      },
      websocket: {
        open(ws) {
          socket = ws;
        },
        message(ws, raw) {
          const frame = JSON.parse(String(raw));
          received.push(frame);
          if (frame.type === "hello")
            ws.send(
              JSON.stringify({
                type: "welcome",
                machineId: "0193a9c2-6c55-7000-8000-000000000001",
              }),
            );
        },
      },
    });
    const paths: BayPathSet = {
      mode: "user",
      config: join(dir, "config.json"),
      state: join(dir, "state.json"),
      socket: join(dir, "control.sock"),
      pidFile: join(dir, "bay.pid"),
      dataDir: join(dir, "data"),
    };
    writeFileSync(
      paths.config,
      JSON.stringify({
        lore: { url: `http://localhost:${lore.port}`, token: "mch_live_box" },
        metrics: { enabled: false },
        apps: { enabled: true },
      }),
    );
    const alepha = Alepha.create()
      .with(AlephaServerLinksClient)
      .with(AlephaBay);
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(paths.config);
    await alepha.inject(StateStore).load(paths.state);
    alepha.inject(AppSupervisor).readyTimeoutMillis = 30_000;
    const daemon = alepha.inject(BayDaemon);
    const running = daemon.run(paths);
    const done = (id: string) =>
      received.find(
        (f) => f.type === "ack" && f.id === id && f.status !== "running",
      );
    const until = async (what: () => unknown, ms = 180_000) => {
      const deadline = Date.now() + ms;
      while (!what()) {
        if (Date.now() > deadline) throw new Error("timed out");
        await Bun.sleep(50);
      }
    };
    const send = (id: string, kind: string, payload: Record<string, unknown>) =>
      socket!.send(JSON.stringify({ type: "command", id, kind, payload }));
    const app = { app: "web", project: "acme", environment: env };
    try {
      await until(() => socket && received.some((f) => f.type === "hello"));
      send(DEPLOY, "deploy", {
        ...app,
        artifact: { id: "a1", sha256 },
        domains: [`web-${env}.example.app`],
      });
      await until(() => done(DEPLOY));
      expect(done(DEPLOY)).toMatchObject({ status: "done" });
      expect(results[DEPLOY]).toMatchObject({
        status: "done",
        running: true,
        appSecretSource: "minted",
        url: `https://web-${env}.example.app/`,
      });
      const store = alepha.inject(AppStore);
      const record = store.get(`acme-web/${env}`)!;
      expect(
        await (
          await fetch(`http://127.0.0.1:${AppStore.upstreamPort(record)}/`)
        ).text(),
      ).toBe(`ok acme-web-${env}`);
      // The key the app runs on went to Lore; Lore's set never supplied one.
      expect(escrowed).toHaveLength(1);
      expect(escrowed[0]).toMatch(/^[0-9a-f]{64}$/);
      expect(results[DEPLOY].release).toBe(record.release);

      send(BAD, "deploy", {
        ...app,
        artifact: { id: "a2", sha256: "f".repeat(64) },
      });
      await until(() => done(BAD));
      expect(done(BAD)).toMatchObject({ status: "failed" });
      expect(results[BAD].reason).toContain("not the ffff");

      send(LOGS, "logs", { ...app, lines: 50 });
      await until(() => done(LOGS));
      expect(results[LOGS]).toMatchObject({ status: "done" });

      send(REMOVE, "remove", app);
      await until(() => done(REMOVE));
      expect(store.get(`acme-web/${env}`)).toBeUndefined();
    } finally {
      const left = alepha.inject(AppStore).get(`acme-web/${env}`);
      if (left)
        await alepha
          .inject(AppSupervisor)
          .remove(left)
          .catch(() => {});
      await daemon.stop();
      await running;
      await lore.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
