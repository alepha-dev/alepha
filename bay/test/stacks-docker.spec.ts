import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { AppProxy } from "../src/apps/AppProxy.ts";
import { AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { DockerClient, dockerSocket } from "../src/apps/DockerClient.ts";
import { Backups } from "../src/backups/Backups.ts";
import { DirTarget } from "../src/backups/BackupTarget.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { StackBackups } from "../src/stacks/StackBackups.ts";
import { Stacks } from "../src/stacks/Stacks.ts";

/**
 * A stack on real containers, through the Docker this machine has: skipped
 * where there is none, or no Compose.
 */
const socket = (() => {
  try {
    return dockerSocket();
  } catch {
    return undefined;
  }
})();
const hasCompose = (() => {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

setDefaultTimeout(300_000);

const freePort = async () => {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return port;
};

describe.skipIf(!(socket && existsSync(socket) && hasCompose))(
  "stacks on Docker",
  () => {
    // Under the home folder: Docker Desktop shares it, not every temp folder.
    let dir: string;
    let stacks: Stacks;
    let dumps: StackBackups;
    let proxy: AppProxy;
    let tcpPort: number;
    const env = `t${process.pid}`;
    const domain = `stk-${env}.example.app`;
    let n = 0;

    const bundle = (word: string, extra: string[] = []) => {
      const src = join(dir, `bundle-${n}`);
      mkdirSync(join(src, "www"), { recursive: true });
      writeFileSync(join(src, "www", "index.html"), word);
      writeFileSync(
        join(src, "compose.yaml"),
        [
          "services:",
          "  web:",
          "    image: busybox:1.37",
          "    command: httpd -f -p 8080 -h /www",
          "    volumes: ['./www:/www:ro']",
          "    healthcheck:",
          "      test: wget -q -O /dev/null http://127.0.0.1:8080/",
          "      interval: 1s",
          "      retries: 30",
          "    x-lore: { routes: ['@'], port: 8080 }",
          "  db:",
          "    image: postgres:17-alpine",
          "    environment:",
          "      POSTGRES_PASSWORD: ${PGPASS}",
          // x-lore.tcp is the container's port and the public one alike.
          `      PGPORT: "${tcpPort}"`,
          "    volumes: ['pg:/var/lib/postgresql/data']",
          "    healthcheck:",
          "      test: pg_isready -U postgres",
          "      interval: 1s",
          "      retries: 60",
          `    x-lore: { tcp: ${tcpPort}, backup: { postgres: { user: postgres, db: postgres } } }`,
          "  kv:",
          "    image: busybox:1.37",
          "    command: sleep 86400",
          "    volumes: ['kv:/data']",
          "    x-lore: { backup: { sqlite: /data/kv.db } }",
          ...extra,
          "volumes:",
          "  pg: {}",
          "  kv: {}",
        ].join("\n"),
      );
      const archive = join(dir, `bundle-${n++}.tar.gz`);
      execFileSync("tar", ["-czf", archive, "-C", src, "."]);
      return archive;
    };
    const get = async () => {
      const response = await fetch(`http://127.0.0.1:${proxy.port}/`, {
        headers: { host: domain },
        signal: AbortSignal.timeout(5000),
      });
      return `${response.status} ${(await response.text()).trim()}`;
    };
    const psql = (sql: string) =>
      execFileSync("docker", [
        "exec",
        `bay-stk.db-${env}`,
        "psql",
        "-U",
        "postgres",
        "-tAc",
        sql,
      ])
        .toString()
        .trim();

    beforeAll(async () => {
      dir = mkdtempSync(
        join(
          process.platform === "darwin" ? process.env.HOME! : tmpdir(),
          ".bay-stacks-docker-",
        ),
      );
      const root = join(dir, "data");
      const alepha = Alepha.create();
      await alepha.inject(StateStore).load(join(dir, "state.json"));
      const config = alepha.inject(ConfigStore);
      config.platform = "linux";
      writeFileSync(
        join(dir, "config.json"),
        JSON.stringify({ apps: { enabled: true } }),
      );
      await config.load(join(dir, "config.json"));
      alepha.inject(AppSupervisor).use(root, new DockerClient(socket));
      alepha.inject(Backups).targetOverride = new DirTarget(
        join(dir, "backups"),
      );
      stacks = alepha.inject(Stacks);
      stacks.use(root);
      stacks.tcp.hostname = "127.0.0.1";
      dumps = alepha.inject(StackBackups);
      proxy = alepha.inject(AppProxy);
      proxy.start(root, "127.0.0.1", 0);
      tcpPort = await freePort();
      stacks.setVars("stk", env, { PGPASS: "secret-pass" });
      await stacks.setRoutes("stk", env, [], `stk-${env}.example.app`);
      void alepha.inject(AppStore);
    });

    afterAll(async () => {
      await stacks?.destroy("stk", env, true).catch(() => {});
      stacks?.tcp.stop();
      await proxy?.stop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it("deploys services healthy, routes a domain to one, and opens its TCP port", async () => {
      const outcome = await stacks.deploy({
        stack: "stk",
        env,
        bundle: bundle("one"),
      });
      expect(outcome.revision).toBe(1);
      expect(outcome.plan.created).toEqual(["db", "kv", "web"]);
      expect(outcome.members.map((m) => m.service).sort()).toEqual([
        "db",
        "kv",
        "web",
      ]);
      expect(outcome.digests?.web).toContain("@sha256:");
      expect(await get()).toBe("200 one");
      // Postgres answers its SSLRequest through Bay's forwarder: N (or S).
      const answer = await new Promise<string>((resolve, reject) => {
        const s = connect(tcpPort, "127.0.0.1", () =>
          s.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])),
        );
        s.once("data", (d) => {
          resolve(d.toString());
          s.end();
        });
        s.on("error", reject);
        setTimeout(() => resolve("no answer"), 10_000);
      });
      expect(["N", "S"]).toContain(answer);
      // Published on loopback only.
      const ports = execFileSync("docker", [
        "port",
        `bay-stk.db-${env}`,
      ]).toString();
      expect(ports).toMatch(/127\.0\.0\.1:\d+/);
      expect(ports).not.toContain("0.0.0.0");
    });

    it("backs up a postgres service and restores it", async () => {
      psql("create table notes (body text); insert into notes values ('kept')");
      const taken = await dumps.backup("stk", env, "db");
      expect(taken.bytes).toBeGreaterThan(0);
      psql("delete from notes");
      expect(psql("select count(*) from notes")).toBe("0");
      const restored = await dumps.restore("stk", env, "db");
      expect(restored.key).toBe(taken.key);
      expect(psql("select body from notes")).toBe("kept");
    });

    // The file is read from the host through the volume: Linux, as root.
    it.skipIf(process.platform !== "linux" || process.getuid?.() !== 0)(
      "backs up a SQLite file in a named volume and restores it with the service stopped",
      async () => {
        const mount = execFileSync("docker", [
          "volume",
          "inspect",
          "-f",
          "{{.Mountpoint}}",
          `stk-${env}_kv`,
        ])
          .toString()
          .trim();
        const { Database } = await import("bun:sqlite");
        const file = join(mount, "kv.db");
        const write = (value: string) => {
          const db = new Database(file);
          db.run("create table if not exists kv (v text)");
          db.run("delete from kv");
          db.run("insert into kv values (?)", [value]);
          db.close();
        };
        const read = () => {
          const db = new Database(file, { readonly: true });
          const row = db.query("select v from kv").get() as { v: string };
          db.close();
          return row.v;
        };
        write("before");
        const taken = await dumps.backup("stk", env, "kv");
        expect(taken.bytes).toBeGreaterThan(0);
        write("after");
        await dumps.restore("stk", env, "kv");
        expect(read()).toBe("before");
        const state = execFileSync("docker", [
          "inspect",
          "-f",
          "{{.State.Running}}",
          `bay-stk.kv-${env}`,
        ])
          .toString()
          .trim();
        expect(state).toBe("true");
      },
    );

    it("deploys a new revision, then rolls back to the first on its recorded digests", async () => {
      const second = await stacks.deploy({
        stack: "stk",
        env,
        bundle: bundle("two"),
      });
      expect(second.revision).toBe(2);
      expect(second.plan.changed).toEqual(["web"]);
      expect(await get()).toBe("200 two");
      const back = await stacks.deploy({ stack: "stk", env, revision: 1 });
      expect(back.revision).toBe(1);
      expect(back.digests).toEqual(
        stacks.get("stk", env)!.revisions.find((r) => r.number === 1)!.digests,
      );
      expect(await get()).toBe("200 one");
      // The database kept its data across both.
      expect(psql("select body from notes")).toBe("kept");
    });

    it("puts the running revision back when a deploy fails", async () => {
      const error = await stacks
        .deploy({
          stack: "stk",
          env,
          bundle: bundle("three", [
            "  broken:",
            "    image: busybox:1.37",
            "    command: sh -c 'exit 3'",
          ]),
        })
        .then(
          () => "",
          (e: Error) => e.message,
        );
      expect(error).toContain("revision 3");
      expect(error).toContain("is running again");
      expect(stacks.get("stk", env)!.revision).toBe(1);
      expect(await get()).toBe("200 one");
    });

    it("destroys it, keeping its volume unless purged", async () => {
      expect((await stacks.destroy("stk", env)).sort()).toEqual([
        "db",
        "kv",
        "web",
      ]);
      expect(stacks.get("stk", env)).toBeUndefined();
      const volumes = execFileSync("docker", ["volume", "ls", "-q"]).toString();
      expect(volumes).toContain(`stk-${env}_pg`);
      execFileSync("docker", [
        "volume",
        "rm",
        `stk-${env}_pg`,
        `stk-${env}_kv`,
      ]);
    });
  },
);
