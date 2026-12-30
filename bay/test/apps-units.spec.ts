import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { Alepha } from "alepha";

import { AppDeployer } from "../src/apps/AppDeployer.ts";
import { AppLogReader } from "../src/apps/AppLogReader.ts";
import { Apps } from "../src/apps/Apps.ts";
import { AppsDoctorChecks } from "../src/apps/AppsDoctorChecks.ts";
import { AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { ContainerSpecBuilder } from "../src/apps/ContainerSpecBuilder.ts";
import { DockerClient } from "../src/apps/DockerClient.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { BayDoctor } from "../src/core/BayDoctor.ts";
import {
  checkAppSecret,
  loadEnvFile,
  parseAssignments,
  quoteEnvValue,
  refuseBayOwned,
  unquoteEnvValue,
  writeEnvFile,
} from "../src/helpers/appEnv.ts";
import { loadManifest } from "../src/helpers/manifest.ts";
import { selectRuntime } from "../src/helpers/runtimeImages.ts";
import { MAX_META_BYTES, untar } from "../src/helpers/untar.ts";
import {
  gzipTar,
  serverArtifact,
  tarball,
  zstdTar,
} from "./fixtures/tarball.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bay-apps-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const archive = (bytes: Buffer, name = "a.tar.zst") => {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
};

const failure = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a failure");
};

describe("untar", () => {
  it("extracts zstd and gzip archives, a pax long name, and resets modes", async () => {
    const long = `deep/${"x".repeat(120)}.js`;
    const out = join(dir, "out");
    await untar(
      archive(
        zstdTar([
          { name: "a/", type: "5" },
          { name: "a/b.txt", data: "hi", mode: 0o4755 },
          { name: long, data: "long" },
        ]),
      ),
      out,
    );
    expect(readFileSync(join(out, "a/b.txt"), "utf8")).toBe("hi");
    expect(statSync(join(out, "a/b.txt")).mode & 0o7000).toBe(0);
    expect(readFileSync(join(out, long), "utf8")).toBe("long");
    const out2 = join(dir, "out2");
    await untar(
      archive(gzipTar([{ name: "c.txt", data: "gz" }]), "b.tar.gz"),
      out2,
    );
    expect(readFileSync(join(out2, "c.txt"), "utf8")).toBe("gz");
  });

  it("refuses escapes, links, oversize entries and unknown compression", async () => {
    expect(
      await failure(() =>
        untar(
          archive(zstdTar([{ name: "../evil", data: "x" }])),
          join(dir, "o1"),
        ),
      ),
    ).toContain("escapes");
    expect(
      await failure(() =>
        untar(
          archive(zstdTar([{ name: "/etc/evil", data: "x" }])),
          join(dir, "o2"),
        ),
      ),
    ).toContain("escapes");
    expect(
      await failure(() =>
        untar(archive(zstdTar([{ name: "link", type: "2" }])), join(dir, "o3")),
      ),
    ).toContain("unsupported type");
    expect(
      await failure(() =>
        untar(
          archive(zstdTar([{ name: "big", data: "123456" }])),
          join(dir, "o4"),
          4,
        ),
      ),
    ).toContain("over the 4 limit");
    expect(
      await failure(() =>
        untar(archive(tarball([{ name: "a", data: "x" }])), join(dir, "o5")),
      ),
    ).toContain("neither a gzip nor a zstd");
    expect(existsSync(join(dir, "evil"))).toBe(false);
  });

  it("enforces maxTotal, caps PAX/GNU metadata, and handles malformed PAX/sizes (#Q5447)", async () => {
    // maxTotal across multiple small files
    expect(
      await failure(() =>
        untar(
          archive(
            zstdTar([
              { name: "a.txt", data: "12345" },
              { name: "b.txt", data: "67890" },
            ]),
          ),
          join(dir, "tot"),
          100,
          8,
        ),
      ),
    ).toContain("exceeds the 8 byte limit");

    // Oversized PAX metadata entry (> MAX_META_BYTES)
    const rawHeader = (
      name: string,
      sizeField: string | Buffer,
      type: string,
    ) => {
      const h = Buffer.alloc(512);
      h.write(name, 0, "utf8");
      h.write("0000644\0", 100);
      h.write("0000000\0", 108);
      h.write("0000000\0", 116);
      if (typeof sizeField === "string") h.write(sizeField, 124);
      else sizeField.copy(h, 124);
      h.write("00000000000\0", 136);
      h.fill(0x20, 148, 156);
      h[156] = type.charCodeAt(0);
      h.write("ustar\0", 257);
      h.write("00", 263);
      let sum = 0;
      for (const b of h) sum += b;
      h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
      return h;
    };

    const bigPaxSize =
      (MAX_META_BYTES + 1).toString(8).padStart(11, "0") + "\0";
    const bigPaxTar = Buffer.concat([
      rawHeader("pax", bigPaxSize, "x"),
      Buffer.alloc(1024),
    ]);
    expect(
      await failure(() =>
        untar(archive(gzipSync(bigPaxTar), "bigpax.tar.gz"), join(dir, "pax1")),
      ),
    ).toContain("metadata entry");

    // Malformed negative PAX record length must not infinite-loop
    const badPaxBody = Buffer.from("-5 path=foo\n");
    const badPaxPad = Buffer.alloc((512 - (badPaxBody.length % 512)) % 512);
    const badPaxTar = Buffer.concat([
      rawHeader(
        "pax",
        badPaxBody.length.toString(8).padStart(11, "0") + "\0",
        "x",
      ),
      badPaxBody,
      badPaxPad,
      rawHeader("ok.txt", "00000000002\0", "0"),
      Buffer.concat([Buffer.from("ok"), Buffer.alloc(510)]),
      Buffer.alloc(1024),
    ]);
    const outBadPax = join(dir, "badpax");
    await untar(archive(gzipSync(badPaxTar), "badpax.tar.gz"), outBadPax);
    expect(readFileSync(join(outBadPax, "ok.txt"), "utf8")).toBe("ok");

    // Invalid (NaN) octal size rejected before opening any file descriptor
    const nanSizeTar = Buffer.concat([
      rawHeader("bad.txt", "notanumber!\0", "0"),
      Buffer.alloc(1024),
    ]);
    expect(
      await failure(() =>
        untar(
          archive(gzipSync(nanSizeTar), "nansize.tar.gz"),
          join(dir, "nan"),
        ),
      ),
    ).toContain("invalid size");

    // Negative GNU base-256 size rejected
    const negSize = Buffer.alloc(12, 0xff);
    const negSizeTar = Buffer.concat([
      rawHeader("neg.txt", negSize, "0"),
      Buffer.alloc(1024),
    ]);
    expect(
      await failure(() =>
        untar(
          archive(gzipSync(negSizeTar), "negsize.tar.gz"),
          join(dir, "neg"),
        ),
      ),
    ).toContain("negative size");
  });
});

describe("AppStore.ensureUid & AppSupervisor.cancelAllWatches (#Q5447)", () => {
  it("allocates distinct UIDs atomically under concurrency and waits for persistence", async () => {
    const alepha = Alepha.create();
    const state = alepha.inject(StateStore);
    const statePath = join(dir, "state.json");
    await state.load(statePath);
    const store = alepha.inject(AppStore);
    await store.upsert({
      name: "a",
      env: "prod",
      domains: [],
      release: "r1",
      port: 3000,
      runtime: "node",
      static: false,
    });
    await store.upsert({
      name: "b",
      env: "prod",
      domains: [],
      release: "r1",
      port: 3001,
      runtime: "node",
      static: false,
    });
    const [u1, u2, u3] = await Promise.all([
      store.ensureUid("a/prod"),
      store.ensureUid("a/prod"),
      store.ensureUid("b/prod"),
    ]);
    expect(u1).toBe(u2);
    expect(u1).not.toBe(u3);
    const onDisk = JSON.parse(readFileSync(statePath, "utf8"));
    expect(onDisk.apps["a/prod"].uid).toBe(u1);
    expect(onDisk.apps["b/prod"].uid).toBe(u3);
  });

  it("aborts rollback watch sleep immediately on cancelAllWatches", async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state-watch.json"));
    const supervisor = alepha.inject(AppSupervisor);
    supervisor.rollbackWindowMillis = 60_000;
    supervisor.rollbackIntervalMillis = 60_000;
    const watch = supervisor.watchAndRollback(
      {
        name: "api",
        env: "prod",
        domains: [],
        release: "r2",
        port: 3000,
        runtime: "node",
        static: false,
      },
      "r1",
    );
    const started = Date.now();
    await Bun.sleep(20);
    supervisor.cancelAllWatches();
    expect(await watch).toBe("cancelled");
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("manifest", () => {
  const release = (manifest: unknown) => {
    const path = join(dir, "rel");
    rmSync(path, { recursive: true, force: true });
    Bun.spawnSync(["mkdir", "-p", path]);
    writeFileSync(join(path, "manifest.json"), JSON.stringify(manifest));
    return path;
  };

  it("picks the first runnable slice, or the one named", () => {
    const path = release({
      project: "acme",
      runtimes: [
        { runtime: "static" },
        { runtime: "bun", runtimeVersion: "1", entry: "server/index.js" },
      ],
      resources: { hasDatabase: true },
    });
    expect(loadManifest(path)).toMatchObject({
      name: "acme",
      runtime: "bun",
      runtimeVersion: "1",
      resources: { database: true },
    });
    expect(() => loadManifest(path, "static")).toThrow("cannot use a database");
    expect(() => loadManifest(path, "node")).toThrow('no "node" slice');
  });

  it("refuses workerd, an exact version, an entry outside the release, and a missing manifest", () => {
    expect(() =>
      loadManifest(
        release({ project: "a", runtimes: [{ runtime: "workerd" }] }),
      ),
    ).toThrow("Cloudflare Workers");
    expect(() =>
      loadManifest(
        release({
          project: "a",
          runtimes: [
            { runtime: "node", runtimeVersion: "22.1.0", entry: "a.js" },
          ],
        }),
      ),
    ).toThrow('declare a major (e.g. "22")');
    expect(() =>
      loadManifest(
        release({
          project: "a",
          runtimes: [{ runtime: "node", entry: "../a.js" }],
        }),
      ),
    ).toThrow("outside the release");
    expect(() => loadManifest(join(dir, "nothing"))).toThrow(
      "not an `alepha pack` artifact",
    );
  });
});

describe("app env", () => {
  it("round-trips values through the .env file, 0600", () => {
    const path = join(dir, ".env");
    const env = { A: 'quote " back \\ line\nend', B: "plain", EMPTY: "" };
    writeEnvFile(path, env);
    expect(loadEnvFile(path)).toEqual(env);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(unquoteEnvValue(quoteEnvValue("a\tb"))).toBe("a\tb");
  });

  it("parses assignments and refuses Bay-owned keys and bad secrets", () => {
    expect(parseAssignments("# c\nA=1\nB='two'\n\nC=\"3\"")).toEqual({
      A: "1",
      B: "two",
      C: "3",
    });
    expect(() => parseAssignments("A=1\nA=2")).toThrow("assigned twice");
    expect(() => parseAssignments("1A=1")).toThrow("not a usable");
    expect(() => refuseBayOwned({ SERVER_PORT: "1", APP_SECRET: "x" })).toThrow(
      "APP_SECRET, SERVER_PORT are managed by Bay",
    );
    expect(() => checkAppSecret("a b")).toThrow("space");
    expect(() => checkAppSecret("x".repeat(4097))).toThrow("4096");
    checkAppSecret("a".repeat(64));
  });
});

describe("container definition", () => {
  const spec = {
    key: "acme/production",
    image: "node:22-slim@sha256:abc",
    cmd: ["node", "server/index.js"],
    env: { B: "2", A: "1" },
    workDir: "/app",
    mounts: [{ source: "/srv/rel", target: "/app", readOnly: true }],
    port: 4000,
    hostPort: 4100,
    memoryBytes: 512 * 1024 * 1024,
    pidsLimit: 256,
    nanoCpus: ContainerSpecBuilder.nanoCpusFor(4),
    user: "61000:61000",
    readOnlyRootfs: true,
    dropCapabilities: true,
  };

  it("is hardened and publishes on loopback only", () => {
    const body = DockerClient.createBody(spec);
    expect(body.Env).toEqual(["A=1", "B=2"]);
    expect(body.HostConfig).toMatchObject({
      CapDrop: ["ALL"],
      ReadonlyRootfs: true,
      SecurityOpt: ["no-new-privileges:true"],
      RestartPolicy: { Name: "always" },
      Init: true,
      PidsLimit: 256,
      NanoCpus: 2e9,
      PortBindings: { "4000/tcp": [{ HostIp: "127.0.0.1", HostPort: "4100" }] },
    });
    expect(body.HostConfig.Mounts[0]).toMatchObject({
      Source: "/srv/rel",
      ReadOnly: true,
    });
    expect(ContainerSpecBuilder.nanoCpusFor(1)).toBe(1e9);
    expect(DockerClient.containerName("acme/production")).toBe(
      "bay-acme-production",
    );
  });

  it("hashes the same definition the same way, whatever the key order", () => {
    expect(DockerClient.specHash(spec)).toBe(
      DockerClient.specHash({ ...spec, env: { A: "1", B: "2" } }),
    );
    expect(DockerClient.specHash(spec)).not.toBe(
      DockerClient.specHash({ ...spec, memoryBytes: 1024 }),
    );
  });

  it("refuses a tcp DOCKER_HOST and demultiplexes logs", () => {
    expect(() => DockerClient.dockerSocket("tcp://10.0.0.1:2375")).toThrow();
    expect(DockerClient.dockerSocket("unix:///run/d.sock")).toBe("/run/d.sock");
    const frame = (stream: number, text: string) => {
      const head = Buffer.alloc(8);
      head[0] = stream;
      head.writeUInt32BE(Buffer.byteLength(text), 4);
      return Buffer.concat([head, Buffer.from(text)]);
    };
    expect(
      DockerClient.parseDockerLogs(
        Buffer.concat([frame(1, "out\n"), frame(2, "err one\nerr two\n")]),
      ),
    ).toEqual([
      { stream: "stdout", text: "out" },
      { stream: "stderr", text: "err one" },
      { stream: "stderr", text: "err two" },
    ]);
  });

  it("parses limits and picks runtimes", () => {
    expect(ContainerSpecBuilder.parseMemory("768m")).toBe(768 * 1024 * 1024);
    expect(ContainerSpecBuilder.parseMemory("default")).toBeUndefined();
    expect(() => ContainerSpecBuilder.parseMemory("1m")).toThrow("outside");
    expect(ContainerSpecBuilder.parsePids("512")).toBe(512);
    expect(() => ContainerSpecBuilder.parsePids("10")).toThrow("64 to 32768");
    expect(selectRuntime("node", "22").ref).toContain("node:22");
    expect(selectRuntime("node", undefined).warning).toContain(
      "names no node major",
    );
    expect(() => selectRuntime("node", "18")).toThrow("supported majors");
    expect(
      selectRuntime("node", "22", { "node:22-slim": "node:22-slim@sha256:new" })
        .ref,
    ).toBe("node:22-slim@sha256:new");
  });
});

describe("container names", () => {
  it("collide when one app's candidate is another's container", () => {
    expect(AppDeployer.namesCollide("shop/prod", "shop/prod-next")).toBe(true);
    expect(AppDeployer.namesCollide("shop/prod-next", "shop/prod")).toBe(true);
    expect(AppDeployer.namesCollide("shop/prod", "shop/staging")).toBe(false);
  });
});

describe("AppDeployer", () => {
  const deployer = async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    return {
      deploy: alepha.inject(AppDeployer),
      store: alepha.inject(AppStore),
    };
  };

  it("unpacks a release, provisions its .env and points current at it", async () => {
    const { deploy, store } = await deployer();
    const root = join(dir, "data");
    const result = await deploy.run({
      root,
      artifact: archive(serverArtifact({ database: true })),
      env: "staging",
      baseDomain: "example.app",
      secrets: { API_KEY: "k" },
      appSecretCandidate: "c".repeat(64),
    });
    expect(result.app).toMatchObject({
      name: "acme",
      env: "staging",
      domains: ["acme-staging.example.app"],
      runtime: "node",
    });
    expect(result.secretSource).toBe("lore");
    expect(result.databaseCreated).toBe(true);
    const instance = join(root, "apps", "acme-staging");
    expect(readlinkSync(join(instance, "current"))).toBe(
      `releases/${result.release}`,
    );
    const env = loadEnvFile(join(instance, ".env"));
    expect(env).toMatchObject({
      API_KEY: "k",
      APP_SECRET: "c".repeat(64),
      APP_NAME: "acme-staging",
      DATABASE_URL: `sqlite://${join(instance, "data", "app.db")}`,
      SERVER_HOST: "127.0.0.1",
      NODE_ENV: "production",
    });
    expect(Number(env.SERVER_PORT)).toBe(result.app.port);
    expect(store.get("acme/staging")?.release).toBe(result.release);

    // A second deploy keeps the key, the port and the domain.
    const again = await deploy.run({
      root,
      artifact: archive(serverArtifact({}), "b.tar.zst"),
      env: "staging",
      baseDomain: "example.app",
    });
    expect(again.secretSource).toBe("kept");
    expect(again.previous).toBe(result.release);
    expect(again.app.port).toBe(result.app.port);
    expect(loadEnvFile(join(instance, ".env")).APP_SECRET).toBe("c".repeat(64));
  });

  it("rewrite STORAGE_PATH on every deploy, whatever the .env held", async () => {
    const { deploy } = await deployer();
    const root = join(dir, "data");
    const instance = join(root, "apps", "acme-staging");
    mkdirSync(instance, { recursive: true });
    // A path from another layout, outside what the container mounts.
    writeFileSync(
      join(instance, ".env"),
      'STORAGE_PATH="/opt/bay/data/apps/acme-staging/storage"\n',
    );
    await deploy.run({
      root,
      artifact: archive(serverArtifact({ bucket: true })),
      env: "staging",
      baseDomain: "example.app",
    });
    expect(loadEnvFile(join(instance, ".env")).STORAGE_PATH).toBe(
      join(instance, "storage"),
    );

    // No bucket any more: the key goes.
    await deploy.run({
      root,
      artifact: archive(serverArtifact({}), "b.tar.zst"),
      env: "staging",
      baseDomain: "example.app",
    });
    expect(loadEnvFile(join(instance, ".env")).STORAGE_PATH).toBeUndefined();
  });

  it("refuses a bad name, a claimed domain, a Bay-owned secret, and cleans up after itself", async () => {
    const { deploy } = await deployer();
    const root = join(dir, "data");
    await deploy.run({
      root,
      artifact: archive(serverArtifact({})),
      env: "production",
      domains: ["shop.example.app"],
    });
    expect(AppDeployer.subdomain("acme", "production")).toBe("acme");
    expect(
      await failure(() =>
        deploy.run({
          root,
          artifact: archive(serverArtifact({ project: "other" }), "o.tar.zst"),
          env: "production",
          domains: ["shop.example.app"],
        }),
      ),
    ).toContain("already served by acme/production");
    expect(
      await failure(() =>
        deploy.run({
          root,
          artifact: archive(serverArtifact({}), "n.tar.zst"),
          name: "Bad_Name",
          env: "production",
        }),
      ),
    ).toContain("not one Bay can use");
    expect(
      await failure(() =>
        deploy.run({
          root,
          artifact: archive(serverArtifact({}), "s.tar.zst"),
          env: "production",
          secrets: { SERVER_PORT: "1" },
        }),
      ),
    ).toContain("managed by Bay");
    const evil = archive(
      zstdTar([
        { name: "manifest.json", data: "{}" },
        { name: "../../escape", data: "x" },
      ]),
      "e.tar.zst",
    );
    expect(
      await failure(() =>
        deploy.run({ root, artifact: evil, env: "production" }),
      ),
    ).toContain("escapes");
    const leftovers = Bun.spawnSync(["ls", "-a", root]).stdout.toString();
    expect(leftovers).not.toContain(".unpack-");
    const releases = Bun.spawnSync([
      "ls",
      join(root, "apps", "acme-production", "releases"),
    ])
      .stdout.toString()
      .trim()
      .split("\n");
    expect(releases).toHaveLength(1);
    expect(
      lstatSync(
        join(root, "apps", "acme-production", "current"),
      ).isSymbolicLink(),
    ).toBe(true);
  });

  it("refuses a release whose _headers the proxy could not apply", async () => {
    const { deploy } = await deployer();
    const bad = serverArtifact({
      extra: [
        {
          name: "public/_headers",
          data: "not-a-path\n  X-Frame-Options: DENY\n",
        },
      ],
    });
    expect(
      await failure(() =>
        deploy.run({
          root: join(dir, "data"),
          artifact: archive(bad),
          env: "production",
          baseDomain: "example.app",
        }),
      ),
    ).toContain("refusing the release");
    const good = serverArtifact({
      extra: [
        {
          name: "public/_headers",
          data: "/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n",
        },
      ],
    });
    await deploy.run({
      root: join(dir, "data"),
      artifact: archive(good, "g.tar.zst"),
      env: "production",
      baseDomain: "example.app",
    });
  });

  it("prunes old releases but keeps current and the rollback target", async () => {
    const { deploy } = await deployer();
    const root = join(dir, "data");
    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push(
        await deploy.run({
          root,
          artifact: archive(serverArtifact({}), `r${i}.tar.zst`),
          env: "production",
          baseDomain: "example.app",
        }),
      );
    }
    const last = results.at(-1)!;
    const pruned = deploy.pruneReleases(root, last.app, last.previous);
    expect(pruned).toHaveLength(2);
    expect(pruned).not.toContain(last.release);
    expect(pruned).not.toContain(last.previous);
  });
});

describe("replicas", () => {
  const setup = async () => {
    const alepha = Alepha.create();
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const supervisor = alepha.inject(AppSupervisor);
    const root = join(dir, "data");
    supervisor.use(root);
    return {
      root,
      deploy: alepha.inject(AppDeployer),
      store: alepha.inject(AppStore),
      supervisor,
    };
  };

  it("are refused above 1 while Bay manages the app's SQLite, and out of range", async () => {
    const { root, deploy, supervisor } = await setup();
    expect(
      await failure(() =>
        deploy.run({
          root,
          artifact: archive(serverArtifact({ database: true })),
          env: "production",
          baseDomain: "example.app",
          replicas: 3,
        }),
      ),
    ).toContain(
      "acme/production cannot run 3 replicas: Bay manages its SQLite database",
    );
    for (const bad of [0, 33, 2.5])
      expect(
        await failure(() =>
          deploy.run({
            root,
            artifact: archive(serverArtifact({}), `b${bad}.tar.zst`),
            env: "production",
            baseDomain: "example.app",
            replicas: bad,
          }),
        ),
      ).toContain("replicas must be an integer from 1 to 32");
    // At 1 it deploys, and a scale above 1 is refused the same way.
    const { app } = await deploy.run({
      root,
      artifact: archive(serverArtifact({ database: true }), "c.tar.zst"),
      env: "production",
      baseDomain: "example.app",
    });
    expect(supervisor.managesDatabase(app)).toBe(true);
    expect(await failure(() => supervisor.scale(app, 2))).toContain(
      "Bay manages its SQLite database",
    );
  });

  it("are allowed on an app with no database, and on a stack's app service whose stack brings Postgres", async () => {
    const { root, deploy, store, supervisor } = await setup();
    const plain = await deploy.run({
      root,
      artifact: archive(serverArtifact({})),
      env: "production",
      baseDomain: "example.app",
      replicas: 3,
    });
    expect(plain.app.replicaCount).toBe(3);
    expect(supervisor.managesDatabase(plain.app)).toBe(false);

    // A stack's app service: the stack's variables bring Postgres.
    await store.upsert({
      name: "shop.web",
      env: "production",
      domains: [],
      release: "",
      port: 0,
      runtime: "node",
      static: false,
      stack: "shop",
      service: "web",
      serviceKind: "app",
      stackApp: "acme",
    });
    const stackDir = join(root, "stacks", "shop-production");
    mkdirSync(stackDir, { recursive: true });
    writeEnvFile(join(stackDir, ".env"), {
      DATABASE_URL: "postgres://postgres/shop",
    });
    const member = await deploy.run({
      root,
      artifact: archive(serverArtifact({ database: true }), "d.tar.zst"),
      name: "shop.web",
      env: "production",
      replicas: 2,
    });
    expect(member.app.replicaCount).toBe(2);
    expect(supervisor.managesDatabase(member.app)).toBe(false);
  });

  it("on a stack's app service whose compose file sets x-lore.replicas, keep the file's count over a deploy's", async () => {
    const { root, deploy, store } = await setup();
    await store.upsert({
      name: "shop.web",
      env: "production",
      domains: [],
      release: "",
      port: 0,
      runtime: "node",
      static: false,
      stack: "shop",
      service: "web",
      serviceKind: "app",
      stackApp: "acme",
      replicaCount: 2,
      stackReplicas: 2,
    });
    const member = await deploy.run({
      root,
      artifact: archive(serverArtifact({})),
      name: "shop.web",
      env: "production",
      replicas: 5,
    });
    expect(member.app.replicaCount).toBe(2);
  });

  it("read a record from before replicas as one replica, its container kept", async () => {
    const { store } = await setup();
    await store.upsert({
      name: "old",
      env: "production",
      domains: ["old.example.app"],
      release: "r1",
      port: 3000,
      hostPort: 41234,
      runtime: "node",
      static: false,
    });
    expect(store.get("old/production")!.replicas).toEqual([
      { index: 1, port: 41234, container: "bay-old-production" },
    ]);
    expect(store.usedPorts().has(41234)).toBe(true);
  });

  it("refuse a blue/green start that memory cannot hold beside the serving pool", async () => {
    expect(
      ContainerSpecBuilder.memoryRefusal(
        "a/b",
        3,
        512 * 1024 ** 2,
        2 * 1024 ** 3,
      ),
    ).toBeUndefined();
    expect(
      ContainerSpecBuilder.memoryRefusal("a/b", 3, 512 * 1024 ** 2, 1024 ** 3),
    ).toContain(
      "a/b: starting 3 replica(s) at 512 MiB each needs 1536 MiB, and this machine has 1024 MiB available",
    );
    expect(
      ContainerSpecBuilder.memoryRefusal("a/b", 32, 1024 ** 3, undefined),
    ).toBeUndefined();
    const { root, deploy, store, supervisor } = await setup();
    const { app } = await deploy.run({
      root,
      artifact: archive(serverArtifact({})),
      env: "production",
      baseDomain: "example.app",
      replicas: 4,
    });
    supervisor.availableMemory = () => 1024 ** 3;
    expect(
      await failure(() => supervisor.replace(store.get("acme/production")!)),
    ).toContain("starting 4 replica(s)");
    expect(app.replicaCount).toBe(4);
    // A pool that does not grow is never held to it: a redeploy, a restart
    // or the watchdog's rollback at the count it runs.
    await store.patch("acme/production", (a) => {
      a.replicas = [1, 2, 3, 4].map((index) => ({
        index,
        port: 41000 + index,
        container: `bay-acme-production-blue-${index}`,
      }));
    });
    supervisor.availableMemory = () => 1024 ** 2;
    // No container here: the swap stops at its launch, past the check.
    (supervisor as unknown as { launch: () => Promise<never> }).launch =
      async () => {
        throw new Error("no container in a unit spec");
      };
    const refused = await failure(() =>
      supervisor.replace(store.get("acme/production")!),
    );
    expect(refused).toContain("no container in a unit spec");
    expect(refused).not.toContain("replica(s) at");
  });

  it("merge each replica's lines in time order, [#idx] first", () => {
    const merged = AppLogReader.mergeReplicaLogs(
      [
        {
          index: 1,
          lines: [
            { stream: "stdout", text: "2026-12-14T10:00:00.000000001Z a" },
            { stream: "stdout", text: "2026-12-14T10:00:02.000000000Z c" },
          ],
        },
        {
          index: 2,
          lines: [
            { stream: "stderr", text: "2026-12-14T10:00:01.000000000Z b" },
          ],
        },
      ],
      10,
    );
    expect(merged.map((l) => l.text)).toEqual(["[#1] a", "[#2] b", "[#1] c"]);
    expect(merged[1]!.stream).toBe("stderr");
    expect(
      AppLogReader.mergeReplicaLogs(
        [
          {
            index: 1,
            lines: [{ stream: "stdout", text: "2026-12-14T10:00:00Z only" }],
          },
        ],
        10,
      ).map((l) => l.text),
    ).toEqual(["only"]);
  });

  it("keep only the lines matching grep and those of the last sinceSeconds (#Q5227)", () => {
    const now = Date.parse("2026-12-14T10:01:00.000Z");
    const replica = {
      index: 1,
      lines: [
        {
          stream: "stdout" as const,
          text: "2026-12-14T09:00:00.123456789Z ECONNREFUSED old",
        },
        {
          stream: "stdout" as const,
          text: "2026-12-14T10:00:30.000000000Z ECONNREFUSED new",
        },
        {
          stream: "stdout" as const,
          text: "2026-12-14T10:00:40.000000000Z fine",
        },
        { stream: "stdout" as const, text: "no time ECONNREFUSED" },
      ],
    };
    const texts = (filter: Parameters<typeof AppLogReader.logPredicate>[0]) =>
      AppLogReader.mergeReplicaLogs(
        [replica],
        10,
        AppLogReader.logPredicate(filter, now),
      ).map((l) => l.text);
    // A line with no time sorts first, as the merge always did.
    expect(texts({ grep: /ECONN/ })).toEqual([
      "no time ECONNREFUSED",
      "ECONNREFUSED old",
      "ECONNREFUSED new",
    ]);
    expect(texts({ sinceSeconds: 60 })).toEqual([
      "no time ECONNREFUSED",
      "ECONNREFUSED new",
      "fine",
    ]);
    expect(texts({ grep: /ECONN/, sinceSeconds: 60 })).toEqual([
      "no time ECONNREFUSED",
      "ECONNREFUSED new",
    ]);
    expect(texts({ sinceSeconds: 0 })).toHaveLength(4);
    // Linear in the line, so a pattern that backtracks forever in a RegExp answers.
    const evil = AppLogReader.compileLogGrep("(a+)+$");
    expect(evil.test(`${"a".repeat(5000)}!`)).toBe(false);
    expect(
      AppLogReader.compileLogGrep("ECONN(REFUSED|RESET)").test("x ECONNRESET"),
    ).toBe(true);
    expect(() => AppLogReader.compileLogGrep("(")).toThrow(/does not compile/);
  });

  it("cut a long line with an ellipsis and drop the oldest lines past the answer's cap, counting them (#Q5227)", () => {
    const long = AppLogReader.fitLogsAnswer([
      { stream: "stdout", text: "x".repeat(5000) },
    ]);
    expect(long.logs[0]!.text).toHaveLength(AppLogReader.MAX_LOG_LINE);
    expect(long.logs[0]!.text.endsWith("…")).toBe(true);
    expect(long.truncated).toBeUndefined();

    const lines = Array.from({ length: 100 }, (_, i) => ({
      stream: "stdout" as const,
      text: `line ${i} ${"y".repeat(90)}`,
    }));
    const fitted = AppLogReader.fitLogsAnswer(lines, 2048);
    expect(fitted.truncated).toBeGreaterThan(0);
    expect(fitted.logs.length + fitted.truncated!).toBe(100);
    // The newest are kept.
    expect(fitted.logs.at(-1)!.text).toContain("line 99 ");
    expect(
      new TextEncoder().encode(JSON.stringify(fitted)).length,
    ).toBeLessThanOrEqual(2048);
  });

  it("leave BAY_REPLICAS and BAY_REPLICA_INDEX out of the definition's hash, so neither a scale nor a Bay upgrade restarts a replica", () => {
    const spec = {
      key: "a/b",
      image: "x",
      env: { BAY_REPLICA_INDEX: "1", BAY_REPLICAS: "2" },
      mounts: [],
    };
    expect(DockerClient.specHash(spec)).toBe(
      DockerClient.specHash({
        ...spec,
        env: { ...spec.env, BAY_REPLICAS: "5" },
      }),
    );
    // A container started before replicas had neither variable.
    expect(DockerClient.specHash(spec)).toBe(
      DockerClient.specHash({ ...spec, env: {} }),
    );
    expect(DockerClient.specHash(spec)).not.toBe(
      DockerClient.specHash({ ...spec, env: { ...spec.env, A: "1" } }),
    );
  });
});

describe("apps doctor", () => {
  it("says apps are Linux only on macOS, and skips Docker while apps is off", async () => {
    const alepha = Alepha.create();
    alepha.inject(ConfigStore).platform = "darwin";
    alepha.inject(AppsDoctorChecks);
    await alepha.start();
    const report = await alepha.inject(BayDoctor).run();
    expect(report.checks.find((c) => c.name === "apps.platform")).toMatchObject(
      { status: "skip", detail: expect.stringContaining("Linux only") },
    );
    expect(report.checks.find((c) => c.name === "apps.docker")?.status).toBe(
      "skip",
    );
  });
});

describe("image app named volumes, stack transitions, and rollback (#Q5375)", () => {
  const DIGEST_V1 =
    "ghcr.io/alepha-dev/lore@sha256:1111111111111111111111111111111111111111111111111111111111111111";
  const DIGEST_V2 =
    "ghcr.io/alepha-dev/lore@sha256:2222222222222222222222222222222222222222222222222222222222222222";

  const setup = async () => {
    const alepha = Alepha.create();
    const root = join(dir, "data");
    mkdirSync(root, { recursive: true });
    const configPath = join(dir, "config.json");
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.set(configPath, "apps:enabled", true);
    await config.set(configPath, "apps:dataDir", root);
    await config.load(configPath);
    await alepha.inject(StateStore).load(join(dir, "state.json"));
    const store = alepha.inject(AppStore);
    const deployer = alepha.inject(AppDeployer);
    const supervisor = alepha.inject(AppSupervisor);
    supervisor.use(root);
    const apps = alepha.inject(Apps);
    (apps as unknown as { root?: string }).root = root;
    return { alepha, root, store, deployer, supervisor, apps };
  };

  it("emits Type: volume mounts in DockerClient.createBody while preserving bind specHash stability", () => {
    const baseSpec = {
      key: "acme/production",
      image: "node:22-slim@sha256:abc",
      env: { A: "1" },
      mounts: [{ source: "/srv/rel", target: "/app", readOnly: true }],
      port: 3000,
      hostPort: 4000,
    };
    const explicitBindSpec = {
      ...baseSpec,
      mounts: [
        {
          type: "bind" as const,
          source: "/srv/rel",
          target: "/app",
          readOnly: true,
        },
      ],
    };
    expect(DockerClient.createBody(baseSpec).HostConfig.Mounts).toEqual([
      { Type: "bind", Source: "/srv/rel", Target: "/app", ReadOnly: true },
    ]);
    // Exact specHash parity: adding Mount.type must not restart existing bind-mounted apps.
    expect(DockerClient.specHash(baseSpec)).toBe(
      DockerClient.specHash(explicitBindSpec),
    );

    const volSpec = {
      ...baseSpec,
      mounts: [
        {
          type: "volume" as const,
          source: "bay-lore.web-next-data",
          target: "/data",
        },
      ],
    };
    expect(DockerClient.createBody(volSpec).HostConfig.Mounts).toEqual([
      {
        Type: "volume",
        Source: "bay-lore.web-next-data",
        Target: "/data",
        ReadOnly: false,
      },
    ]);
    expect(DockerClient.specHash(volSpec)).not.toBe(
      DockerClient.specHash(baseSpec),
    );
  });

  it("parses and validates --volume specs, auto-naming bare targets and rejecting bind paths", () => {
    expect(AppDeployer.parseVolumeSpec("/data", "lore.web", "next")).toEqual({
      name: "bay-lore.web-next-data",
      target: "/data",
    });
    expect(
      AppDeployer.parseVolumeSpec("/var/lib/git/", "lore.web", "next"),
    ).toEqual({
      name: "bay-lore.web-next-var-lib-git",
      target: "/var/lib/git",
    });
    expect(
      AppDeployer.parseVolumeSpec("custom-vol:/data", "lore.web", "next"),
    ).toEqual({
      name: "custom-vol",
      target: "/data",
    });
    expect(
      AppDeployer.parseVolumeSpec("custom-vol:/data:ro", "lore.web", "next"),
    ).toEqual({
      name: "custom-vol",
      target: "/data",
      readOnly: true,
    });

    expect(() =>
      AppDeployer.parseVolumeSpec("/host/path:/data", "app", "prod"),
    ).toThrow("host bind paths are not allowed");
    expect(() =>
      AppDeployer.parseVolumeSpec("./rel:/data", "app", "prod"),
    ).toThrow("host bind paths are not allowed");
    expect(() =>
      AppDeployer.parseVolumeSpec("/data/../etc", "app", "prod"),
    ).toThrow('must not contain ".", ".."');
    expect(() => AppDeployer.parseVolumeSpec("/.", "app", "prod")).toThrow(
      'must not contain ".", ".."',
    );
    expect(() => AppDeployer.parseVolumeSpec("/data/.", "app", "prod")).toThrow(
      'must not contain ".", ".."',
    );
    expect(() => AppDeployer.parseVolumeSpec("/", "app", "prod")).toThrow(
      'cannot mount over "/"',
    );
    expect(() =>
      AppDeployer.parseVolumeSpec("relative/path", "app", "prod"),
    ).toThrow("must be an absolute path");
    expect(() =>
      AppDeployer.parseVolumes(["/data", "other:/data"], "app", "prod"),
    ).toThrow('volume target "/data" was specified more than once');
  });

  it("preserves existing.volumes when omitted and mounts the shared named volume across scale > 1 replicas", async () => {
    const { root, deployer, supervisor } = await setup();
    const first = await deployer.runImage({
      root,
      name: "tool",
      env: "production",
      baseDomain: "example.app",
      image: DIGEST_V1,
      containerPort: 3000,
      healthPath: "/health",
      volumes: ["/data"],
      replicas: 3,
    });
    expect(first.app.volumes).toEqual([
      { name: "bay-tool-production-data", target: "/data" },
    ]);

    // Redeploy omitting volumes preserves existing.volumes.
    const second = await deployer.runImage({
      root,
      name: "tool",
      env: "production",
      baseDomain: "example.app",
      image: DIGEST_V2,
      containerPort: 3000,
      healthPath: "/health",
    });
    expect(second.app.volumes).toEqual([
      { name: "bay-tool-production-data", target: "/data" },
    ]);

    // Every replica mounts the exact same Docker named volume read-write.
    for (const index of [1, 2, 3]) {
      const spec = await supervisor.containerSpec(second.app, 41000 + index, {
        index,
        count: 3,
      });
      expect(spec.mounts).toEqual([
        {
          type: "volume",
          source: "bay-tool-production-data",
          target: "/data",
          readOnly: undefined,
        },
      ]);
      expect(DockerClient.createBody(spec).HostConfig.Mounts).toEqual([
        {
          Type: "volume",
          Source: "bay-tool-production-data",
          Target: "/data",
          ReadOnly: false,
        },
      ]);
    }
  });

  it("allows archive-to-image transition on x-lore.app stack members, strips archive .env keys, preserves stackReplicas, and still refuses standalone archive apps", async () => {
    const { root, store, deployer } = await setup();

    // Standalone archive app is still refused.
    await deployer.run({
      root,
      artifact: archive(serverArtifact({ project: "standalone" })),
      env: "production",
      baseDomain: "example.app",
    });
    expect(
      await failure(() =>
        deployer.runImage({
          root,
          name: "standalone",
          env: "production",
          baseDomain: "example.app",
          image: DIGEST_V1,
          containerPort: 3000,
        }),
      ),
    ).toContain("runs an archive; remove it before deploying an image");

    // Stack x-lore.app member (fresh stub and live archive member).
    const instance = join(root, "apps", "lore.web-next");
    mkdirSync(instance, { recursive: true });
    writeEnvFile(join(instance, ".env"), {
      APP_SECRET: "s".repeat(64),
      SIGIL_CONFIG: "sigil-value",
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: "41000",
      DATA_DIR: join(instance, "scratch"),
      STORAGE_PATH: join(instance, "storage"),
      DATABASE_URL: `sqlite://${join(instance, "data", "app.db")}`,
    });
    await store.upsert({
      name: "lore.web",
      env: "next",
      domains: ["lore.alepha.app"],
      release: "2026-12-17-100000.000",
      port: 41000,
      hostPort: 41000,
      runtime: "bun",
      runtimeVersion: "1",
      entry: "index.bun.js",
      static: false,
      databasePath: join(instance, "data", "app.db"),
      crons: 2,
      uid: 61001,
      relaxed: ["writable-rootfs"],
      runtimeImage: "oven/bun:1-slim@sha256:aaa",
      memoryBytes: 1024 ** 3,
      pidsLimit: 512,
      slot: "blue",
      replicas: [
        { index: 1, port: 41001, container: "bay-lore.web-next-blue-1" },
      ],
      replicaCount: 3,
      stack: "lore",
      service: "web",
      serviceKind: "app",
      stackApp: "lore",
      stackReplicas: 3,
    });

    const result = await deployer.runImage({
      root,
      name: "lore.web",
      env: "next",
      image: DIGEST_V1,
      containerPort: 3000,
      healthPath: "/health",
      volumes: ["/data"],
      secrets: { EXTRA_FLAG: "1" },
      replicas: 1, // ignored because stackReplicas is 3
    });

    expect(result.app).toMatchObject({
      name: "lore.web",
      env: "next",
      runtime: "image",
      image: DIGEST_V1,
      containerPort: 3000,
      healthPath: "/health",
      domains: ["lore.alepha.app"],
      stack: "lore",
      service: "web",
      serviceKind: "app",
      stackApp: "lore",
      stackReplicas: 3,
      replicaCount: 3,
      memoryBytes: 1024 ** 3,
      pidsLimit: 512,
      slot: "blue",
      volumes: [{ name: "bay-lore.web-next-data", target: "/data" }],
    });
    expect(result.app.entry).toBeUndefined();
    expect(result.app.runtimeVersion).toBeUndefined();
    expect(result.app.databasePath).toBeUndefined();
    expect(result.app.crons).toBeUndefined();
    expect(result.app.uid).toBeUndefined();
    expect(result.app.relaxed).toBeUndefined();
    expect(result.app.runtimeImage).toBeUndefined();

    const env = loadEnvFile(join(instance, ".env"));
    expect(env.APP_SECRET).toBe("s".repeat(64));
    expect(env.SIGIL_CONFIG).toBe("sigil-value");
    expect(env.EXTRA_FLAG).toBe("1");
    expect(env.SERVER_HOST).toBeUndefined();
    expect(env.SERVER_PORT).toBeUndefined();
    expect(env.DATA_DIR).toBeUndefined();
    expect(env.STORAGE_PATH).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it("restores both AppRecord and original .env if an archive-to-image transition fails to start", async () => {
    const { root, store, supervisor, apps } = await setup();
    const instance = join(root, "apps", "lore.web-next");
    mkdirSync(instance, { recursive: true });
    writeEnvFile(join(instance, ".env"), {
      APP_SECRET: "k".repeat(64),
      SERVER_HOST: "127.0.0.1",
      SERVER_PORT: "41000",
      DATA_DIR: join(instance, "scratch"),
      SIGIL_CONFIG: "before",
    });
    const originalEnv = readFileSync(join(instance, ".env"), "utf8");
    const previousRecord = {
      name: "lore.web",
      env: "next",
      domains: ["lore.alepha.app"],
      release: "2026-12-17-100000.000",
      port: 41000,
      hostPort: 41000,
      runtime: "bun" as const,
      entry: "index.bun.js",
      static: false,
      stack: "lore",
      service: "web",
      serviceKind: "app" as const,
      stackApp: "lore",
      stackReplicas: 3,
      replicaCount: 3,
    };
    await store.upsert(previousRecord);

    // Simulate a live archive app whose new image fails to start.
    supervisor.running = async () => true;
    supervisor.prepareRuntime = async () => {};
    supervisor.replace = async () => {
      throw new Error("container exited 1");
    };

    expect(
      await failure(() =>
        apps.deployImage({
          name: "lore.web",
          env: "next",
          image: DIGEST_V1,
          containerPort: 3000,
          healthPath: "/health",
          volumes: ["/data"],
          secrets: { SIGIL_CONFIG: "after" },
        }),
      ),
    ).toContain("did not become ready");

    // Both AppStore record and .env are restored identically.
    expect(store.get("lore.web/next")).toMatchObject({
      runtime: "bun",
      entry: "index.bun.js",
      release: "2026-12-17-100000.000",
    });
    expect(store.get("lore.web/next")?.volumes).toBeUndefined();
    expect(readFileSync(join(instance, ".env"), "utf8")).toBe(originalEnv);
  });

  it("rolls back a runtime: image app on failed watchAndRollback without calling swapRelease", async () => {
    const { root, store, deployer, supervisor } = await setup();
    const v1 = await deployer.runImage({
      root,
      name: "svc",
      env: "production",
      baseDomain: "example.app",
      image: DIGEST_V1,
      containerPort: 3000,
      healthPath: "/health",
      volumes: ["/data"],
    });
    const v2 = await deployer.runImage({
      root,
      name: "svc",
      env: "production",
      baseDomain: "example.app",
      image: DIGEST_V2,
      containerPort: 4000,
      healthPath: "/ready",
      volumes: ["/data", "extra:/cache"],
    });
    // Point replica at an unbound port so health checks fail immediately.
    await store.patch("svc/production", (a) => {
      a.replicas = [
        { index: 1, port: 1, container: "bay-svc-production-blue-1" },
      ];
    });

    const replacedWith: Array<{
      image?: string;
      port?: number;
      volumes?: unknown;
    }> = [];
    supervisor.rollbackIntervalMillis = 10;
    supervisor.rollbackWindowMillis = 5000;
    supervisor.prepareRuntime = async () => {};
    supervisor.running = async () => true;
    supervisor.replace = async (app) => {
      replacedWith.push({
        image: app.image,
        port: app.containerPort,
        volumes: app.volumes,
      });
    };

    const verdict = await supervisor.watchAndRollback(
      store.get("svc/production")!,
      {
        image: v1.app.image!,
        release: v1.app.release,
        containerPort: v1.app.containerPort,
        healthPath: v1.app.healthPath,
        volumes: v1.app.volumes,
      },
    );
    expect(verdict).toBe("rolled-back");
    expect(replacedWith).toEqual([
      {
        image: DIGEST_V1,
        port: 3000,
        volumes: [{ name: "bay-svc-production-data", target: "/data" }],
      },
    ]);
    const rolledBack = store.get("svc/production")!;
    expect(rolledBack.image).toBe(DIGEST_V1);
    expect(rolledBack.release).toBe(v1.app.release);
    expect(rolledBack.release).not.toBe(v2.app.release);
    expect(rolledBack.containerPort).toBe(3000);
    expect(rolledBack.healthPath).toBe("/health");
    expect(rolledBack.volumes).toEqual([
      { name: "bay-svc-production-data", target: "/data" },
    ]);
  });
});

describe("a container's figures", () => {
  const MiB = 1024 * 1024;
  const docker = (
    info: unknown,
    stats: object | ((init: { timeout: number }) => Promise<Response>),
  ) =>
    new DockerClient("/tmp/fake.sock", {
      fetchRaw: async (url: string, init: { timeout: number }) =>
        url.includes("/stats?")
          ? typeof stats === "function"
            ? stats(init)
            : Response.json(stats)
          : Response.json(info),
    } as any);
  const running = {
    State: { Running: true, StartedAt: "2026-12-30T10:00:00Z" },
    RestartCount: 2,
  };

  it("reads the start, the restarts and the memory without the page cache, on cgroup v1 and v2", async () => {
    for (const key of ["inactive_file", "total_inactive_file"]) {
      const client = docker(running, {
        memory_stats: { usage: 100 * MiB, stats: { [key]: 40 * MiB } },
      });
      expect(await client.gauges("web")).toEqual({
        startedAt: "2026-12-30T10:00:00Z",
        restarts: 2,
        memoryBytes: 60 * MiB,
      });
    }
  });

  it("answers nothing for a stopped container", async () => {
    const client = docker(
      { State: { Running: false, StartedAt: "2026-12-30T10:00:00Z" } },
      { memory_stats: {} },
    );
    expect(await client.gauges("web")).toEqual({});
  });

  it("goes without the memory when Docker does not answer in time", async () => {
    let timeout = 0;
    const client = docker(running, async (init: { timeout: number }) => {
      timeout = init.timeout;
      throw new Error("timed out");
    });
    expect(await client.gauges("web")).toEqual({
      startedAt: "2026-12-30T10:00:00Z",
      restarts: 2,
    });
    expect(timeout).toBeLessThanOrEqual(3_000);
  });

  it("sums a service's replicas, and gives no memory when one of them has none", () => {
    const one = { startedAt: "2026-12-30T11:00:00Z", restarts: 1 };
    const two = { startedAt: "2026-12-30T10:00:00Z", restarts: 2 };
    expect(
      DockerClient.sumGauges([
        { ...one, memoryBytes: 10 },
        { ...two, memoryBytes: 5 },
        {},
      ]),
    ).toEqual({ startedAt: two.startedAt, restarts: 3, memoryBytes: 15 });
    expect(DockerClient.sumGauges([{ ...one, memoryBytes: 10 }, two])).toEqual({
      startedAt: two.startedAt,
      restarts: 3,
    });
    expect(DockerClient.sumGauges([{}])).toEqual({});
  });
});
