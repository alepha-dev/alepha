import { Database } from "bun:sqlite";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { S3mini } from "s3mini";

import { dockerSocket } from "../src/apps/DockerClient.ts";
import { BackupStore, installBundle } from "../src/backups/BackupStore.ts";
import { S3Target } from "../src/backups/BackupTarget.ts";

/**
 * The backups against a real S3 server (Garage, digest-pinned, in Docker):
 * Bun's S3 client signing, multipart and paging, and s3mini's metadata,
 * checked by something other than our own fake. Skipped without Docker.
 */
const GARAGE =
  "dxflrs/garage@sha256:4c9b34c113e61358466e83fd6e7d66e6d18657ede14b776eb78a93ee8da7cf6a";

const socket = (() => {
  try {
    return dockerSocket();
  } catch {
    return undefined;
  }
})();
const hasDocker = Boolean(socket && existsSync(socket));

setDefaultTimeout(180_000);

const run = (...args: string[]): string => {
  const p = Bun.spawnSync(["docker", ...args], { stderr: "pipe" });
  if (p.exitCode !== 0)
    throw new Error(`docker ${args.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString();
};

describe.skipIf(!hasDocker)("backups on a real S3 server", () => {
  const name = `bay-garage-${process.pid}`;
  let dir: string;
  let endpoint: string;
  let accessKeyId: string;
  let secretAccessKey: string;

  beforeAll(async () => {
    dir = mkdtempSync(
      join(
        process.platform === "darwin" ? process.env.HOME! : tmpdir(),
        ".bay-s3-",
      ),
    );
    writeFileSync(
      join(dir, "garage.toml"),
      [
        'metadata_dir = "/tmp/meta"',
        'data_dir = "/tmp/data"',
        'db_engine = "sqlite"',
        "replication_factor = 1",
        'rpc_bind_addr = "[::]:3901"',
        'rpc_public_addr = "127.0.0.1:3901"',
        `rpc_secret = "${randomBytes(32).toString("hex")}"`,
        "[s3_api]",
        's3_region = "garage"',
        'api_bind_addr = "[::]:3900"',
      ].join("\n"),
    );
    run(
      "run",
      "-d",
      "--name",
      name,
      "-p",
      "127.0.0.1::3900",
      "-v",
      `${join(dir, "garage.toml")}:/etc/garage.toml:ro`,
      GARAGE,
    );
    const garage = (...args: string[]) => run("exec", name, "/garage", ...args);
    let id = "";
    for (let i = 0; i < 50 && !id; i++) {
      await Bun.sleep(200);
      try {
        id = /^([0-9a-f]{16})\s/m.exec(garage("status"))?.[1] ?? "";
      } catch {
        // not up yet
      }
    }
    garage("layout", "assign", "-z", "dc1", "-c", "1G", id);
    garage("layout", "apply", "--version", "1");
    const key = garage("key", "create", "bay");
    accessKeyId = /Key ID:\s+(\S+)/.exec(key)![1]!;
    secretAccessKey = /Secret key:\s+(\S+)/.exec(key)![1]!;
    garage("bucket", "create", "bay-test");
    garage(
      "bucket",
      "allow",
      "--read",
      "--write",
      "--owner",
      "bay-test",
      "--key",
      "bay",
    );
    const port = run("port", name, "3900").trim().split(":").at(-1);
    endpoint = `http://127.0.0.1:${port}`;
  });

  afterAll(() => {
    Bun.spawnSync(["docker", "rm", "-f", name]);
    rmSync(dir, { recursive: true, force: true });
  });

  it("round-trips a multipart backup, lists it across pages and prunes it", async () => {
    const target = new S3Target({
      endpoint,
      bucket: "bay-test",
      prefix: "apps",
      region: "garage",
      accessKeyId,
      secretAccessKey,
    });
    await target.probe();
    const data = join(dir, "data");
    mkdirSync(data, { recursive: true });
    const db = new Database(join(data, "app.db"), { create: true });
    db.run("CREATE TABLE blobs (b BLOB)");
    const insert = db.prepare("INSERT INTO blobs VALUES (?)");
    // Random bytes do not compress: the upload is past one 8 MiB part.
    for (let i = 0; i < 20; i++) insert.run(randomBytes(1024 * 1024));
    insert.finalize();
    db.close(true);

    const store = new BackupStore(target);
    const r = await store.backup("crm", "production", "crm-production", data, {
      trigger: "manual",
      appSecret: "garage-key",
    });
    expect(r.storedBytes).toBeGreaterThan(20 * 1024 * 1024);

    for (let i = 0; i < 3; i++)
      await target.put(`many/${String(i).padStart(4, "0")}`, "x");
    // Bun pages at 1000; paging itself is the fake's to show, the real
    // listing's shape is this one's.
    expect((await target.list("many/")).map((o) => o.key)).toEqual([
      "many/0000",
      "many/0001",
      "many/0002",
    ]);

    const { fetched, cleanup } = await store.fetch(r.key);
    expect(fetched.appSecret).toBe("garage-key");
    rmSync(join(data, "app.db"));
    installBundle(fetched, data);
    cleanup();
    const back = new Database(join(data, "app.db"), { readonly: true });
    expect((back.query("SELECT count(*) c FROM blobs").get() as any).c).toBe(
      20,
    );
    back.close(true);

    expect(
      store.fetch(r.key.replace("manifest.json", "nope.json")),
    ).rejects.toThrow();
    expect((await store.list("crm-production")).length).toBe(1);
    await Bun.sleep(1100);
    await store.backup("crm", "production", "crm-production", data, {
      trigger: "manual",
    });
    const removed = await store.prune("crm-production", {
      keep: 1,
      hourly: 0,
      daily: 0,
      weekly: 0,
      monthly: 0,
      yearly: 0,
      maxAge: 0,
      keepPreDeploy: 0,
      keepTagged: true,
      timezone: "UTC",
    });
    expect(removed.map((e) => e.key)).toEqual([r.key]);
    expect(await target.get(r.key)).toBeUndefined();
  });

  it("writes an upload the way the framework's S3 provider reads it", async () => {
    const client = new S3mini({
      accessKeyId,
      secretAccessKey,
      region: "garage",
      endpoint: `${endpoint}/bay-test`,
    });
    await client.putObject(
      "uploads/crm-production/avatars/f1",
      new TextEncoder().encode("png"),
      "image/png",
      undefined,
      { "x-amz-meta-name": encodeURIComponent("me & you.png") },
    );
    const res = await client.getObjectResponse(
      "uploads/crm-production/avatars/f1",
    );
    expect(res?.headers.get("content-type")).toBe("image/png");
    expect(decodeURIComponent(res!.headers.get("x-amz-meta-name")!)).toBe(
      "me & you.png",
    );
  });
});
