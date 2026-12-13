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
  existsSync,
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
import { AppStore, upstreamPort } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { DockerClient, dockerSocket } from "../src/apps/DockerClient.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import type { BayPathSet } from "../src/core/BayPaths.ts";
import { BayDaemon } from "../src/daemon/BayDaemon.ts";
import { AlephaBay } from "../src/index.ts";
import { serverArtifact } from "./fixtures/tarball.ts";

/**
 * Real containers, through the Docker socket this machine has; skipped
 * where there is none (a CI job inside a container).
 */
const socket = (() => {
  try {
    return dockerSocket();
  } catch {
    return undefined;
  }
})();
const hasDocker = Boolean(socket && existsSync(socket));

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
    const inspect = await supervisor.docker.inspect(`bay-acme-${env}`);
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
    const failures: string[] = [];
    const seen = new Set<string>();
    const probe = (async () => {
      while (!stop) {
        try {
          seen.add(await get());
        } catch (error) {
          failures.push((error as Error).message);
        }
        await Bun.sleep(20);
      }
    })();
    await supervisor.replace(second.app);
    await Bun.sleep(300);
    stop = true;
    await probe;
    expect(failures).toEqual([]);
    expect(seen.has("two")).toBe(true);
    expect(await get()).toBe("two");
    expect(
      await supervisor.docker.inspect(`bay-acme-${env}-next`),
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
      await supervisor.docker.inspect(`bay-acme-${env}-next`),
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
        await fetch(`http://127.0.0.1:${upstreamPort(store.get(key2)!)}/`)
      ).text();
      expect(page).toContain("nginx");
      expect(store.get(key2)?.healthCheck).toBe("http");
      const inspect = await supervisor.docker.inspect(`bay-web-${env}`);
      expect(inspect?.HostConfig.Mounts ?? []).toEqual([]);
      expect(inspect?.HostConfig.Memory).toBe(512 * 1024 * 1024);
    } finally {
      await supervisor.remove(store.get(key2)!);
    }
  });

  it("stops durably and starts again", async () => {
    await supervisor.stop(store.get(key)!);
    expect(store.get(key)!.stopped).toBe(true);
    expect(await supervisor.docker.state(`bay-acme-${env}`)).toBe("exited");
    await supervisor.start(store.get(key)!);
    expect(await get()).toBe("two");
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
        await (await fetch(`http://127.0.0.1:${upstreamPort(record)}/`)).text(),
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
