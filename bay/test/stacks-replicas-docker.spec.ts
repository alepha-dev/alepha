import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { AppCommands } from "../src/apps/AppCommands.ts";
import { AppDeployer } from "../src/apps/AppDeployer.ts";
import { AppProxy } from "../src/apps/AppProxy.ts";
import { Apps } from "../src/apps/Apps.ts";
import { AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { DockerClient } from "../src/apps/DockerClient.ts";
import { ReplicaHealth } from "../src/apps/ReplicaHealth.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { MachineLink } from "../src/link/MachineLink.ts";
import { Stacks } from "../src/stacks/Stacks.ts";
import { reachableDocker } from "./fixtures/docker.ts";
import { serverArtifact } from "./fixtures/tarball.ts";

/**
 * The link, never opened: runs a command handler as Lore's frame would.
 */
class TestLink extends MachineLink {
  public async command(kind: string, payload: Record<string, unknown>) {
    let outcome: Record<string, any> | undefined;
    const handler = this.handlers.get(kind);
    if (!handler) throw new Error(`no handler for ${kind}`);
    await handler(
      { type: "command", id: crypto.randomUUID(), kind, payload } as any,
      {
        ack: () => {},
        api: {
          machineResult: async ({ body }: any) => {
            outcome = JSON.parse(await body.file.text());
          },
        },
      } as any,
    );
    return outcome;
  }
}

/**
 * The shape a scaled app runs in: a stack with Postgres and Redis, and a Bun
 * app service at `x-lore.replicas: 3`, on a Bay with no Lore link. Real
 * containers through this machine's Docker and Compose; skipped without them.
 */
const socket = await reachableDocker();
const hasCompose = (() => {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

setDefaultTimeout(300_000);

describe.skipIf(!(socket && hasCompose))(
  "a 3-replica Bun app in a stack with Postgres and Redis",
  () => {
    let dir: string;
    let root: string;
    let config: ConfigStore;
    let stacks: Stacks;
    let deployer: AppDeployer;
    let supervisor: AppSupervisor;
    let replicaHealth: ReplicaHealth;
    let store: AppStore;
    let link: TestLink;
    let apps: Apps;
    let proxy: AppProxy;
    const env = `x${process.pid}`;
    const key = `rep.web/${env}`;
    const domain = `rep-${env}.example.app`;
    let n = 0;

    /*
      Waits until the stack's Postgres and Redis answer on their service
      names, then serves `<word> <index>/<count>`; `/crash` exits, which
      Docker restarts, unlike a container stopped by hand.
    */
    const script = (word: string) =>
      [
        `const net = require("node:net");`,
        `const reach = (u) => new Promise((ok, ko) => { const s = net.connect(Number(u.port), u.hostname, () => { s.end(); ok(); }); s.on("error", ko); });`,
        `const up = async () => { for (;;) { try { await reach(new URL(process.env.DATABASE_URL)); await reach(new URL(process.env.REDIS_URL)); return; } catch { await new Promise((r) => setTimeout(r, 200)); } } };`,
        `up().then(() => require("node:http").createServer((q, r) => { if (q.url === "/crash") process.exit(1); r.end("${word} " + process.env.BAY_REPLICA_INDEX + "/" + process.env.BAY_REPLICAS); }).listen(Number(process.env.SERVER_PORT), process.env.SERVER_HOST));`,
      ].join("\n");

    const deploy = (word: string) => {
      const artifact = join(dir, `a${n++}.tar.zst`);
      writeFileSync(
        artifact,
        serverArtifact({
          project: "acme",
          runtime: "bun",
          runtimeVersion: "1",
          script: script(word),
        }),
      );
      return deployer.run({ root, artifact, name: "rep.web", env });
    };

    const bundle = (replicas = 3) => {
      const src = join(dir, "bundle");
      mkdirSync(src, { recursive: true });
      writeFileSync(
        join(src, "compose.yaml"),
        [
          "services:",
          "  db:",
          "    image: postgres:17-alpine",
          "    environment:",
          "      POSTGRES_PASSWORD: ${PGPASS}",
          "    volumes: ['pg:/var/lib/postgresql/data']",
          "    healthcheck:",
          "      test: pg_isready -U postgres",
          "      interval: 1s",
          "      retries: 60",
          "  redis:",
          "    image: redis:7-alpine",
          "    healthcheck:",
          "      test: redis-cli ping",
          "      interval: 1s",
          "      retries: 60",
          "  web:",
          `    x-lore: { app: acme, routes: ['@'], replicas: ${replicas} }`,
          "volumes:",
          "  pg: {}",
        ].join("\n"),
      );
      const archive = join(dir, "bundle.tar.gz");
      execFileSync("tar", ["-czf", archive, "-C", src, "."]);
      return archive;
    };

    const get = async (path = "/") => {
      const response = await fetch(`http://127.0.0.1:${proxy.port}${path}`, {
        headers: { host: domain },
        signal: AbortSignal.timeout(10_000),
      });
      const text = await response.text();
      if (response.status !== 200)
        throw new Error(`proxy answered ${response.status}: ${text}`);
      return text;
    };

    /** GET load from 4 workers while `during` runs; every failure is kept. */
    const underLoad = async (during: () => Promise<void>) => {
      let stop = false;
      // A step that hangs never reaches the finally below: the loop also ends when the test times out.
      const until = Date.now() + 300_000;
      const failures: string[] = [];
      const answers: string[] = [];
      const worker = async () => {
        while (!stop && Date.now() < until) {
          try {
            answers.push(await get("/load"));
          } catch (error) {
            failures.push((error as Error).message);
          }
        }
      };
      const workers = [worker(), worker(), worker(), worker()];
      try {
        await Bun.sleep(200);
        await during();
        await Bun.sleep(300);
      } finally {
        // A failed step must not leave the workers running past the test.
        stop = true;
        await Promise.all(workers);
      }
      return { failures, answers };
    };

    beforeAll(async () => {
      dir = mkdtempSync(
        join(
          process.platform === "darwin" ? process.env.HOME! : tmpdir(),
          ".bay-stack-replicas-",
        ),
      );
      root = join(dir, "data");
      const alepha = Alepha.create().with({
        provide: MachineLink,
        use: TestLink,
      });
      link = alepha.inject(TestLink);
      await alepha.inject(StateStore).load(join(dir, "state.json"));
      config = alepha.inject(ConfigStore);
      config.platform = "linux";
      // No `lore` section: a Bay nobody linked to Lore.
      writeFileSync(
        join(dir, "config.json"),
        JSON.stringify({ apps: { enabled: true } }),
      );
      await config.load(join(dir, "config.json"));
      supervisor = alepha.inject(AppSupervisor);
      replicaHealth = alepha.inject(ReplicaHealth);
      supervisor.use(root, new DockerClient(socket));
      supervisor.readyTimeoutMillis = 60_000;
      deployer = alepha.inject(AppDeployer);
      store = alepha.inject(AppStore);
      apps = alepha.inject(Apps);
      alepha.inject(AppCommands);
      stacks = alepha.inject(Stacks);
      stacks.use(root);
      proxy = alepha.inject(AppProxy);
      await alepha.start();
      proxy.start(root, "127.0.0.1", 0);
      stacks.setVars("rep", env, {
        PGPASS: "secret-pass",
        DATABASE_URL: "postgres://postgres:secret-pass@db:5432/postgres",
        REDIS_URL: "redis://redis:6379",
      });
      await stacks.setRoutes("rep", env, [], domain);
    });

    afterAll(async () => {
      const app = store?.get(key);
      if (app) await supervisor.remove(app).catch(() => {});
      await stacks?.destroy("rep", env, true).catch(() => {});
      stacks?.tcp.stop();
      await proxy?.stop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it("runs the app service at the file's 3 replicas on the stack's Postgres and Redis, with no Lore link", async () => {
      expect(config.current.lore?.url).toBeUndefined();
      await stacks.deploy({ stack: "rep", env, bundle: bundle() });
      expect(store.get(key)!.stackReplicas).toBe(3);
      const { app } = await deploy("one");
      expect(app.replicaCount).toBe(3);
      // Bay manages no database here: the stack brings Postgres.
      expect(supervisor.managesDatabase(app)).toBe(false);
      await supervisor.prepareRuntime(app);
      await supervisor.start(app);
      expect(store.get(key)!.replicas!.map((r) => r.index)).toEqual([1, 2, 3]);
      const seen = new Set<string>();
      for (let i = 0; i < 30; i++) seen.add(await get());
      expect([...seen].sort()).toEqual(["one 1/3", "one 2/3", "one 3/3"]);
      // The services Compose runs keep reporting their own container.
      const status = await apps.status();
      const of = (name: string) => status.find((a) => a.name === name);
      expect(of("rep.db")?.state).toBe("running");
      expect(of("rep.db")?.replicaCount).toBeUndefined();
      expect(of("rep.web")).toMatchObject({
        state: "running",
        replicaCount: 3,
        stackReplicas: 3,
      });
      // What Lore's inventory reads: each replica, serving or not.
      const web = (await stacks.status())
        .find((e) => e.key === `rep/${env}`)!
        .services.find((m) => m.service === "web")!;
      expect(web.replicaCount).toBe(3);
      expect(web.replicas).toEqual([
        { index: 1, healthy: true, restarts: 0 },
        { index: 2, healthy: true, restarts: 0 },
        { index: 3, healthy: true, restarts: 0 },
      ]);
      // The figures Lore's Stacks page shows, for both kinds of service.
      const services = (await stacks.status()).find(
        (e) => e.key === `rep/${env}`,
      )!.services;
      for (const name of ["web", "db"]) {
        const service = services.find((m) => m.service === name)!;
        expect(Date.parse(service.startedAt!)).toBeLessThanOrEqual(Date.now());
        expect(service.restarts).toBe(0);
        expect(service.memoryBytes).toBeGreaterThan(1_000_000);
      }
    });

    it("loses no request when a replica dies under load, and takes it back once it answers", async () => {
      const two = store.get(key)!.replicas!.find((r) => r.index === 2)!;
      const { failures, answers } = await underLoad(async () => {
        await fetch(`http://127.0.0.1:${two.port}/crash`).catch(() => {});
        await Bun.sleep(1500);
      });
      expect(failures).toEqual([]);
      expect(answers.length).toBeGreaterThan(20);
      const deadline = Date.now() + 30_000;
      let back = false;
      while (!back && Date.now() < deadline) {
        const seen = new Set<string>();
        for (let i = 0; i < 15; i++) seen.add(await get());
        back = seen.has("one 2/3");
        if (!back) await Bun.sleep(500);
      }
      expect(back).toBe(true);
      expect(replicaHealth.isEjected(two.port)).toBe(false);
    });

    it("redeploys every replica under load, dropping no request", async () => {
      const before = structuredClone(store.get(key)!);
      const { app } = await deploy("two");
      const { failures } = await underLoad(() => supervisor.replace(app));
      expect(failures).toEqual([]);
      const now = store.get(key)!;
      expect(now.slot).not.toBe(before.slot);
      expect(now.replicas!.map((r) => r.index)).toEqual([1, 2, 3]);
      const seen = new Set<string>();
      for (let i = 0; i < 30; i++) seen.add(await get());
      expect([...seen].sort()).toEqual(["two 1/3", "two 2/3", "two 3/3"]);
    });

    it("scales the app service from Lore's scale command, and refuses a service Compose runs", async () => {
      const down = await link.command("scale", {
        app: "rep.web",
        environment: env,
        replicas: 2,
      });
      expect(down).toMatchObject({
        status: "done",
        scale: { from: 3, to: 2 },
      });
      expect(store.get(key)!.replicas!.map((r) => r.index)).toEqual([1, 2]);
      const up = await link.command("scale", {
        app: "rep.web",
        environment: env,
        replicas: 3,
      });
      expect(up).toMatchObject({ status: "done", scale: { from: 2, to: 3 } });
      expect(store.get(key)!.replicas!.map((r) => r.index)).toEqual([1, 2, 3]);

      const db = await link.command("scale", {
        app: "rep.db",
        environment: env,
        replicas: 2,
      });
      expect(db?.status).toBe("failed");
      expect(db?.reason).toContain("a service Compose runs");
    });

    it("keeps the count it serves at when a stack deploy's bigger pool is refused", async () => {
      const memory = supervisor.availableMemory;
      supervisor.availableMemory = () => 1024 ** 2;
      try {
        const refused = await stacks
          .deploy({ stack: "rep", env, bundle: bundle(8) })
          .then(
            () => "",
            (error: Error) => error.message,
          );
        expect(refused).toContain("starting 8 replica(s)");
      } finally {
        supervisor.availableMemory = memory;
      }
      const app = store.get(key)!;
      expect(app.replicaCount).toBe(3);
      expect(app.replicas!.map((r) => r.index)).toEqual([1, 2, 3]);
      expect(await get()).toMatch(/ \d\/3$/);
    });
  },
);
