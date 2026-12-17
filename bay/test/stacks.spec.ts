import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect as connectTcp, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as connectTls } from "node:tls";

import { Alepha } from "alepha";

import { AppDeployer } from "../src/apps/AppDeployer.ts";
import { AppStore } from "../src/apps/AppStore.ts";
import { stackAppEnv } from "../src/apps/AppSupervisor.ts";
import { Backups } from "../src/backups/Backups.ts";
import { DirTarget } from "../src/backups/BackupTarget.ts";
import { stdinAssignments } from "../src/commands/StacksCommand.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { caddyCertFor } from "../src/ingress/caddy.ts";
import {
  LoadedStack,
  renderOverride,
  unsetVariables,
} from "../src/stacks/compose.ts";
import { StackBackups } from "../src/stacks/StackBackups.ts";
import { Stacks } from "../src/stacks/Stacks.ts";
import { TcpForwarder } from "../src/stacks/TcpForwarder.ts";
import { parseXLore } from "../src/stacks/xlore.ts";
import { gzipTar, serverArtifact } from "./fixtures/tarball.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bay-stacks-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const failure = async (run: () => unknown): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a failure");
};

const hasCompose = (() => {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const hasOpenssl = Boolean(
  Bun.which("openssl", { PATH: `/opt/homebrew/bin:${process.env.PATH ?? ""}` }),
);

describe("x-lore", () => {
  it("reads routes, a port, tcp with tls, and the three backup forms", () => {
    expect(
      parseXLore("db", {
        tcp: 5432,
        tls: true,
        backup: { postgres: { user: "u", db: "d" } },
      }),
    ).toMatchObject({
      tcp: 5432,
      tls: true,
      backup: { postgres: { user: "u", db: "d" } },
    });
    expect(
      parseXLore("kv", { backup: { sqlite: "/data/kv.db" } }).backup,
    ).toEqual({
      sqlite: "/data/kv.db",
    });
    expect(
      parseXLore("x", { backup: { command: "dump", restore: "load" } }).backup,
    ).toEqual({ command: "dump", restore: "load" });
    expect(
      parseXLore("web", { routes: ["@", "www"], port: 8080 }),
    ).toMatchObject({
      routes: ["@", "www"],
      port: 8080,
    });
  });

  it("refuses an unknown key, tcp on an app, and a relative or escaping sqlite path", async () => {
    expect(await failure(() => parseXLore("a", { rotues: ["@"] }))).toContain(
      "rotues",
    );
    expect(
      await failure(() => parseXLore("a", { app: "api", tcp: 1 })),
    ).toContain("tcp is for services Compose runs");
    expect(
      await failure(() => parseXLore("a", { backup: { sqlite: "data/x.db" } })),
    ).toContain("absolute path");
    expect(
      await failure(() =>
        parseXLore("a", { backup: { sqlite: "/data/../etc/x.db" } }),
      ),
    ).toContain("absolute path");
  });
});

describe("x-lore.replicas", () => {
  it("is read on an app service, 1 to 32", () => {
    expect(parseXLore("web", { app: "shop", replicas: 3 }).replicas).toBe(3);
    expect(parseXLore("web", { app: "shop", replicas: 32 }).replicas).toBe(32);
    expect(parseXLore("web", { app: "shop" }).replicas).toBeUndefined();
  });

  it("is refused out of range, not an integer, or on a service Compose runs", async () => {
    for (const bad of [0, 33, 1.5, "3", -1])
      expect(
        await failure(() => parseXLore("web", { app: "shop", replicas: bad })),
      ).toContain("x-lore.replicas must be an integer from 1 to 32");
    expect(await failure(() => parseXLore("db", { replicas: 2 }))).toContain(
      "replicas only applies to an app service",
    );
  });
});

describe("compose file", () => {
  it("finds the variables used with no value and no default", () => {
    const text = "a: ${A}\nb: ${B:-x}\nc: $C\nd: $$E\ne: ${F-y}\nf: ${G:?need}";
    expect(unsetVariables(text, { A: "1" })).toEqual(["C", "G"]);
  });

  it("renders the override: loopback ports replacing the file's, apps parked", () => {
    const yaml = renderOverride({
      containerNames: { db: "bay-umami.db-production" },
      images: { db: "postgres@sha256:abc" },
      ports: { db: [{ target: 5432, hostPort: 41000 }] },
      apps: ["web"],
    });
    expect(yaml).toContain('container_name: "bay-umami.db-production"');
    expect(yaml).toContain("ports: !override");
    expect(yaml).toContain('- "127.0.0.1:41000:5432"');
    expect(yaml).toContain('profiles: ["bay-app-service"]');
  });

  it.skipIf(!hasCompose)(
    "refuses what reaches past the stack: host namespaces, the socket, foreign volumes, files outside",
    async () => {
      writeFileSync(
        join(dir, "compose.yaml"),
        [
          "services:",
          "  a:",
          "    image: busybox",
          "    container_name: fixed",
          "    network_mode: host",
          "    volumes:",
          "      - /var/run/docker.sock:/var/run/docker.sock",
          "      - /etc:/host-etc",
          "      - shared:/data",
          "  b:",
          "    build: .",
          "  c:",
          "    image: busybox",
          "    devices:",
          "      - /dev/sda:/dev/sda",
          "    cap_add: [SYS_ADMIN]",
          "    security_opt: [seccomp=unconfined]",
          "    uts: host",
          "    cgroup: host",
          "volumes:",
          "  shared:",
          "    external: true",
        ].join("\n"),
      );
      const loaded = await LoadedStack.load(dir, "acme-production", {});
      const message = await failure(() => loaded.validate());
      for (const part of [
        "container_name is not allowed",
        "build is not allowed",
        "network_mode: host is not allowed",
        "Docker socket",
        "bind mount /etc is outside the bundle",
        "volume shared: external is not allowed",
        "service c: devices is not allowed",
        "service c: cap_add is not allowed",
        "service c: security_opt is not allowed",
        "service c: uts: host is not allowed",
        "service c: cgroup: host is not allowed",
      ])
        expect(message).toContain(part);
    },
  );

  it.skipIf(!hasCompose)(
    "refuses an unset variable, include, and env_file outside the bundle before Compose reads anything",
    async () => {
      writeFileSync(
        join(dir, "compose.yaml"),
        "services:\n  a:\n    image: busybox:${TAG}\n",
      );
      expect(await failure(() => LoadedStack.load(dir, "p", {}))).toContain(
        "${TAG}",
      );
      writeFileSync(
        join(dir, "compose.yaml"),
        "include:\n  - other.yaml\nservices:\n  a:\n    image: busybox\n    env_file: ../secrets.env\n",
      );
      const message = await failure(() => LoadedStack.load(dir, "p", {}));
      expect(message).toContain("include is not allowed");
      expect(message).toContain(
        "env_file ../secrets.env is outside the bundle",
      );
      writeFileSync(
        join(dir, "compose.yaml"),
        "services:\n  a:\n    image: busybox\n",
      );
      expect(
        await failure(() => LoadedStack.load(dir, "p", { COMPOSE_FILE: "x" })),
      ).toContain("COMPOSE_FILE is not allowed");
    },
  );

  it.skipIf(!hasCompose)(
    "publishes every port on loopback, on a stable host port, and gives app services a placeholder",
    async () => {
      writeFileSync(
        join(dir, "compose.yaml"),
        [
          "services:",
          "  db:",
          "    image: postgres:17",
          '    ports: ["5432:5432"]',
          "  web:",
          "    x-lore: { app: acme, routes: ['@'] }",
        ].join("\n"),
      );
      const loaded = await LoadedStack.load(dir, "acme-production", {});
      loaded.validate();
      const ports = await loaded.rewritePorts(async () => 41234);
      expect(ports).toEqual({ db: [{ target: 5432, hostPort: 41234 }] });
      expect(loaded.serviceDefs.db?.ports?.[0]).toMatchObject({
        host_ip: "127.0.0.1",
        published: "41234",
      });
      expect(loaded.serviceDefs.web?.image).toBe("bay.invalid/app-service");
      expect(loaded.lore().web?.app).toBe("acme");
    },
  );
});

describe("a stack's app service", () => {
  it("runs on the stack's variables beneath its own, a stack database winning over SQLite", () => {
    expect(
      stackAppEnv(
        {
          DATABASE_URL: "postgres://db/app",
          REDIS_URL: "redis://kv",
          SHARED: "stack",
        },
        { DATABASE_URL: "sqlite:///data/app.db", SHARED: "app", APP_NAME: "x" },
      ),
    ).toEqual({
      DATABASE_URL: "postgres://db/app",
      REDIS_URL: "redis://kv",
      SHARED: "app",
      APP_NAME: "x",
    });
  });

  it("keeps its stack, service and x-lore.app across a deploy into it", async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const store = alepha.inject(AppStore);
    await store.upsert({
      name: "umami.web",
      env: "production",
      domains: ["umami.example.app"],
      release: "",
      port: 40100,
      runtime: "node",
      static: false,
      stack: "umami",
      service: "web",
      serviceKind: "app",
      stackApp: "acme",
    });
    const artifact = join(dir, "a.tar.zst");
    writeFileSync(artifact, serverArtifact({}));
    const result = await alepha.inject(AppDeployer).run({
      root: join(dir, "data"),
      artifact,
      name: "umami.web",
      env: "production",
    });
    expect(result.app).toMatchObject({
      name: "umami.web",
      stack: "umami",
      service: "web",
      serviceKind: "app",
      stackApp: "acme",
      domains: ["umami.example.app"],
    });
    expect(store.get("umami.web/production")?.stackApp).toBe("acme");
    // A dotted name that is no stack's app service stays refused.
    expect(
      await failure(() =>
        alepha.inject(AppDeployer).run({
          root: join(dir, "data"),
          artifact,
          name: "other.web",
          env: "production",
        }),
      ),
    ).toContain("is not one Bay can use");
  });

  it("deploys an app service the stack routes nothing to, with no base domain", async () => {
    // Routes belong to the stack: a member with none answers inside the
    // stack only, and a deploy into it needs no domain of its own.
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    await alepha.inject(AppStore).upsert({
      name: "crm.web",
      env: "staging",
      domains: [],
      release: "",
      port: 40101,
      runtime: "node",
      static: false,
      stack: "crm",
      service: "web",
      serviceKind: "app",
      stackApp: "acme",
    });
    const artifact = join(dir, "b.tar.zst");
    writeFileSync(artifact, serverArtifact({}));
    const result = await alepha.inject(AppDeployer).run({
      root: join(dir, "data"),
      artifact,
      name: "crm.web",
      env: "staging",
    });
    expect(result.app).toMatchObject({ stackApp: "acme", domains: [] });
  });
});

describe("stack variables", () => {
  it("read from stdin as a .env file writes them, quotes stripped", () => {
    expect(
      stdinAssignments(
        "# vars\nDATABASE_TIMEOUT=\"10000\"\nNAME='a b'\n\nPLAIN=x=y\n",
      ),
    ).toEqual({ DATABASE_TIMEOUT: "10000", NAME: "a b", PLAIN: "x=y" });
    expect(() => stdinAssignments("A=1\nA=2")).toThrow("assigned twice");
  });

  it("refuse a stack environment whose Compose project another one owns", async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const stacks = alepha.inject(Stacks);
    stacks.use(join(dir, "data"));
    stacks.setVars("a-b", "c", { A: "1" });
    expect(
      await failure(async () => stacks.setVars("a", "b-c", { A: "2" })),
    ).toContain("would share the Compose project a-b-c with a-b/c");
    expect(stacks.vars("a-b", "c")).toEqual({ A: "1" });
  });

  it("are written 0600, answer what changed, and refuse a bad name", async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const stacks = alepha.inject(Stacks);
    stacks.use(join(dir, "data"));
    expect(stacks.setVars("umami", "production", { A: "1", B: "2" })).toEqual([
      "A",
      "B",
    ]);
    expect(stacks.setVars("umami", "production", { A: "1", B: "3" })).toEqual([
      "B",
    ]);
    expect(stacks.unsetVars("umami", "production", ["A", "Z"])).toEqual(["A"]);
    expect(stacks.vars("umami", "production")).toEqual({ B: "3" });
    expect(
      await failure(() => stacks.setVars("umami", "production", { "1X": "v" })),
    ).toContain("not a variable name");
    expect(
      await failure(() => stacks.setVars("Umami", "production", {})),
    ).toContain("not one Bay can use");
  });
});

describe("TCP forwarding", () => {
  const echo = async () => {
    const server = createServer((s) => s.pipe(s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return server;
  };
  const freePort = async () => {
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const port = (s.address() as { port: number }).port;
    await new Promise((r) => s.close(r));
    return port;
  };

  it("forwards raw TCP both ways, and closes ports no longer asked for", async () => {
    const upstream = await echo();
    const forwarder = new TcpForwarder();
    forwarder.hostname = "127.0.0.1";
    const port = await freePort();
    try {
      const failed = await forwarder.sync(
        new Map([
          [port, { target: (upstream.address() as { port: number }).port }],
        ]),
      );
      expect(failed.size).toBe(0);
      const reply = await new Promise<string>((resolve, reject) => {
        const s = connectTcp(port, "127.0.0.1", () => s.write("ping"));
        s.on("data", (d) => {
          resolve(d.toString());
          s.end();
        });
        s.on("error", reject);
      });
      expect(reply).toBe("ping");
      await forwarder.sync(new Map());
      expect(forwarder.ports()).toEqual([]);
    } finally {
      forwarder.stop();
      upstream.close();
    }
  });

  it.skipIf(!hasOpenssl)(
    "terminates TLS with Caddy's certificate for the name asked, and serves a renewal with no reopen",
    async () => {
      const openssl = Bun.which("openssl", {
        PATH: `/opt/homebrew/bin:${process.env.PATH ?? ""}`,
      })!;
      const data = join(dir, "caddy-data");
      const issue = (name: string, ca: string, days: number) => {
        const d = join(data, "caddy", "certificates", ca, name);
        mkdirSync(d, { recursive: true });
        execFileSync(
          openssl,
          [
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-keyout",
            join(d, `${name}.key`),
            "-out",
            join(d, `${name}.crt`),
            "-days",
            String(days),
            "-subj",
            `/CN=${name}`,
          ],
          { stdio: "ignore" },
        );
      };
      issue("db.example.app", "acme-v02", 30);
      issue("db2.example.app", "acme-v02", 30);
      expect(caddyCertFor(data, "db.example.app")?.cert).toContain(
        "BEGIN CERTIFICATE",
      );

      const upstream = await echo();
      const forwarder = new TcpForwarder();
      forwarder.hostname = "127.0.0.1";
      const port = await freePort();
      const names = ["db.example.app", "db2.example.app"];
      const cnFor = (servername: string) =>
        new Promise<string>((resolve, reject) => {
          const s = connectTls(
            { host: "127.0.0.1", port, servername, rejectUnauthorized: false },
            () => {
              const cn = String(s.getPeerCertificate().subject?.CN);
              s.write("hello");
              s.once("data", (d) => {
                resolve(`${cn} ${d.toString()}`);
                s.end();
              });
            },
          );
          s.on("error", reject);
        });
      try {
        await forwarder.sync(
          new Map([
            [
              port,
              {
                target: (upstream.address() as { port: number }).port,
                tls: { names, certFor: (n) => caddyCertFor(data, n) },
              },
            ],
          ]),
        );
        expect(await cnFor("db2.example.app")).toBe("db2.example.app hello");
        expect(await cnFor("unknown.example.app")).toBe("db.example.app hello");
        // A renewal under another CA, valid longer: served from the next handshake.
        const before = readFileSync(
          join(
            data,
            "caddy/certificates/acme-v02/db.example.app/db.example.app.crt",
          ),
          "utf8",
        );
        issue("db.example.app", "zerossl", 90);
        expect(caddyCertFor(data, "db.example.app")?.cert).not.toBe(before);
        expect(caddyCertFor(data, "db.example.app")?.file).toContain("zerossl");
        expect(await cnFor("db.example.app")).toBe("db.example.app hello");
        expect(forwarder.ports()).toEqual([port]);
      } finally {
        forwarder.stop();
        upstream.close();
      }
    },
  );
});

describe("stack service dumps", () => {
  it("refuse a dump whose manifest was not signed with the target's key", async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const target = new DirTarget(join(dir, "backups"));
    alepha.inject(Backups).targetOverride = target;
    const stacks = alepha.inject(Stacks);
    stacks.use(join(dir, "data"));
    await alepha.inject(AppStore).upsert({
      name: "umami.db",
      env: "production",
      domains: [],
      release: "revision 1",
      port: 5432,
      runtime: "image",
      image: "postgres@sha256:abc",
      static: false,
      stack: "umami",
      service: "db",
      serviceKind: "service",
      stackBackup: { postgres: { user: "u", db: "d" } },
    });
    const key = "stacks/umami-production/db/2026-12-13T10-00-00.000Z.dump.gz";
    await target.put(key, new Uint8Array([1, 2, 3]));
    await target.put(
      `${key}.json`,
      JSON.stringify({
        stack: "umami",
        env: "production",
        service: "db",
        kind: "postgres",
        at: "2026-12-13T10:00:00.000Z",
        bytes: 3,
        sha256: "0".repeat(64),
        excludes: [],
        signature: "ab".repeat(32),
      }),
    );
    const backups = alepha.inject(StackBackups);
    expect(await backups.list("umami", "production", "db")).toEqual([
      { key, at: "2026-12-13T10:00:00.000Z", storedBytes: 3 },
    ]);
    expect(
      await failure(() => backups.restore("umami", "production", "db")),
    ).toContain("not signed with this target's key");
    expect(
      await failure(() =>
        backups.restore(
          "umami",
          "production",
          "db",
          "stacks/other-production/db/x",
        ),
      ),
    ).toContain("is not a backup of umami/production db");
    // Refused before anything was downloaded: no work folder was made.
    expect(
      existsSync(join(dir, "data", "stacks", "umami-production", ".backups")),
    ).toBe(false);
  });

  it("returns 412 when no target is configured, filters orphan dumps, and cleans up on manifest upload failure (#Q5447)", async () => {
    const alepha = Alepha.create();
    await alepha.inject(ConfigStore).load(join(dir, "config-orphan.json"));
    await alepha.inject(StateStore).load(join(dir, "state-orphan.json"));
    const stacks = alepha.inject(Stacks);
    stacks.use(join(dir, "data-orphan"));
    await alepha.inject(AppStore).upsert({
      name: "umami.db",
      env: "production",
      domains: [],
      release: "revision 1",
      port: 5432,
      runtime: "image",
      image: "postgres@sha256:abc",
      static: false,
      stack: "umami",
      service: "db",
      serviceKind: "service",
      stackBackup: { command: "echo hi" },
    });
    const backups = alepha.inject(StackBackups);

    // Unconfigured target returns status 412 (matching Backups.ts).
    const noTargetErr = await backups
      .list("umami", "production", "db")
      .catch((e: unknown) => e);
    expect((noTargetErr as { status?: number }).status).toBe(412);

    // Orphan .dump.gz without matching .dump.gz.json is hidden from list().
    const target = new DirTarget(join(dir, "backups-orphan"));
    alepha.inject(Backups).targetOverride = target;
    const good = "stacks/umami-production/db/2026-12-13T10-00-00.000Z.dump.gz";
    const orphan =
      "stacks/umami-production/db/2026-12-13T11-00-00.000Z.dump.gz";
    await target.put(good, new Uint8Array([1, 2, 3]));
    await target.put(`${good}.json`, "{}");
    await target.put(orphan, new Uint8Array([4, 5, 6]));
    const listed = await backups.list("umami", "production", "db");
    expect(listed.map((d) => d.key)).toEqual([good]);

    // Manifest put failure cleans up the uploaded .dump.gz.
    const origPut = target.put.bind(target);
    target.put = async (k, body) => {
      if (k.endsWith(".json")) throw new Error("manifest upload failed");
      return origPut(k, body);
    };
    const internal = backups as unknown as {
      dump: (container: string, hook: unknown, out: string) => Promise<void>;
    };
    internal.dump = async (_c, _h, out) => {
      writeFileSync(out, "dump-data");
    };
    expect(
      await failure(() => backups.backup("umami", "production", "db")),
    ).toContain("manifest upload failed");
    const remaining = await target.list("stacks/umami-production/db/");
    expect(remaining.map((o) => o.key).sort()).toEqual([
      good,
      `${good}.json`,
      orphan,
    ]);
  });
});

// The archive a CLI deploy of a folder sends: kept here so the bundle limits stay tested.
describe("stack bundle", () => {
  it.skipIf(!hasCompose)(
    "is refused over 16 MiB unpacked, or with no compose file",
    async () => {
      const alepha = Alepha.create();
      await alepha.inject(StateStore).load(join(dir, "state.json"));
      const stacks = alepha.inject(Stacks);
      stacks.use(join(dir, "data"));
      const none = join(dir, "none.tar.gz");
      writeFileSync(none, gzipTar([{ name: "README", data: "x" }]));
      expect(
        await failure(() =>
          stacks.deploy({ stack: "s", env: "production", bundle: none }),
        ),
      ).toContain("no compose file");
      const big = join(dir, "big.tar.gz");
      writeFileSync(
        big,
        gzipTar([
          {
            name: "compose.yaml",
            data: "services:\n  a:\n    image: busybox\n",
          },
          { name: "blob", data: Buffer.alloc(17 * 1024 * 1024) },
        ]),
      );
      expect(
        await failure(() =>
          stacks.deploy({ stack: "s", env: "production", bundle: big }),
        ),
      ).toContain("over 16 MiB");
    },
  );
});
