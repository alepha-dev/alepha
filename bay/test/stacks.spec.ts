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
import { type BackupTarget, DirTarget } from "../src/backups/BackupTarget.ts";
import { stdinAssignments } from "../src/commands/StacksCommand.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { caddyCertFor } from "../src/ingress/caddy.ts";
import {
  LoadedStack,
  renderOverride,
  unsetVariables,
} from "../src/stacks/compose.ts";
import { parseDumpKey, StackBackups } from "../src/stacks/StackBackups.ts";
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

  it("parses x-lore.backup.policy with readPolicy validation (#Q5432)", () => {
    const ok = parseXLore("db", {
      backup: {
        postgres: { user: "u", db: "d" },
        policy: {
          schedule: { every: "1h" },
          retention: { hourly: 24, daily: 14, keepPreDeploy: 5 },
        },
      },
    });
    expect(ok.backup).toEqual({
      postgres: { user: "u", db: "d" },
      policy: {
        schedule: { every: "1h" },
        retention: { hourly: 24, daily: 14, keepPreDeploy: 5 },
      },
    });

    expect(() =>
      parseXLore("db", {
        backup: {
          postgres: { user: "u", db: "d" },
          policy: { schedule: { every: "1m" } },
        },
      }),
    ).toThrow(/at least 5m/);

    expect(() =>
      parseXLore("db", {
        backup: {
          sqlite: "/data/app.db",
          policy: { unknownKey: true },
        },
      }),
    ).toThrow();
  });

  it("resolves policy layers, lists legacy and tagged dumps, plans retention, and skips locked deletes (#Q5432)", async () => {
    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        apps: {
          enabled: true,
          backup: {
            enabled: true,
            schedule: "0 4 * * *",
            policy: { retention: { keep: 3 } },
          },
        },
      }),
    );
    await config.load(cfgPath);
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const baseTarget = new DirTarget(join(dir, "backups"));
    alepha.inject(Backups).targetOverride = baseTarget;
    const stacks = alepha.inject(Stacks);
    stacks.use(join(dir, "data"));
    const store = alepha.inject(AppStore);
    await store.upsert({
      name: "lore.db",
      env: "next",
      domains: [],
      release: "revision 1",
      port: 5432,
      runtime: "image",
      image: "postgres@sha256:abc",
      static: false,
      stack: "lore",
      service: "db",
      serviceKind: "service",
      stackBackup: {
        postgres: { user: "lore", db: "lore" },
        policy: { schedule: { every: "6h" } },
      },
      backup: {
        declared: { schedule: { every: "6h" } },
      },
    });

    const stackBackups = alepha.inject(StackBackups);

    // Layer resolution: global enabled + keep:3, declared every:6h, operator overrides to every:1h + keep:1.
    expect(stackBackups.policy("lore", "next", "db")).toMatchObject({
      enabled: true,
      every: 6 * 3600_000,
      keep: 3,
    });
    const op = await stackBackups.setPolicy("lore", "next", "db", {
      schedule: { every: "1h" },
      retention: { keep: 1, keepPreDeploy: 1 },
    });
    expect(op).toMatchObject({
      enabled: true,
      every: 3600_000,
      keep: 1,
      keepPreDeploy: 1,
    });

    // Seed legacy untagged dumps, tagged pre-deploy dumps, custom tagged dump, and an incomplete upload.
    const prefix = "stacks/lore-next/db/";
    const putDump = async (name: string, withManifest = true, size = 100) => {
      const k = `${prefix}${name}.dump.gz`;
      await baseTarget.put(k, new Uint8Array(size));
      if (withManifest) await baseTarget.put(`${k}.json`, "{}");
      return k;
    };
    const oldUntagged = await putDump("2026-12-10T03-30-00.000Z");
    const lockedUntagged = await putDump("2026-12-15T03-30-00.000Z");
    const newestUntagged = await putDump("2026-12-17T03-30-00.000Z");
    const oldPreDeploy = await putDump("2026-12-16T01-00-00.000Z-pre-deploy");
    const newPreDeploy = await putDump("2026-12-17T01-00-00.000Z-pre-deploy");
    const customTagged = await putDump("2026-12-11T00-00-00.000Z-before-v2");
    const incomplete = await putDump("2026-12-01T00-00-00.000Z", false);

    // parseDumpKey handles both legacy and tagged keys.
    expect(parseDumpKey(prefix, oldUntagged)?.tag).toBeUndefined();
    expect(parseDumpKey(prefix, newPreDeploy)?.tag).toBe("pre-deploy");

    // list() returns only complete dumps (newest first) with tags.
    const listed = await stackBackups.list("lore", "next", "db");
    expect(listed.map((d) => d.key)).toEqual([
      newestUntagged,
      newPreDeploy,
      oldPreDeploy,
      lockedUntagged,
      customTagged,
      oldUntagged,
    ]);
    expect(listed.find((d) => d.key === newPreDeploy)?.tag).toBe("pre-deploy");
    expect(listed.find((d) => d.key === newestUntagged)?.tag).toBeUndefined();

    // plan() keeps newestUntagged (last 1), newPreDeploy (last 1 pre-deploy), customTagged (tagged),
    // and marks oldUntagged, lockedUntagged, oldPreDeploy, and dead incomplete upload for deletion.
    const now = new Date("2026-12-18T00:00:00.000Z");
    const plan = await stackBackups.plan("lore", "next", "db", now);
    expect(plan.policy).toContain("every 60m");
    const byKey = new Map(plan.backups.map((b) => [b.key, b]));
    expect(byKey.get(newestUntagged)?.keep).toBe(true);
    expect(byKey.get(newPreDeploy)?.keep).toBe(true);
    expect(byKey.get(customTagged)?.keep).toBe(true);
    expect(byKey.get(oldUntagged)?.keep).toBe(false);
    expect(byKey.get(lockedUntagged)?.keep).toBe(false);
    expect(byKey.get(oldPreDeploy)?.keep).toBe(false);
    expect(byKey.get(incomplete)?.keep).toBe(false);

    // Prune with a lock on lockedUntagged: manifest hit first, data untouched, older unlocked entries still pruned.
    const deletes: string[] = [];
    const lockedTarget: BackupTarget = {
      label: baseTarget.label,
      signingKey: baseTarget.signingKey,
      putFile: (k, p) => baseTarget.putFile(k, p),
      put: (k, b) => baseTarget.put(k, b),
      get: (k) => baseTarget.get(k),
      stream: (k) => baseTarget.stream(k),
      list: (p) => baseTarget.list(p),
      probe: () => baseTarget.probe(),
      async delete(k) {
        deletes.push(k);
        if (k === lockedUntagged || k === `${lockedUntagged}.json`) {
          const err = new Error("locked") as Error & { code: string };
          err.code = "ObjectLockedByBucketPolicy";
          throw err;
        }
        await baseTarget.delete(k);
      },
    };
    alepha.inject(Backups).targetOverride = lockedTarget;
    const pruned = await stackBackups.prune(
      "lore",
      "next",
      "db",
      undefined,
      now,
    );
    expect(pruned).toBe(3); // oldUntagged, oldPreDeploy, incomplete
    expect(deletes.filter((k) => k.startsWith(lockedUntagged))).toEqual([
      `${lockedUntagged}.json`,
    ]);
    expect(await baseTarget.get(lockedUntagged)).toBeDefined();
    expect(await baseTarget.get(`${lockedUntagged}.json`)).toBeDefined();
    expect(await baseTarget.get(oldUntagged)).toBeUndefined();
    expect(await baseTarget.get(oldPreDeploy)).toBeUndefined();
    expect(await baseTarget.get(incomplete)).toBeUndefined();

    // Clear operator policy falls back to declared (every 6h).
    const cleared = await stackBackups.setPolicy("lore", "next", "db", null);
    expect(cleared.every).toBe(6 * 3600_000);
  });

  it("schedules due stack dumps in Backups.tick, skips stopped stacks, retries on failure, and blocks concurrent dumps (#Q5432)", async () => {
    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        apps: {
          enabled: true,
          backup: { enabled: true },
        },
      }),
    );
    await config.load(cfgPath);
    const state = alepha.inject(StateStore);
    await state.load(join(dir, "state.json"));
    const backups = alepha.inject(Backups);
    backups.targetOverride = new DirTarget(join(dir, "backups"));

    const store = alepha.inject(AppStore);
    await store.upsert({
      name: "lore.db",
      env: "next",
      domains: [],
      release: "revision 1",
      port: 5432,
      runtime: "image",
      image: "postgres@sha256:abc",
      static: false,
      stack: "lore",
      service: "db",
      serviceKind: "service",
      stackBackup: { postgres: { user: "lore", db: "lore" } },
      backup: { operator: { schedule: { every: "1h" } } },
    });

    const calls: Array<{
      stack: string;
      env: string;
      service: string;
      trigger?: string;
    }> = [];
    let stopped = true;
    let shouldFail = false;
    backups.serviceDumps = {
      backup: async (stack, env, service, opts) => {
        calls.push({ stack, env, service, trigger: opts?.trigger });
        if (shouldFail) throw new Error("pg_dump failed");
        await store.patch("lore.db/next", (a) => {
          a.backup ??= {};
          a.backup.last = {
            at: t.toISOString(),
            key: "k",
            trigger: opts?.trigger ?? "schedule",
            rawBytes: 10,
            storedBytes: 5,
            durationMs: 1,
            databases: [],
          };
        });
        return { key: "k" };
      },
      list: async () => [],
      restore: async () => ({}),
      isStopped: () => stopped,
    };

    // Stopped stack is skipped.
    let t = new Date("2026-12-18T01:00:00.000Z");
    await backups.tick(t);
    expect(calls).toEqual([]);

    // Running stack fails -> retry after 1m, not immediately at +30s.
    stopped = false;
    shouldFail = true;
    await backups.tick(t);
    expect(calls.length).toBe(1);
    expect(calls[0]!.trigger).toBe("schedule");

    await backups.tick(new Date(t.getTime() + 30_000));
    expect(calls.length).toBe(1);

    // At +60s retry fires; if it fails again, next retry waits 5m.
    await backups.tick(new Date(t.getTime() + 60_000));
    expect(calls.length).toBe(2);
    await backups.tick(new Date(t.getTime() + 60_000 + 4 * 60_000));
    expect(calls.length).toBe(2);

    // At +6m retry succeeds and updates last backup; next tick 10m later is not due yet.
    shouldFail = false;
    t = new Date(t.getTime() + 60_000 + 5 * 60_000);
    await backups.tick(t);
    expect(calls.length).toBe(3);
    await backups.tick(new Date(t.getTime() + 10 * 60_000));
    expect(calls.length).toBe(3);

    // One hour later, due again.
    t = new Date(t.getTime() + 60 * 60_000);
    await backups.tick(t);
    expect(calls.length).toBe(4);

    // Per-service running lock prevents concurrent dumps in StackBackups.
    const stackBackups = alepha.inject(StackBackups);
    const stacks = alepha.inject(Stacks);
    stacks.use(join(dir, "data"));
    let releaseDump!: () => void;
    const dumpEntered = new Promise<void>((resolve) => {
      (stackBackups as any).dump = async (
        _c: string,
        _h: unknown,
        out: string,
      ) => {
        resolve();
        await new Promise<void>((done) => {
          releaseDump = done;
        });
        writeFileSync(out, "dump-data");
      };
    });
    const first = stackBackups.backup("lore", "next", "db", {
      tag: "pre-deploy",
    });
    await dumpEntered;
    expect(
      await failure(() => stackBackups.backup("lore", "next", "db")),
    ).toContain("already running");
    releaseDump();
    const res = await first;
    expect(res.key).toMatch(/-pre-deploy\.dump\.gz$/);
    expect(res.tag).toBe("pre-deploy");
    expect(store.get("lore.db/next")?.backup?.last?.tag).toBe("pre-deploy");
  });

  it("preserves AppRecord.backup on Stacks.deployNow while updating backup.declared (#Q5432)", async () => {
    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(join(dir, "config.json"));
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const store = alepha.inject(AppStore);
    const stacks = alepha.inject(Stacks);
    stacks.use(join(dir, "data"));

    // Seed an existing member with operator policy, last backup, and lastVerify.
    await store.upsert({
      name: "lore.db",
      env: "next",
      domains: [],
      release: "revision 1",
      port: 5432,
      runtime: "image",
      image: "postgres@sha256:old",
      static: false,
      stack: "lore",
      service: "db",
      serviceKind: "service",
      stackBackup: { postgres: { user: "lore", db: "lore" } },
      backup: {
        declared: { schedule: { every: "6h" } },
        operator: { schedule: { every: "1h" } },
        last: {
          at: "2026-12-17T03:30:00.000Z",
          key: "stacks/lore-next/db/2026-12-17T03-30-00.000Z.dump.gz",
          trigger: "schedule",
          rawBytes: 100,
          storedBytes: 50,
          durationMs: 10,
          databases: [],
        },
        lastVerify: {
          at: "2026-12-17T04:00:00.000Z",
          key: "stacks/lore-next/db/2026-12-17T03-30-00.000Z.dump.gz",
          ok: true,
        },
      },
    });

    // Stub pin/up/syncTcp/proxy so deployNow runs its state update path without Docker.
    (stacks as any).pin = async () => ({ db: "postgres@sha256:new" });
    (stacks as any).up = async () => {};
    (stacks as any).syncTcp = async () => {};
    (stacks as any).proxy = { reload: async () => {} };

    const bundle = join(dir, "stack.tar.gz");
    writeFileSync(
      bundle,
      gzipTar([
        {
          name: "compose.yaml",
          data: [
            "services:",
            "  db:",
            "    image: postgres:17-alpine",
            "    x-lore:",
            "      backup:",
            "        postgres:",
            "          user: lore",
            "          db: lore",
            "        policy:",
            "          schedule:",
            "            every: 2h",
            "",
          ].join("\n"),
        },
      ]),
    );
    await stacks.deploy({ stack: "lore", env: "next", bundle });

    const updated = store.get("lore.db/next")!;
    expect(updated.backup?.operator).toEqual({ schedule: { every: "1h" } });
    expect(updated.backup?.last?.key).toBe(
      "stacks/lore-next/db/2026-12-17T03-30-00.000Z.dump.gz",
    );
    expect(updated.backup?.lastVerify?.ok).toBe(true);
    expect(updated.backup?.declared).toEqual({ schedule: { every: "2h" } });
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
