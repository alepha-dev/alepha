import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect as connectTcp, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as connectTls } from "node:tls";

import { Alepha } from "alepha";

import { AppDeployer } from "../src/apps/AppDeployer.ts";
import { AppStore } from "../src/apps/AppStore.ts";
import { ContainerSpecBuilder } from "../src/apps/ContainerSpecBuilder.ts";
import { DockerClient } from "../src/apps/DockerClient.ts";
import { Backups } from "../src/backups/Backups.ts";
import { type BackupTarget, DirTarget } from "../src/backups/BackupTarget.ts";
import { ServiceDumpRegistry } from "../src/backups/ServiceDumpRegistry.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { caddyCertFor } from "../src/helpers/caddy.ts";
import { stdinAssignments } from "../src/helpers/envFlags.ts";
import { parseXLore } from "../src/helpers/xlore.ts";
import { stackEnvRecordSchema } from "../src/schemas/stateSchema.ts";
import { LoadedStack } from "../src/stacks/compose.ts";
import { ComposeRunner } from "../src/stacks/ComposeRunner.ts";
import { StackBackups } from "../src/stacks/StackBackups.ts";
import { Stacks } from "../src/stacks/Stacks.ts";
import { StackTcpSync } from "../src/stacks/StackTcpSync.ts";
import { TcpForwarder } from "../src/stacks/TcpForwarder.ts";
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
    expect(LoadedStack.unsetVariables(text, { A: "1" })).toEqual(["C", "G"]);
  });

  it("renders the override: loopback ports replacing the file's, apps parked", () => {
    const yaml = LoadedStack.renderOverride({
      containerNames: { db: "bay-umami.db-production" },
      images: { db: "postgres@sha256:abc" },
      ports: { db: [{ target: 5432, hostPort: 41000 }] },
      apps: ["web"],
      boundLogs: ["web"],
    });
    expect(yaml).toContain('container_name: "bay-umami.db-production"');
    expect(yaml).toContain("ports: !override");
    expect(yaml).toContain('- "127.0.0.1:41000:5432"');
    expect(yaml).toContain('profiles: ["bay-app-service"]');
    expect(yaml).not.toContain("logging");
  });

  it.skipIf(!hasCompose)(
    "bounds the log of a service that sets no logging, and leaves one that does alone (#Q6413)",
    async () => {
      writeFileSync(
        join(dir, "compose.yaml"),
        [
          "x-own: &own",
          "  logging: { driver: local, options: { max-size: 1m } }",
          "services:",
          "  db:",
          "    image: postgres:17",
          "  empty:",
          "    image: redis:7",
          "    logging: {}",
          "  driver:",
          "    image: redis:7",
          "    logging: { driver: json-file }",
          "  merged:",
          "    <<: *own",
          "    image: redis:7",
          "  extended:",
          "    extends: { service: merged }",
          "  web:",
          "    x-lore: { app: acme }",
        ].join("\n"),
      );
      // What Compose would run: `up`'s own files, read back by `config`.
      let applied = "";
      class ReadBack extends ComposeRunner {
        public override async run(
          ...[cwd, project, args, options]: Parameters<ComposeRunner["run"]>
        ): Promise<string> {
          const up = args.indexOf("up");
          if (up < 0) return super.run(cwd, project, args, options);
          applied = await super.run(
            cwd,
            project,
            [...args.slice(0, up), "config", "--format", "json"],
            options,
          );
          return "";
        }
      }
      const loaded = await LoadedStack.load(
        dir,
        "acme-production",
        {},
        new ReadBack(),
      );
      expect(loaded.unboundedLogs()).toEqual(["db", "empty", "web"]);
      await loaded.up({
        containerNames: Object.fromEntries(
          ["db", "empty", "driver", "merged", "extended"].map((name) => [
            name,
            `bay-acme.${name}-production`,
          ]),
        ),
        images: {},
        ports: {},
        apps: ["web"],
        boundLogs: loaded.unboundedLogs(),
      });

      const services = JSON.parse(applied).services as Record<
        string,
        { logging?: unknown }
      >;
      const bounded = {
        driver: "json-file",
        options: { "max-file": "3", "max-size": "10m" },
      };
      expect(services.db?.logging).toEqual(bounded);
      expect(services.empty?.logging).toEqual(bounded);
      expect(services.driver?.logging).toEqual({ driver: "json-file" });
      const own = { driver: "local", options: { "max-size": "1m" } };
      expect(services.merged?.logging).toEqual(own);
      expect(services.extended?.logging).toEqual(own);
    },
  );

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
    "refuses the values that reach the host: GPUs, a host runtime, a log driver, a LAN network",
    async () => {
      writeFileSync(
        join(dir, "compose.yaml"),
        [
          "services:",
          "  a:",
          "    image: busybox",
          "    gpus: all",
          "    annotations: {com.example: '1'}",
          "    logging:",
          "      driver: syslog",
          "      options: {syslog-address: 'unixgram:///dev/log'}",
          "    networks: [lan]",
          "  b:",
          "    image: busybox",
          "    runtime: runc",
          "    deploy:",
          "      resources:",
          "        reservations:",
          "          devices: [{driver: cdi, device_ids: ['a.com/b=c'], capabilities: [gpu]}]",
          "    networks: [back]",
          "networks:",
          "  lan: {driver: macvlan}",
          "  back: {driver: bridge, driver_opts: {com.docker.network.bridge.name: docker0}}",
        ].join("\n"),
      );
      const loaded = await LoadedStack.load(dir, "acme-production", {});
      const message = await failure(() => loaded.validate());
      for (const part of [
        "service a: gpus is not allowed",
        "service a: annotations is not allowed",
        "service a: logging: driver syslog is not allowed on Bay: only json-file, local can be used",
        "service b: runtime is not allowed",
        "service b: deploy.resources.reservations.devices is not allowed",
        "network lan: driver macvlan is not allowed on Bay: only bridge can be used",
        "network back: driver_opts is not allowed",
      ])
        expect(message).toContain(part);
    },
  );

  // Tried on Docker: `./d` and `./d/x` both mounted, the container swaps
  // `/d/x` for a link to `/`, and its next start mounts the host's root.
  it.skipIf(!hasCompose)(
    "refuses a mount inside another one, across services and for a config file",
    async () => {
      mkdirSync(join(dir, "d/x"), { recursive: true });
      mkdirSync(join(dir, "dd"), { recursive: true });
      writeFileSync(join(dir, "d/conf"), "");
      const compose = (lines: string[]) =>
        writeFileSync(join(dir, "compose.yaml"), lines.join("\n"));
      compose([
        "services:",
        "  a: {image: busybox, volumes: ['./d:/d']}",
        "  b: {image: busybox, volumes: ['./d/x:/host', './dd:/dd'], configs: [c]}",
        "configs:",
        "  c: {file: ./d/conf}",
      ]);
      const nested = await LoadedStack.load(dir, "acme-production", {});
      const message = await failure(() => nested.validate());
      expect(message).toContain(
        "service b: bind mount ./d/x is inside ./d, which is mounted too",
      );
      expect(message).toContain("config c: file ./d/conf is inside ./d");
      expect(message).not.toContain("./dd is");

      compose([
        "services:",
        "  a: {image: busybox, volumes: ['./d:/d', './d:/again', './dd:/dd']}",
      ]);
      const beside = await LoadedStack.load(dir, "acme-production", {});
      expect(() => beside.validate()).not.toThrow();
    },
  );

  it.skipIf(!hasCompose)(
    "refuses a path a container turned into a link out of the bundle",
    async () => {
      symlinkSync("/etc/hosts", join(dir, "app.env"));
      symlinkSync("/etc", join(dir, "conf"));
      writeFileSync(
        join(dir, "compose.yaml"),
        "services:\n  a: {image: busybox, env_file: ./app.env}\n",
      );
      expect(
        await failure(() => LoadedStack.load(dir, "acme-production", {})),
      ).toContain("env_file ./app.env is a link to a path outside the bundle");
      writeFileSync(
        join(dir, "compose.yaml"),
        "services:\n  a: {image: busybox, volumes: ['./conf:/conf']}\n",
      );
      const loaded = await LoadedStack.load(dir, "acme-production", {});
      expect(await failure(() => loaded.validate())).toContain(
        "bind mount ./conf is a link to a path outside the bundle",
      );
    },
  );

  it.skipIf(!hasCompose)(
    "refuses the keys that give root on the host: the API socket, a privileged hook, a provider",
    async () => {
      writeFileSync(
        join(dir, "compose.yaml"),
        [
          "services:",
          "  a:",
          "    image: busybox",
          "    use_api_socket: true",
          "  b:",
          "    image: busybox",
          "    post_start:",
          "      - command: [id]",
          "      - command: [id]",
          "        privileged: true",
          "  c:",
          "    image: busybox",
          "    pre_stop:",
          "      - command: [id]",
          "        privileged: true",
          "  d:",
          "    image: busybox",
          "    provider: { type: model }",
          "  e:",
          "    image: busybox",
          "    external_links: [other-production-db-1]",
          "  fine:",
          "    image: busybox",
          "    post_start:",
          "      - command: [id]",
          "        privileged: false",
          "        user: root",
          "        working_dir: /",
          "        environment: [A=1]",
          "    pre_stop:",
          "      - command: [id]",
        ].join("\n"),
      );
      const loaded = await LoadedStack.load(dir, "acme-production", {});
      const message = await failure(() => loaded.validate());
      for (const part of [
        "service a: use_api_socket is not allowed",
        "service b: post_start: privileged is not allowed",
        "service c: pre_stop: privileged is not allowed",
        "service d: provider is not allowed",
        "service e: external_links is not allowed",
      ])
        expect(message).toContain(part);
      expect(message).not.toContain("service fine");
    },
  );

  it("refuses a service key it does not know, whether Compose keeps it or folds it", async () => {
    const loaded = new LoadedStack(dir, "acme-production", {});
    loaded.services = ["a", "b", "c"];
    loaded.model = {
      services: {
        a: { image: "busybox", host_root: true, "x-note": "kept" },
        b: { image: "busybox", post_start: [{ command: ["id"], raw: true }] },
        c: { image: "busybox" },
      },
    };
    loaded.writtenKeys = { c: ["image", "folded_away", "x-lore"] };
    const message = await failure(() => loaded.validate());
    expect(message.split("\n").slice(1)).toEqual([
      "  service a: host_root is not allowed: Bay does not know this key",
      "  service b: post_start: raw is not allowed: Bay does not know this key",
      "  service c: folded_away is not allowed: Bay does not know this key",
    ]);
  });

  it.skipIf(!hasCompose)(
    "accepts the keys an ordinary stack uses",
    async () => {
      writeFileSync(join(dir, "app.labels"), "team=acme\n");
      writeFileSync(
        join(dir, "compose.yaml"),
        [
          "services:",
          "  web:",
          "    x-lore: { app: acme, routes: ['@'], replicas: 2 }",
          "    environment: { DATABASE_URL: 'postgres://acme@db/acme' }",
          "    volumes: ['data:/data']",
          "  db:",
          "    image: postgres:17",
          "    command: [postgres, -c, max_connections=50]",
          "    entrypoint: [docker-entrypoint.sh]",
          "    restart: unless-stopped",
          "    init: true",
          "    pull_policy: always",
          "    user: postgres",
          "    working_dir: /",
          "    label_file: ./app.labels",
          "    cap_drop: [ALL]",
          "    privileged: false",
          "    read_only: true",
          "    tmpfs: [/tmp]",
          "    shm_size: 128m",
          "    mem_limit: 512m",
          "    cpus: 1",
          "    pids_limit: 200",
          "    ulimits: { nofile: 1024 }",
          "    stop_grace_period: 30s",
          "    stop_signal: SIGINT",
          "    logging: { driver: json-file, options: { max-size: 10m } }",
          "    deploy: { restart_policy: { condition: any } }",
          "    expose: ['5432']",
          "    ports: ['5432:5432']",
          "    volumes: ['data:/var/lib/postgresql/data']",
          "    healthcheck: { test: [CMD, pg_isready], interval: 5s }",
          "    depends_on: { redis: { condition: service_healthy } }",
          "    networks: [default]",
          "  redis:",
          "    extends: { service: base }",
          "    image: redis:7",
          "  base:",
          "    image: redis:7",
          "    healthcheck: { test: [CMD, redis-cli, ping] }",
          "volumes:",
          "  data:",
        ].join("\n"),
      );
      const loaded = await LoadedStack.load(dir, "acme-production", {});
      expect(() => loaded.validate()).not.toThrow();
      expect(loaded.serviceDefs.db?.labels).toEqual({ team: "acme" });
    },
  );

  it.skipIf(!hasCompose)(
    "accepts only the namespaces that stay inside the stack (#Q6403)",
    async () => {
      const problems = async (key: string, value: string) => {
        writeFileSync(
          join(dir, "compose.yaml"),
          [
            "services:",
            "  a:",
            "    image: busybox",
            `    ${key}: ${value}`,
            "  b:",
            "    image: busybox",
          ].join("\n"),
        );
        const loaded = await LoadedStack.load(dir, "acme-production", {});
        try {
          loaded.validate();
          return "";
        } catch (error) {
          return (error as Error).message;
        }
      };
      const refused = [
        ["network_mode", "lore-production_default"],
        ["network_mode", "bridge"],
        ["network_mode", "default"],
        ["network_mode", "host"],
        ["network_mode", "container:other"],
        ["ipc", "host"],
        ["ipc", "container:other"],
        ["pid", "host"],
        ["pid", "container:other"],
        ["userns_mode", "host"],
        ["uts", "host"],
        ["cgroup", "host"],
      ];
      const accepted = [
        ["network_mode", "none"],
        ["network_mode", "service:b"],
        ["ipc", "none"],
        ["ipc", "private"],
        ["ipc", "shareable"],
        ["ipc", "service:b"],
        ["pid", "service:b"],
        ["cgroup", "private"],
      ];
      for (const [key, value] of refused)
        expect(await problems(key!, value!)).toContain(
          `service a: ${key}: ${value} is not allowed`,
        );
      for (const [key, value] of accepted)
        expect(await problems(key!, value!)).toBe("");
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
        "include:\n  - other.yaml\nservices:\n  a:\n    image: busybox\n    env_file: ../secrets.env\n    label_file: ../secrets.labels\n",
      );
      const message = await failure(() => LoadedStack.load(dir, "p", {}));
      expect(message).toContain("include is not allowed");
      expect(message).toContain(
        "env_file ../secrets.env is outside the bundle",
      );
      expect(message).toContain(
        "label_file ../secrets.labels is outside the bundle",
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
      ContainerSpecBuilder.stackAppEnv(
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

describe("registry logins", () => {
  // Docker reads the header as padded base64url and drops, without an error,
  // a login it cannot decode (#Q6628).
  it.each([0, 1, 2])(
    "are padded base64url when the JSON is %i bytes past a multiple of 3",
    async (remainder) => {
      const alepha = Alepha.create();
      await alepha.inject(StateStore).load(join(dir, "state.json"));
      const stacks = alepha.inject(Stacks);
      stacks.use(join(dir, "data"));
      stacks.setVars("shop", "production", { A: "1" });

      const host = "registry.example.app";
      // "???>>>~~~" encodes to both characters base64url replaces.
      const login = { username: "bay", password: "???>>>~~~" };
      const size = () =>
        Buffer.byteLength(JSON.stringify({ ...login, serveraddress: host }));
      while (size() % 3 !== remainder) login.password += "x";
      stacks.setRegistries("shop", "production", [{ host, ...login }]);

      const header = stacks.registryAuth(
        "shop",
        "production",
        `${host}/shop:1.0.0`,
      )!;
      expect(header.length % 4).toBe(0);
      expect(header).toMatch(/^[A-Za-z0-9_-]+={0,2}$/);
      expect(header).toMatch(/[_-]/);
      expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
        ...login,
        serveraddress: host,
      });
    },
  );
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

  it("opens a port once when two syncs overlap, so none outlives stop", async () => {
    const upstream = await echo();
    const forwarder = new TcpForwarder();
    forwarder.hostname = "127.0.0.1";
    const port = await freePort();
    const forwards = new Map([
      [port, { target: (upstream.address() as { port: number }).port }],
    ]);
    try {
      const failed = await Promise.all([
        forwarder.sync(forwards),
        forwarder.sync(forwards),
      ]);
      expect(failed.map((f) => f.size)).toEqual([0, 0]);
      forwarder.stop();
      const outcome = await new Promise<string>((resolve) => {
        const s = connectTcp(port, "127.0.0.1", () => {
          resolve("open");
          s.destroy();
        });
        s.on("error", (e) => resolve((e as NodeJS.ErrnoException).code!));
      });
      expect(outcome).toBe("ECONNREFUSED");
    } finally {
      forwarder.stop();
      upstream.close();
    }
  });

  it("never opens a stack's TCP port on a port Bay's proxy or its Caddy holds", async () => {
    const alepha = Alepha.create();
    const free = await freePort();
    const proxy = await freePort();
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        apps: {
          enabled: true,
          proxy: { port: proxy },
          ingress: { mode: "caddy" },
        },
      }),
    );
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(cfgPath);
    const state = alepha.inject(StateStore);
    await state.load(join(dir, "state.json"));
    await state.update((s) => {
      s.stacks["crm/production"] = stackEnvRecordSchema.parse({
        stack: "crm",
        env: "production",
        tcp: { [free]: 1, [proxy]: 1, 80: 1, 443: 1 },
      });
    });
    const sync = alepha.inject(StackTcpSync);
    try {
      await sync.sync();
      expect(sync.tcp.ports()).toEqual([free]);
    } finally {
      sync.tcp.stop();
    }
  });

  it("ends the connections it forwards on stop, so a long-lived client does not keep the Bay alive", async () => {
    const upstream = await echo();
    const forwarder = new TcpForwarder();
    forwarder.hostname = "127.0.0.1";
    const port = await freePort();
    try {
      await forwarder.sync(
        new Map([
          [port, { target: (upstream.address() as { port: number }).port }],
        ]),
      );
      const client = await new Promise<ReturnType<typeof connectTcp>>(
        (resolve, reject) => {
          const s = connectTcp(port, "127.0.0.1", () => s.write("ping"));
          s.once("data", () => resolve(s));
          s.on("error", reject);
        },
      );
      const closed = new Promise<void>((r) => client.once("close", () => r()));
      forwarder.stop();
      const outcome = await Promise.race([
        closed.then(() => "closed"),
        Bun.sleep(2000).then(() => "still open"),
      ]);
      expect(outcome).toBe("closed");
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
    expect(StackBackups.parseDumpKey(prefix, oldUntagged)?.tag).toBeUndefined();
    expect(StackBackups.parseDumpKey(prefix, newPreDeploy)?.tag).toBe(
      "pre-deploy",
    );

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
    alepha.inject(ServiceDumpRegistry).register({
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
    });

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

  it("restore-tests postgres dumps in a throwaway --network none container using the live image ID without touching the live container (#Q5436)", async () => {
    const { createHash, createHmac } = await import("node:crypto");
    const { gzipSync } = await import("node:zlib");
    const { Database } = await import("bun:sqlite");

    // Verify createBody produces HostConfig.NetworkMode="none" with NO NetworkingConfig.
    const body = DockerClient.createBody({
      key: "bay-restore-test-1",
      image: "sha256:deadbeef",
      env: {
        POSTGRES_USER: "lore",
        POSTGRES_DB: "lore",
        POSTGRES_PASSWORD: "pw",
      },
      mounts: [],
      noNetwork: true,
      noRestart: true,
      extraLabels: { [DockerClient.RESTORE_TEST_LABEL]: "1" },
    });
    expect(body.HostConfig.NetworkMode).toBe("none");
    expect(body.HostConfig.RestartPolicy).toEqual({ Name: "no" });
    expect(body.HostConfig.Mounts).toEqual([]);
    expect(body.NetworkingConfig).toBeUndefined();
    expect(body.ExposedPorts).toBeUndefined();
    expect(body.Labels[DockerClient.RESTORE_TEST_LABEL]).toBe("1");

    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(join(dir, "config.json"));
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const target = new DirTarget(join(dir, "backups-verify"));
    alepha.inject(Backups).targetOverride = target;
    const stacks = alepha.inject(Stacks);
    stacks.use(join(dir, "data"));
    const store = alepha.inject(AppStore);
    const stackBackups = alepha.inject(StackBackups);

    await store.upsert({
      name: "lore.db",
      env: "next",
      domains: [],
      release: "revision 4",
      port: 5432,
      runtime: "image",
      image: "postgres@sha256:abc",
      static: false,
      stack: "lore",
      service: "db",
      serviceKind: "service",
      stackBackup: { postgres: { user: "lore", db: "lore" } },
    });

    // Write a validly signed dump to target.
    const dumpBytes = Buffer.from("PGDMP-fake-custom-dump");
    const key = "stacks/lore-next/db/2026-12-18T00-00-00.000Z.dump.gz";
    await target.put(key, gzipSync(dumpBytes));
    const manifestBody = {
      stack: "lore",
      env: "next",
      service: "db",
      kind: "postgres" as const,
      at: "2026-12-18T00:00:00.000Z",
      bytes: dumpBytes.length,
      sha256: createHash("sha256").update(dumpBytes).digest("hex"),
      excludes: [],
    };
    const sig = createHmac("sha256", target.signingKey)
      .update(
        JSON.stringify([
          manifestBody.stack,
          manifestBody.env,
          manifestBody.service,
          manifestBody.kind,
          manifestBody.at,
          manifestBody.bytes,
          manifestBody.sha256,
          manifestBody.excludes,
        ]),
      )
      .digest("hex");
    await target.put(
      `${key}.json`,
      JSON.stringify({ ...manifestBody, signature: sig }),
    );

    const created: Array<{ name: string; spec: any }> = [];
    const removed: string[] = [];
    const execContainers: string[] = [];
    const execArgs: Array<{
      container: string;
      argv: string[];
      env?: Record<string, string>;
    }> = [];
    const liveName = "bay-lore.db-next";

    const dockerStub = {
      inspect: async (name: string) => {
        expect(name).toBe(liveName);
        return { Image: "sha256:live-postgres-17-image-id" };
      },
      create: async (name: string, spec: any) => {
        created.push({ name, spec });
      },
      removeContainer: async (
        name: string,
        options?: { volumes?: boolean },
      ) => {
        // Postgres declares a volume: without this each test leaves a copy of
        // the database on the disk (#Q6662).
        expect(options).toEqual({ volumes: true });
        removed.push(name);
      },
      listByLabel: async (label: string) => {
        expect(label).toBe(`${DockerClient.RESTORE_TEST_LABEL}=1`);
        return ["stale-test-1", "stale-test-2"];
      },
    };
    (stackBackups as any).supervisor = { docker: dockerStub };
    (stackBackups as any).exec = async (
      container: string,
      argv: string[],
      io: { stdin?: string; env?: Record<string, string> } = {},
    ) => {
      execContainers.push(container);
      execArgs.push({ container, argv, env: io.env });
    };
    (stackBackups as any).execCapture = async (
      container: string,
      argv: string[],
      io: { env?: Record<string, string> } = {},
    ) => {
      execContainers.push(container);
      execArgs.push({ container, argv, env: io.env });
      return "42|18|95|12\n";
    };

    const result = await stackBackups.verify("lore", "next", "db");
    expect(result.ok).toBe(true);
    expect(result.key).toBe(key);
    expect(result.counts).toEqual({
      tables: 42,
      foreignKeys: 18,
      indexes: 95,
      sequences: 12,
    });

    // Live container was NEVER executed in, NEVER removed, and NO volumes/networks shared.
    expect(execContainers.every((c) => c !== liveName)).toBe(true);
    expect(created.length).toBe(1);
    expect(created[0]!.spec.image).toBe("sha256:live-postgres-17-image-id");
    expect(created[0]!.spec.noNetwork).toBe(true);
    expect(created[0]!.spec.noRestart).toBe(true);
    expect(created[0]!.spec.mounts).toEqual([]);
    expect(created[0]!.spec.extraLabels).toEqual({
      [DockerClient.RESTORE_TEST_LABEL]: "1",
    });
    expect(created[0]!.spec.env.POSTGRES_USER).toBe("lore");
    expect(created[0]!.spec.env.POSTGRES_DB).toBe("lore");
    expect(
      created[0]!.spec.env.POSTGRES_PASSWORD.length,
    ).toBeGreaterThanOrEqual(16);
    // PGPASSWORD passed on pg_restore and psql execs; pg_isready probes TCP 127.0.0.1.
    const pgReadyCall = execArgs.find((c) => c.argv[0] === "pg_isready")!;
    expect(pgReadyCall.argv).toContain("-h");
    expect(pgReadyCall.argv).toContain("127.0.0.1");
    const pgRestoreCall = execArgs.find((c) => c.argv[0] === "pg_restore")!;
    expect(pgRestoreCall.env?.PGPASSWORD).toBe(
      created[0]!.spec.env.POSTGRES_PASSWORD,
    );
    expect(pgRestoreCall.argv).toContain("--single-transaction");
    // Throwaway container cleaned up.
    expect(removed).toEqual([created[0]!.name]);

    // Stored on member record and surfaced in summary().
    const rec = store.get("lore.db/next")!;
    expect(rec.backup?.lastVerify).toMatchObject({
      key,
      ok: true,
      counts: { tables: 42, foreignKeys: 18, indexes: 95, sequences: 12 },
    });
    expect(
      (await stackBackups.summary("lore", "next", "db")).lastVerify?.ok,
    ).toBe(true);

    // Startup sweep removes leftover restore-test containers.
    removed.length = 0;
    expect(await stackBackups.sweepRestoreTests()).toBe(2);
    expect(removed).toEqual(["stale-test-1", "stale-test-2"]);

    // Failure during docker.create/start still cleans up the throwaway container.
    removed.length = 0;
    const origCreate = dockerStub.create;
    dockerStub.create = async () => {
      throw new Error("start failed");
    };
    expect(
      await failure(() => stackBackups.verify("lore", "next", "db")),
    ).toContain("start failed");
    expect(removed.length).toBe(1);
    dockerStub.create = origCreate;

    // Failure during pg_restore still removes throwaway container and records lastVerify.ok = false.
    removed.length = 0;
    (stackBackups as any).exec = async (_c: string, argv: string[]) => {
      if (argv[0] === "pg_restore") throw new Error("constraint violation");
    };
    expect(
      await failure(() => stackBackups.verify("lore", "next", "db")),
    ).toContain("constraint violation");
    expect(removed.length).toBe(1);
    expect(store.get("lore.db/next")!.backup?.lastVerify).toMatchObject({
      key,
      ok: false,
      error: "constraint violation",
    });

    // Manifest signature failure (ControlRefusal) also records lastVerify.ok = false (no silent loop).
    await target.put(
      `${key}.json`,
      JSON.stringify({ ...manifestBody, signature: "00".repeat(32) }),
    );
    expect(
      await failure(() => stackBackups.verify("lore", "next", "db")),
    ).toContain("not signed with this target's key");
    expect(store.get("lore.db/next")!.backup?.lastVerify).toMatchObject({
      key,
      ok: false,
    });
    expect(store.get("lore.db/next")!.backup?.lastVerify?.error).toContain(
      "not signed with this target's key",
    );

    // SQLite verify runs PRAGMA integrity_check with zero Docker calls.
    await store.upsert({
      name: "lore.lite",
      env: "next",
      domains: [],
      release: "revision 4",
      port: 0,
      runtime: "image",
      image: "app@sha256:abc",
      static: false,
      stack: "lore",
      service: "lite",
      serviceKind: "service",
      stackBackup: { sqlite: "/data/app.db" },
    });
    const sqPath = join(dir, "test.db");
    const db = new Database(sqPath, { create: true });
    db.run(
      "CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items VALUES (1);",
    );
    db.close(true);
    const sqBytes = readFileSync(sqPath);
    const sqKey = "stacks/lore-next/lite/2026-12-18T00-00-00.000Z.dump.gz";
    await target.put(sqKey, gzipSync(sqBytes));
    const sqManifest = {
      stack: "lore",
      env: "next",
      service: "lite",
      kind: "sqlite" as const,
      at: "2026-12-18T00:00:00.000Z",
      bytes: sqBytes.length,
      sha256: createHash("sha256").update(sqBytes).digest("hex"),
      excludes: [],
    };
    const sqSig = createHmac("sha256", target.signingKey)
      .update(
        JSON.stringify([
          sqManifest.stack,
          sqManifest.env,
          sqManifest.service,
          sqManifest.kind,
          sqManifest.at,
          sqManifest.bytes,
          sqManifest.sha256,
          sqManifest.excludes,
        ]),
      )
      .digest("hex");
    await target.put(
      `${sqKey}.json`,
      JSON.stringify({ ...sqManifest, signature: sqSig }),
    );
    const sqRes = await stackBackups.verify("lore", "next", "lite");
    expect(sqRes.ok).toBe(true);
    expect(sqRes.counts).toEqual({ tables: 1 });
  });

  it("schedules stack verify in Backups.tick and skips command hooks without restore (#Q5436)", async () => {
    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({ apps: { enabled: true, backup: { enabled: true } } }),
    );
    await config.load(cfgPath);
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const backups = alepha.inject(Backups);
    backups.targetOverride = new DirTarget(join(dir, "backups-tick-verify"));
    const store = alepha.inject(AppStore);

    const now = new Date("2026-12-18T04:00:00.000Z");
    const recent = new Date("2026-12-18T03:30:00.000Z").toISOString();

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
      backup: {
        operator: { schedule: { every: "1h" }, verify: "24h" },
        last: {
          at: recent,
          key: "k1",
          trigger: "schedule",
          rawBytes: 10,
          storedBytes: 5,
          durationMs: 1,
          databases: [],
        },
      },
    });
    await store.upsert({
      name: "lore.cmd",
      env: "next",
      domains: [],
      release: "revision 1",
      port: 0,
      runtime: "image",
      image: "busybox@sha256:abc",
      static: false,
      stack: "lore",
      service: "cmd",
      serviceKind: "service",
      stackBackup: { command: "echo hi" }, // no restore -> must be skipped in tick!
      backup: {
        operator: { schedule: { every: "1h" }, verify: "24h" },
        last: {
          at: recent,
          key: "k2",
          trigger: "schedule",
          rawBytes: 10,
          storedBytes: 5,
          durationMs: 1,
          databases: [],
        },
      },
    });

    const verified: string[] = [];
    alepha.inject(ServiceDumpRegistry).register({
      backup: async () => ({}),
      list: async () => [],
      restore: async () => ({}),
      verify: async (_s, _e, service) => {
        verified.push(service);
        return { ok: true };
      },
      isStopped: () => false,
    });

    await backups.tick(now);
    expect(verified).toEqual(["db"]);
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
    expect((noTargetErr as { data?: { status?: number } }).data?.status).toBe(
      412,
    );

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
