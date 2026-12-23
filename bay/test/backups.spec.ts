import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { Alepha } from "alepha";

import { type AppRecord, AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { BackupCommands } from "../src/backups/BackupCommands.ts";
import { BackupInventory } from "../src/backups/BackupInventory.ts";
import { Backups } from "../src/backups/Backups.ts";
import { BackupsDoctorChecks } from "../src/backups/BackupsDoctorChecks.ts";
import { BackupStore } from "../src/backups/BackupStore.ts";
import {
  type BackupTarget,
  DirTarget,
  S3Target,
} from "../src/backups/BackupTarget.ts";
import { BackupTargetProvider } from "../src/backups/BackupTargetProvider.ts";
import { StorageMigrator } from "../src/backups/StorageMigrator.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { BayDoctor } from "../src/core/BayDoctor.ts";
import { BayPaths } from "../src/core/BayPaths.ts";
import { loadEnvFile, writeEnvFile } from "../src/helpers/appEnv.ts";
import {
  checkPolicy,
  isDue,
  backupPolicySchema,
  readPolicy,
  resolvePolicy,
} from "../src/helpers/policy.ts";
import {
  type BackupEntry,
  formatStamp,
  parseStamp,
  planRetention,
  type RetentionRules,
} from "../src/helpers/retention.ts";
import { discoverSqlite, snapshot } from "../src/helpers/sqlite.ts";
import { MachineLink } from "../src/link/MachineLink.ts";
import { type FakeS3, startFakeS3 } from "./fixtures/fakeS3.ts";

/**
 * The link, never opened: runs a command handler as Lore's frame would, and
 * reads back the events the machine spooled for Lore.
 */
class TestLink extends MachineLink {
  public async command(kind: string, payload: Record<string, unknown>) {
    const acks: string[] = [];
    let outcome: Record<string, any> | undefined;
    const handler = this.handlers.get(kind);
    if (!handler) throw new Error(`no handler for ${kind}`);
    await handler(
      { type: "command", id: crypto.randomUUID(), kind, payload } as any,
      {
        ack: (status: string) => acks.push(status),
        api: {
          machineResult: async ({ body }: any) => {
            outcome = JSON.parse(await body.file.text());
          },
        },
      } as any,
    );
    return { acks, outcome };
  }

  public events(): Array<{ kind: string; data?: Record<string, any> }> {
    return this.spool.filter((f) => f.type === "event") as any;
  }
}

let dir: string;
let s3: FakeS3;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bay-backups-"));
  s3 = startFakeS3();
});
afterEach(async () => {
  await s3.stop();
  rmSync(dir, { recursive: true, force: true });
});

const target = (secret = "backup-secret", key = "backup-key") =>
  new S3Target({
    endpoint: s3.url,
    bucket: s3.bucket,
    prefix: "apps",
    region: "auto",
    accessKeyId: key,
    secretAccessKey: secret,
  });

const makeDb = (path: string, rows: number, table = "items") => {
  mkdirSync(join(path, ".."), { recursive: true });
  const db = new Database(path, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run(
    `CREATE TABLE IF NOT EXISTS ${table} (id INTEGER PRIMARY KEY, v TEXT)`,
  );
  db.run(
    "CREATE TABLE IF NOT EXISTS __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT)",
  );
  db.run("INSERT INTO __drizzle_migrations (hash) VALUES ('m1')");
  const insert = db.prepare(`INSERT INTO ${table} (v) VALUES (?)`);
  for (let i = 0; i < rows; i++) insert.run(`row ${i}`);
  insert.finalize();
  return db;
};

const count = (path: string, table = "items") => {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query(`SELECT count(*) c FROM ${table}`).get() as any).c;
  } finally {
    db.close();
  }
};

describe("sqlite", () => {
  it("finds every database of data/, passing over hidden entries, links and sidecars", () => {
    const data = join(dir, "data");
    makeDb(join(data, "app.db"), 1).close();
    makeDb(join(data, "tenants", "acme.sqlite"), 1).close();
    writeFileSync(join(data, "empty.db"), "");
    writeFileSync(join(data, "notes.txt"), "not a database");
    writeFileSync(join(data, "app.db.before-restore-x"), "old");
    mkdirSync(join(data, ".cache"));
    symlinkSync(join(data, "app.db"), join(data, "link.db"));
    const { files, skipped } = discoverSqlite(data);
    expect(files).toEqual(["app.db", "empty.db", "tenants/acme.sqlite"]);
    expect(skipped).toEqual([
      ".cache/ (hidden folder)",
      "link.db (symbolic link)",
    ]);
  });

  it("snapshots a live WAL database with its rows, shape and migrations", () => {
    const live = join(dir, "app.db");
    const db = makeDb(live, 25);
    // The app keeps the database open and writing: the rows still in the
    // WAL are part of the snapshot.
    db.run("INSERT INTO items (v) VALUES ('late')");
    const got = snapshot(live, join(dir, "snap.db"));
    db.close();
    expect(got.integrity).toBe("ok");
    expect(got.journalMode).toBe("wal");
    expect(got.tableRows?.[0]).toEqual({ table: "items", rows: 26 });
    expect(got.migrations).toEqual([
      { table: "__drizzle_migrations", count: 1, last: "m1" },
    ]);
    expect(count(join(dir, "snap.db"))).toBe(26);
    expect(() => snapshot(live, join(dir, "snap.db"))).toThrow(
      /already exists/,
    );
  });
});

describe("retention", () => {
  const entry = (iso: string, size = 1000, tag?: string): BackupEntry => ({
    key: `x/${iso}${tag ? `-${tag}` : ""}/manifest.json`,
    at: new Date(iso),
    size,
    files: 1,
    tag,
    objects: [],
  });
  const rules = (r: Partial<RetentionRules>): RetentionRules => ({
    keep: 0,
    hourly: 0,
    daily: 0,
    weekly: 0,
    monthly: 0,
    yearly: 0,
    maxAge: 0,
    keepPreDeploy: 0,
    keepTagged: true,
    timezone: "UTC",
    ...r,
  });

  it("reads back the stamps it writes, tags included, and nothing else", () => {
    const at = new Date("2026-12-15T03:04:05.678Z");
    expect(formatStamp(at)).toBe("20261215T030405Z");
    expect(parseStamp("20261215T030405Z-pre-deploy")).toEqual({
      at: new Date("2026-12-15T03:04:05Z"),
      tag: "pre-deploy",
    });
    expect(parseStamp("20261215T030405Z-Bad_Tag")).toBeUndefined();
    expect(parseStamp("latest")).toBeUndefined();
  });

  it("keeps the last N, one a day, the pre-deploy ones and every tagged one", () => {
    const complete = [
      entry("2026-12-15T03:00:00Z"),
      entry("2026-12-14T15:00:00Z"),
      entry("2026-12-14T03:00:00Z"),
      entry("2026-12-13T03:00:00Z", 1000, "pre-deploy"),
      entry("2026-12-12T03:00:00Z", 1000, "before-migration"),
      entry("2026-12-11T03:00:00Z"),
      entry("2026-12-10T03:00:00Z"),
    ];
    const plan = planRetention(
      complete,
      [],
      rules({ keep: 1, daily: 3, keepPreDeploy: 1 }),
      new Date("2026-12-15T04:00:00Z"),
    );
    const kept = plan
      .filter((d) => d.keep)
      .map((d) => d.entry.at.toISOString());
    expect(kept).toEqual([
      "2026-12-15T03:00:00.000Z",
      "2026-12-14T15:00:00.000Z",
      "2026-12-13T03:00:00.000Z",
      "2026-12-12T03:00:00.000Z",
      "2026-12-11T03:00:00.000Z",
    ]);
    expect(plan[2]!.reasons).toEqual(["no rule keeps it"]);
  });

  it("never lets a shrunk newest backup push out the last one of normal size", () => {
    const complete = [
      entry("2026-12-15T03:00:00Z", 10),
      entry("2026-12-14T03:00:00Z", 900),
      entry("2026-12-13T03:00:00Z", 1000),
    ];
    const plan = planRetention(
      complete,
      [],
      rules({ keep: 1 }),
      new Date("2026-12-15T04:00:00Z"),
    );
    expect(plan.map((d) => d.keep)).toEqual([true, true, false]);
    expect(plan[1]!.reasons).toEqual(["last backup of normal size"]);
  });

  it("drops what is past the maximum age, and an incomplete upload left a day behind", () => {
    const plan = planRetention(
      [entry("2026-12-15T03:00:00Z"), entry("2026-09-01T03:00:00Z")],
      [entry("2026-08-01T03:00:00Z"), entry("2026-12-15T03:30:00Z")],
      rules({ keep: 10, maxAge: 30 * 86400_000 }),
      new Date("2026-12-15T04:00:00Z"),
    );
    expect(plan.map((d) => [d.keep, d.reasons[0]])).toEqual([
      [true, "last 10"],
      [false, "older than 30d"],
      [false, "incomplete upload"],
      [true, "incomplete, may still be uploading"],
    ]);
  });
});

describe("policy", () => {
  it("resolves four layers field by field, naming where each came from", () => {
    const p = resolvePolicy([
      {
        source: "built-in",
        policy: {
          enabled: false,
          schedule: { cron: "0 3 * * *" },
          retention: { keep: 14 },
        },
      },
      { source: "global", policy: { enabled: true } },
      {
        source: "app",
        policy: { schedule: { every: "6h" }, retention: { daily: 7 } },
      },
      { source: "operator", policy: { retention: { keep: 3 } } },
    ]);
    expect(p.enabled).toBe(true);
    expect(p.cron).toBeUndefined();
    expect(p.every).toBe(6 * 3600_000);
    expect([p.keep, p.daily]).toEqual([3, 7]);
    expect(p.sources).toMatchObject({
      enabled: "global",
      schedule: "app",
      keep: "operator",
      daily: "app",
    });
  });

  it("refuses a policy that cannot work", () => {
    expect(() => checkPolicy({ schedule: { cron: "61 * * * *" } })).toThrow(
      /cron/,
    );
    expect(() => checkPolicy({ schedule: { every: "1m" } })).toThrow(
      /at least 5m/,
    );
    expect(() => readPolicy({ retention: { keep: -1 } })).toThrow(/keep/);
    expect(() => readPolicy({ surprise: true })).toThrow();
  });

  it("refuses a schedule or retention key it does not run, rather than dropping it", () => {
    expect(() => readPolicy({ schedule: { at: ["03:00"] } })).toThrow(
      /schedule/,
    );
    expect(() =>
      readPolicy({ schedule: { every: "6h", timezone: "Europe/Paris" } }),
    ).toThrow(/schedule/);
    expect(() => readPolicy({ retention: { retension: 3 } })).toThrow(
      /retention/,
    );
    // The host's config.json reads the looser schema: a key an older Bay
    // took there never stops the daemon from starting.
    expect(
      backupPolicySchema.safeParse({ schedule: { every: "6h", at: ["03:00"] } })
        .success,
    ).toBe(true);
  });

  it("is due once the cron fired after the last backup, or the duration elapsed", () => {
    const cron = resolvePolicy([
      {
        source: "global",
        policy: { enabled: true, schedule: { cron: "0 * * * *" } },
      },
    ]);
    const now = new Date("2026-12-15T10:30:00");
    expect(isDue(cron, undefined, now)).toBe(true);
    expect(isDue(cron, new Date("2026-12-15T10:05:00"), now)).toBe(false);
    expect(isDue(cron, new Date("2026-12-15T09:59:00"), now)).toBe(true);
    const every = resolvePolicy([
      {
        source: "global",
        policy: { enabled: true, schedule: { every: "6h" } },
      },
    ]);
    expect(isDue(every, new Date(now.getTime() - 5 * 3600_000), now)).toBe(
      false,
    );
    expect(isDue(every, new Date(now.getTime() - 6 * 3600_000), now)).toBe(
      true,
    );
    expect(isDue({ ...every, enabled: false }, undefined, now)).toBe(false);
  });
});

describe("BackupStore", () => {
  it("round-trips every database through S3 under a signed manifest", async () => {
    const data = join(dir, "data");
    makeDb(join(data, "app.db"), 10).close();
    makeDb(join(data, "tenants", "acme.db"), 3).close();
    const store = new BackupStore(target());
    const r = await store.backup("crm", "production", "crm-production", data, {
      trigger: "manual",
      appSecret: "s3cr3t-key",
      machineId: "m-1",
    });
    expect(r.files).toEqual(["app.db", "tenants/acme.db"]);
    const keys = [...s3.objects.keys()].sort();
    const stamp = r.key.split("/")[2];
    expect(keys).toEqual([
      `apps/crm-production/db/${stamp}/app-secret`,
      `apps/crm-production/db/${stamp}/files/app.db.gz`,
      `apps/crm-production/db/${stamp}/files/tenants/acme.db.gz`,
      `apps/crm-production/db/${stamp}/manifest.json`,
    ]);
    // Each file is a gzip of a real database.
    const gz = s3.objects.get(
      `apps/crm-production/db/${stamp}/files/app.db.gz`,
    )!.body;
    expect(Buffer.from(gunzipSync(gz)).subarray(0, 15).toString()).toBe(
      "SQLite format 3",
    );

    const { fetched, cleanup } = await store.fetch(r.key);
    expect(fetched.files.map((f) => f.path)).toEqual([
      "app.db",
      "tenants/acme.db",
    ]);
    expect(fetched.appSecret).toBe("s3cr3t-key");
    expect(fetched.manifest.machineId).toBe("m-1");
    expect(count(fetched.files[0]!.local)).toBe(10);
    cleanup();

    // Another key's holder cannot write a manifest a restore accepts.
    await expect(
      new BackupStore(target("other-secret")).fetch(r.key),
    ).rejects.toThrow(/not signed by this backup target's credentials/);
  });

  it("refuses a tampered manifest, file or APP_SECRET", async () => {
    const data = join(dir, "data");
    makeDb(join(data, "app.db"), 2).close();
    const store = new BackupStore(target());
    const r = await store.backup("crm", "production", "crm-production", data, {
      trigger: "manual",
      appSecret: "the-key",
    });
    const prefix = `apps/${r.key.slice(0, -"manifest.json".length)}`;
    const manifest = s3.objects.get(`apps/${r.key}`)!;
    const original = manifest.body;
    const edited = JSON.parse(Buffer.from(original).toString());
    edited.files[0].path = "../escape.db";
    manifest.body = new TextEncoder().encode(JSON.stringify(edited)) as any;
    await expect(store.fetch(r.key)).rejects.toThrow(/not signed/);
    manifest.body = original;

    const file = s3.objects.get(`${prefix}files/app.db.gz`)!;
    const good = file.body;
    file.body = new Uint8Array(
      Bun.gzipSync(new TextEncoder().encode("not the snapshot")),
    ) as any;
    await expect(store.fetch(r.key)).rejects.toThrow(/checksum mismatch/);
    file.body = good;

    s3.objects.get(`${prefix}app-secret`)!.body = new TextEncoder().encode(
      "swapped",
    ) as any;
    await expect(store.fetch(r.key)).rejects.toThrow(
      /does not match the checksum/,
    );
    s3.objects.delete(`${prefix}app-secret`);
    const { fetched, cleanup } = await store.fetch(r.key);
    expect(fetched.appSecretStatus).toBe("missing");
    cleanup();
  });

  it("deletes a half-written bundle when an upload fails", async () => {
    const data = join(dir, "data");
    makeDb(join(data, "app.db"), 2).close();
    const store = new BackupStore(target());
    s3.failing = true;
    await expect(
      store.backup("crm", "production", "crm-production", data, {
        trigger: "manual",
      }),
    ).rejects.toThrow();
    s3.failing = false;
    expect(s3.objects.size).toBe(0);
  });

  it("lists newest first, finds the newest at a time, and prunes manifests first", async () => {
    const store = new BackupStore(target());
    const put = async (stamp: string, done = true) => {
      await store.target.put(`crm-production/db/${stamp}/files/app.db.gz`, "x");
      if (done)
        await store.target.put(
          `crm-production/db/${stamp}/manifest.json`,
          "{}",
        );
    };
    await put("20261213T030000Z");
    await put("20261214T030000Z-pre-deploy");
    await put("20261215T030000Z");
    await put("20261215T040000Z", false);
    const { complete, incomplete } = await store.listAll("crm-production");
    expect(complete.map((e) => e.key.split("/")[2])).toEqual([
      "20261215T030000Z",
      "20261214T030000Z-pre-deploy",
      "20261213T030000Z",
    ]);
    expect(incomplete).toHaveLength(1);
    expect(
      (await store.latest("crm-production", new Date("2026-12-14T12:00:00Z")))
        ?.tag,
    ).toBe("pre-deploy");
    s3.requests.length = 0;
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
    expect(removed.map((e) => e.key.split("/")[2])).toEqual([
      "20261214T030000Z-pre-deploy",
      "20261213T030000Z",
    ]);
    expect(s3.requests.find((r) => r.startsWith("DELETE"))).toContain(
      "20261214T030000Z-pre-deploy/manifest.json",
    );
    expect(() =>
      BackupStore.resolveKey(
        "crm-production",
        "other-production/db/20261215T030000Z/manifest.json",
      ),
    ).toThrow(/not a backup of crm-production/);
    expect(BackupStore.resolveKey("crm-production", "20261215T030000Z")).toBe(
      "crm-production/db/20261215T030000Z/manifest.json",
    );
  });

  it("installs all databases or none, setting the live ones aside", async () => {
    const data = join(dir, "data");
    makeDb(join(data, "app.db"), 5).close();
    makeDb(join(data, "tenants", "acme.db"), 5).close();
    const store = new BackupStore(target());
    const r = await store.backup("crm", "production", "crm-production", data, {
      trigger: "manual",
    });
    const live = makeDb(join(data, "app.db"), 100);
    live.close();
    makeDb(join(data, "extra.db"), 1).close();
    const { fetched, cleanup } = await store.fetch(r.key);
    const { untouched } = BackupStore.installBundle(fetched, data);
    cleanup();
    expect(untouched).toEqual(["extra.db"]);
    expect(count(join(data, "app.db"))).toBe(5);
    expect(
      readdirSync(data).some((f) => f.startsWith("app.db.before-restore-")),
    ).toBe(true);
    expect(existsSync(join(data, "app.db-wal"))).toBe(false);

    // A symlink on the way in refuses the whole install, and what was put
    // in place before it is put back.
    rmSync(join(data, "tenants"), { recursive: true });
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), join(data, "tenants"));
    makeDb(join(data, "app.db"), 42).close();
    const again = await store.fetch(r.key);
    expect(() => BackupStore.installBundle(again.fetched, data)).toThrow(
      /symlink/,
    );
    again.cleanup();
    expect(count(join(data, "app.db"))).toBe(5 + 42);
  });
});

describe("anomalies", () => {
  it("names a database gone, shrunk, or a table emptied", () => {
    const db = (path: string, rawBytes: number, rows: number) => ({
      path,
      rawBytes,
      integrity: "ok",
      tables: 1,
      topTables: [{ table: "items", rows }],
    });
    const base = {
      at: "",
      key: "",
      trigger: "schedule",
      rawBytes: 0,
      storedBytes: 0,
      durationMs: 0,
    };
    expect(
      BackupInventory.anomalies(
        {
          ...base,
          databases: [db("app.db", 1 << 20, 500), db("audit.db", 10, 1)],
        },
        { ...base, databases: [db("app.db", 1 << 18, 0)] },
      ),
    ).toEqual([
      "database app.db shrank from 1048576 to 262144 bytes",
      "table items of app.db is now empty (had 500 rows)",
      "database audit.db is gone since the previous backup",
    ]);
  });
});

// ------------------------------------------------------------------ service

const setup = async (machineId = "11111111-1111-4111-8111-111111111111") => {
  const root = join(dir, "apps");
  const configPath = join(dir, "config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      apps: {
        enabled: true,
        dataDir: root,
        backup: {
          enabled: true,
          endpoint: s3.url,
          bucket: s3.bucket,
          accessKeyId: "backup-key",
          secretAccessKey: "backup-secret",
          schedule: "0 * * * *",
        },
        storage: {
          endpoint: s3.url,
          bucket: s3.bucket,
          accessKeyId: "storage-key",
          secretAccessKey: "storage-secret",
        },
      },
    }),
  );
  const alepha = Alepha.create().with({ provide: MachineLink, use: TestLink });
  const config = alepha.inject(ConfigStore);
  config.platform = "linux";
  await config.load(configPath);
  const state = alepha.inject(StateStore);
  await state.load(join(dir, "state.json"));
  await state.update((s) => {
    s.machineId = machineId;
  });
  const supervisor = alepha.inject(AppSupervisor);
  supervisor.use(root);
  const store = alepha.inject(AppStore);
  const backups = alepha.inject(Backups);
  alepha.inject(BackupCommands);
  alepha.inject(StorageMigrator);
  await alepha.start();
  const app: AppRecord = {
    name: "crm",
    env: "production",
    domains: [],
    release: "r1",
    port: 3000,
    runtime: "node",
    static: false,
    stopped: true,
  };
  await store.upsert(app);
  const instance = join(root, "apps", "crm-production");
  mkdirSync(join(instance, "data"), { recursive: true });
  writeEnvFile(join(instance, ".env"), { APP_SECRET: "current-key" });
  return {
    alepha,
    backups,
    store,
    instance,
    data: join(instance, "data"),
    state,
    link: alepha.inject(MachineLink) as unknown as TestLink,
  };
};

describe("Backups", () => {
  it("backs up, records, flags an emptied table, and restores with a pre-restore backup", async () => {
    const { backups, store, data, instance } = await setup();
    makeDb(join(data, "app.db"), 40).close();
    const first = await backups.backup("crm/production");
    expect(first.files).toEqual(["app.db"]);
    expect(s3.requests.every((r) => r.endsWith("backup-key"))).toBe(true);

    const db = new Database(join(data, "app.db"));
    db.run("DELETE FROM items");
    db.close();
    await Bun.sleep(1100);
    await backups.backup("crm/production", {
      trigger: "manual",
      tag: "after-wipe",
    });
    const rec = store.get("crm/production")!.backup!;
    expect(rec.last?.anomalies).toEqual([
      "table items of app.db is now empty (had 40 rows)",
    ]);

    const dry = await backups.restore("crm/production", {
      key: first.key,
      dryRun: true,
      trigger: "cli",
    });
    expect(dry).toMatchObject({ dryRun: true, appSecret: "carried" });
    expect(count(join(data, "app.db"))).toBe(0);

    await Bun.sleep(1100);
    const restored = await backups.restore("crm/production", {
      at: first.manifest.createdAt,
      reason: "wiped by mistake",
      trigger: "cli",
    });
    expect(restored.key).toBe(first.key);
    expect(restored.preRestoreKey).toContain("-pre-restore/");
    expect(restored.appSecret).toBe("kept");
    expect(restored.warning).toBeUndefined();
    expect(count(join(data, "app.db"))).toBe(40);
    expect(loadEnvFile(join(instance, ".env")).APP_SECRET).toBe("current-key");
    expect(store.get("crm/production")!.backup!.lastRestore).toMatchObject({
      key: first.key,
      reason: "wiped by mistake",
    });
  });

  it("brings the backup's APP_SECRET only when asked, or when the key is fresh", async () => {
    const { backups, data, instance } = await setup();
    makeDb(join(data, "app.db"), 1).close();
    const r = await backups.backup("crm/production");
    writeEnvFile(join(instance, ".env"), { APP_SECRET: "rotated-key" });
    await Bun.sleep(1100);
    const kept = await backups.restore("crm/production", {
      key: r.key,
      trigger: "cli",
    });
    expect(kept.appSecret).toBe("kept");
    expect(kept.warning).toContain(
      "not the one this backup's data was sealed with",
    );
    await Bun.sleep(1100);
    const back = await backups.restore("crm/production", {
      key: r.key,
      withKey: true,
      trigger: "cli",
    });
    expect(back.appSecret).toBe("restored");
    expect(loadEnvFile(join(instance, ".env")).APP_SECRET).toBe("current-key");
  });

  it("restores the newest backup on a first deploy, and holds the schedule when it cannot", async () => {
    const { backups, store, data, instance } = await setup();
    makeDb(join(data, "app.db"), 7).close();
    await backups.backup("crm/production");
    // A new machine: an empty database, a freshly minted key.
    rmSync(join(data, "app.db"));
    writeFileSync(join(data, "app.db"), "");
    writeEnvFile(join(instance, ".env"), { APP_SECRET: "minted-now" });
    await Bun.sleep(1100);
    const outcome = await backups.autoRestore(
      "crm/production",
      new Date(),
      true,
    );
    expect(outcome.database).toMatch(/^restored from crm-production\/db\//);
    expect(outcome.appSecret).toBe("restored");
    expect(count(join(data, "app.db"))).toBe(7);
    expect(loadEnvFile(join(instance, ".env")).APP_SECRET).toBe("current-key");

    s3.failing = true;
    const blind = await backups.autoRestore("crm/production", new Date(), true);
    s3.failing = false;
    expect(blind.restorePending).toBe(true);
    expect(store.get("crm/production")!.backup!.restorePending).toBeDefined();
    await expect(
      backups.backup("crm/production", { trigger: "schedule" }),
    ).rejects.toThrow(/restore ... --dismiss|--dismiss/);
    const byHand = await backups.backup("crm/production");
    expect(byHand.pruneSuspended).toContain("restore pending");
    expect(await backups.dismiss("crm/production")).toEqual({
      dismissed: true,
    });
  });

  it("refuses to write into a prefix another machine writes, until it restored from it", async () => {
    const one = await setup("11111111-1111-4111-8111-111111111111");
    makeDb(join(one.data, "app.db"), 3).close();
    await one.backups.backup("crm/production");
    await one.state.update((s) => {
      s.machineId = "22222222-2222-4222-8222-222222222222";
    });
    await expect(one.backups.backup("crm/production")).rejects.toThrow(
      /another machine \(11111111/,
    );
    await Bun.sleep(1100);
    await one.backups.restore("crm/production", { trigger: "cli" });
    expect(one.store.get("crm/production")!.backup!.adopted).toBe(true);
    await Bun.sleep(1100);
    await one.backups.backup("crm/production");
  });

  it("runs a due backup on its tick and retention after it", async () => {
    const { backups, store, data } = await setup();
    makeDb(join(data, "app.db"), 2).close();
    await backups.setPolicy("crm/production", {
      retention: { keep: 1, keepTagged: false },
    });
    await backups.tick(new Date());
    const first = store.get("crm/production")!.backup!.last!;
    expect(first.trigger).toBe("schedule");
    await Bun.sleep(1100);
    // Not due again within the hour.
    await backups.tick(new Date());
    expect(store.get("crm/production")!.backup!.last!.key).toBe(first.key);
    await backups.backup("crm/production");
    expect((await backups.list("crm/production")).length).toBe(1);
    expect(backups.health.status).toBe("ok");
  });

  it("reports each app's backups in the host inventory's shape, state decided in the Go Bay's order", async () => {
    const { backups, store, data, link } = await setup();
    const now = new Date();
    const before = backups.inventoryFields(store.get("crm/production")!, now);
    expect(before).toMatchObject({
      backups: true,
      backup: {
        state: "never",
        policy: { enabled: true, onDeploy: false, prune: "bay" },
        notCovered: [".env (secrets)", expect.stringContaining("storage/")],
      },
    });
    expect(before.backup!.policy.schedule).toContain("cron 0 * * * *");
    expect(before.backup!.policy.sources).toMatchObject({
      enabled: "global",
      schedule: "global",
      keep: "builtin",
    });
    expect(before.backup!.nextAt).toBe(now.toISOString());
    expect(before.lastBackupAt).toBeUndefined();

    makeDb(join(data, "app.db"), 3).close();
    const r = await backups.backup("crm/production");
    const after = backups.inventoryFields(store.get("crm/production")!);
    expect(after).toMatchObject({
      backups: true,
      lastBackupAt: r.manifest.createdAt,
      backup: {
        state: "ok",
        target: { status: "ok" },
        last: {
          key: r.key,
          trigger: "manual",
          files: 1,
          databases: [{ path: "app.db", tables: 2 }],
        },
        catalog: { count: 1 },
      },
    });
    expect(after.backupStale).toBeUndefined();
    expect(Date.parse(after.backup!.nextAt!)).toBeGreaterThan(Date.now());
    expect(link.events().map((e) => e.kind)).toContain("backup.completed");
    expect(
      link.events().find((e) => e.kind === "backup.completed")?.data,
    ).toMatchObject({ app: "crm", env: "production", key: r.key });

    // Three hours on, an hourly schedule's last backup is stale.
    const later = new Date(Date.parse(r.manifest.createdAt) + 3 * 3600_000);
    const stale = backups.inventoryFields(store.get("crm/production")!, later);
    expect(stale.backupStale).toBe(true);
    expect(stale.backup!.state).toBe("stale");

    // A database the snapshot cannot read fails the backup itself.
    writeFileSync(
      join(data, "broken.db"),
      Buffer.concat([
        Buffer.from("SQLite format 3\0"),
        Buffer.alloc(4096, 0xff),
      ]),
    );
    await Bun.sleep(1100);
    const failed = await backups.backup("crm/production").then(
      () => undefined,
      (error: Error) => error,
    );
    expect(failed).toBeInstanceOf(Error);
    rmSync(join(data, "broken.db"));
    const failing = backups.inventoryFields(store.get("crm/production")!);
    expect(failing.backup!.state).toBe("failing");
    expect(failing.lastBackupError).toBeTruthy();
    expect(failing.backup!.failure).toMatchObject({
      stage: "backup",
      consecutive: 1,
    });
    expect(link.events().map((e) => e.kind)).toContain("backup.failed");

    await backups.setPolicy("crm/production", { enabled: false });
    expect(
      backups.inventoryFields(store.get("crm/production")!).backup!.state,
    ).toBe("off");

    await store.patch("crm/production", (a) => {
      a.static = true;
    });
    expect(backups.inventoryFields(store.get("crm/production")!)).toEqual({
      backups: false,
    });
  });

  it("reports stack services with a backup hook in the inventory, including lastVerify counts and failed restore tests (#Q5486)", async () => {
    const { backups, store } = await setup();
    const now = new Date("2026-12-18T12:00:00.000Z");

    // Compose service without a backup hook reports backups: false.
    await store.upsert({
      name: "lore.redis",
      env: "next",
      stack: "lore",
      service: "redis",
      serviceKind: "service",
      release: "",
      runtime: "image",
      static: false,
      domains: [],
      port: 0,
    });
    expect(backups.inventoryFields(store.get("lore.redis/next")!, now)).toEqual(
      { backups: false },
    );

    // Compose service with a postgres backup hook reports backups: true, policy, last dump, and verify.
    await store.upsert({
      name: "lore.db",
      env: "next",
      stack: "lore",
      service: "db",
      serviceKind: "service",
      release: "",
      runtime: "image",
      static: false,
      domains: [],
      port: 0,
      stackBackup: { postgres: { user: "lore", db: "lore" } },
      backup: {
        last: {
          at: "2026-12-18T11:30:00.000Z",
          key: "stacks/lore-next/db/2026-12-18T11-30-00.000Z.dump.gz",
          trigger: "schedule",
          rawBytes: 1024 * 1024,
          storedBytes: 256 * 1024,
          durationMs: 1200,
          databases: [],
        },
        lastVerify: {
          at: "2026-12-18T11:35:00.000Z",
          key: "stacks/lore-next/db/2026-12-18T11-30-00.000Z.dump.gz",
          ok: true,
          durationMs: 3400,
          counts: { tables: 42, foreignKeys: 18, indexes: 60, sequences: 12 },
        },
      },
    });

    const healthy = backups.inventoryFields(store.get("lore.db/next")!, now);
    expect(healthy).toMatchObject({
      backups: true,
      lastBackupAt: "2026-12-18T11:30:00.000Z",
      backup: {
        state: "ok",
        policy: { enabled: true },
        last: {
          at: "2026-12-18T11:30:00.000Z",
          kind: "postgres",
          storedBytes: 256 * 1024,
        },
        verify: {
          at: "2026-12-18T11:35:00.000Z",
          ok: true,
          durationMs: 3400,
          counts: { tables: 42, foreignKeys: 18, indexes: 60, sequences: 12 },
        },
        notCovered: [expect.stringContaining("volumes of db")],
      },
    });
    expect(healthy.backupStale).toBeUndefined();

    // Aging past the hourly schedule marks it stale.
    const later = new Date("2026-12-18T15:05:00.000Z");
    const stale = backups.inventoryFields(store.get("lore.db/next")!, later);
    expect(stale.backupStale).toBe(true);
    expect(stale.backup!.state).toBe("stale");

    // A failed restore test marks the backup state as failing even when the last dump succeeded.
    await store.patch("lore.db/next", (a) => {
      a.backup!.lastVerify = {
        at: "2026-12-18T11:45:00.000Z",
        key: "stacks/lore-next/db/2026-12-18T11-30-00.000Z.dump.gz",
        ok: false,
        error: "pg_restore exited 1",
        durationMs: 900,
      };
    });
    const failedVerify = backups.inventoryFields(
      store.get("lore.db/next")!,
      now,
    );
    expect(failedVerify.backup!.state).toBe("failing");
    expect(failedVerify.lastBackupError).toBe("pg_restore exited 1");
    expect(failedVerify.backup!.verify).toMatchObject({
      ok: false,
      error: "pg_restore exited 1",
      durationMs: 900,
    });

    // A ControlRefusal (e.g. verifying an app with no backup yet) does not
    // overwrite lastVerify or flip state from "never" to "failing".
    const beforeRefusal = backups.inventoryFields(
      store.get("crm/production")!,
      now,
    );
    expect(beforeRefusal.backup!.state).toBe("never");
    let verifyRefused = false;
    try {
      await backups.verify("crm/production");
    } catch {
      verifyRefused = true;
    }
    expect(verifyRefused).toBe(true);
    const afterRefusal = backups.inventoryFields(
      store.get("crm/production")!,
      now,
    );
    expect(afterRefusal.backup!.state).toBe("never");
    expect(afterRefusal.backup!.verify).toBeUndefined();
  });

  it("verifies the backup a backup-verify names, under Lore's restore key, and the newest without one", async () => {
    const { backups, store, data, link } = await setup();
    makeDb(join(data, "app.db"), 3).close();
    const first = await backups.backup("crm/production");
    await Bun.sleep(1100);
    const second = await backups.backup("crm/production");

    const chosen = await link.command("backup-verify", {
      app: "crm",
      environment: "production",
      restore: { key: first.key },
    });
    // MachineLink.run() already sends ack("running"); the handler itself only sends "done" (#Q5447).
    expect(chosen.acks).toEqual(["done"]);
    expect(chosen.outcome).toMatchObject({
      status: "done",
      backup: { key: first.key, ok: true },
    });
    expect(store.get("crm/production")!.backup!.lastVerify).toMatchObject({
      key: first.key,
      ok: true,
    });

    const newest = await link.command("backup-verify", {
      app: "crm",
      environment: "production",
    });
    expect(newest.outcome).toMatchObject({ backup: { key: second.key } });
    expect(
      backups.inventoryFields(store.get("crm/production")!).backup!.verify,
    ).toMatchObject({ key: second.key, ok: true });
    expect(
      link
        .events()
        .filter((e) => e.kind === "verify.passed")
        .map((e) => e.data?.key),
    ).toEqual([first.key, second.key]);
  });

  it("refuses a static site and an image app", async () => {
    const { backups, store } = await setup();
    await store.patch("crm/production", (a) => {
      a.runtime = "image";
    });
    await expect(backups.backup("crm/production")).rejects.toThrow(/image app/);
  });
});

describe("key isolation", () => {
  const parse = (apps: Record<string, unknown>) => {
    const config = Alepha.create().inject(ConfigStore);
    config.platform = "linux";
    return () => config.parse({ apps } as any);
  };
  it("refuses the backup key handed to apps, and overlapping prefixes in one bucket", () => {
    const backup = {
      endpoint: "https://s3.example.app",
      bucket: "b",
      accessKeyId: "K",
      secretAccessKey: "S",
    };
    expect(parse({ backup, storage: { ...backup } })).toThrow(
      /mint a separate key/,
    );
    expect(
      parse({
        backup,
        storage: { ...backup, accessKeyId: "K2", prefix: "apps" },
      }),
    ).toThrow(/overlapping prefixes/);
    expect(
      parse({ backup, storage: { ...backup, accessKeyId: "K2" } }),
    ).not.toThrow();
  });
});

describe("StorageMigrator", () => {
  it("moves the uploads under the keys the framework reads, then switches the app's .env", async () => {
    const { alepha, store, instance } = await setup();
    const storage = join(instance, "storage");
    mkdirSync(join(storage, "avatars"), { recursive: true });
    writeFileSync(join(storage, "avatars", "f1"), "png bytes");
    writeFileSync(
      join(storage, "avatars", "f1.meta.json"),
      JSON.stringify({ name: "me & you.png", type: "image/png" }),
    );
    writeEnvFile(join(instance, ".env"), {
      APP_SECRET: "k",
      STORAGE_PATH: storage,
    });
    const migrator = alepha.inject(StorageMigrator);
    expect(
      await migrator.migrate("crm/production", { dryRun: true }),
    ).toMatchObject({ files: 1 });
    const r = await migrator.migrate("crm/production");
    expect(r.to).toBe(`s3://${s3.bucket}/uploads/crm-production/`);
    const o = s3.objects.get("uploads/crm-production/avatars/f1")!;
    expect(Buffer.from(o.body).toString()).toBe("png bytes");
    expect(o.type).toBe("image/png");
    expect(decodeURIComponent(o.meta["x-amz-meta-name"]!)).toBe("me & you.png");
    expect(
      s3.requests
        .filter((q) => q.startsWith("PUT"))
        .every((q) => q.endsWith("storage-key")),
    ).toBe(true);
    const env = loadEnvFile(join(instance, ".env"));
    expect(env.STORAGE_PATH).toBeUndefined();
    expect(env).toMatchObject({
      S3_BUCKET_NAME: s3.bucket,
      S3_KEY_PREFIX: "uploads/crm-production",
      S3_ACCESS_KEY_ID: "storage-key",
    });
    expect(store.get("crm/production")!.storageBackend).toBe("s3");
    await expect(migrator.migrate("crm/production")).rejects.toThrow(
      /already live/,
    );
  });

  it("retries transient multipart part failures before failing (#Q5449)", async () => {
    const { alepha } = await setup();
    const migrator = alepha.inject(StorageMigrator) as unknown as {
      uploadPartWithRetry: (
        client: {
          uploadPart: (
            key: string,
            uploadId: string,
            chunk: Uint8Array,
            partNumber: number,
          ) => Promise<{ partNumber: number; etag: string }>;
        },
        key: string,
        uploadId: string,
        chunk: Uint8Array,
        partNumber: number,
      ) => Promise<{ partNumber: number; etag: string }>;
    };
    let attempts = 0;
    const part = await migrator.uploadPartWithRetry(
      {
        uploadPart: async (_k, _id, _c, n) => {
          attempts += 1;
          if (attempts < 3) throw new Error("transient 503");
          return { partNumber: n, etag: '"etag-1"' };
        },
      },
      "uploads/k",
      "uid-1",
      new Uint8Array([1, 2, 3]),
      1,
    );
    expect(attempts).toBe(3);
    expect(part).toEqual({ partNumber: 1, etag: '"etag-1"' });
  });
});

describe("Lore's restore payload", () => {
  it("flattens a restore sent in the host vocabulary, the copy's own keys winning", () => {
    expect(
      BackupCommands.flatRestore({
        app: "acme-shop",
        environment: "production",
        restore: { key: "k1", reason: "bad migration", dryRun: true, app: "x" },
      }),
    ).toEqual({
      key: "k1",
      reason: "bad migration",
      dryRun: true,
      app: "acme-shop",
      environment: "production",
    });
    const flat = { app: "a", environment: "e", key: "k" };
    expect(BackupCommands.flatRestore(flat)).toBe(flat);
  });
});

describe("S3 manifest signingKey (#Q5440)", () => {
  it("verifies old manifests after secretAccessKey changes when pinned, and refuses them unpinned", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bay-sign-"));
    try {
      const data = join(dir, "data");
      mkdirSync(data, { recursive: true });
      makeDb(join(data, "app.db"), 4).close();

      const oldSecret = "old-secret-access-key";
      const newSecret = "rotated-secret-access-key";

      const original = new S3Target({
        endpoint: s3.url,
        bucket: s3.bucket,
        prefix: "sign-test",
        region: "auto",
        accessKeyId: "k1",
        secretAccessKey: oldSecret,
      });
      const r = await new BackupStore(original).backup(
        "crm",
        "production",
        "crm-production",
        data,
        { trigger: "manual" },
      );

      // Rotating secretAccessKey without pinning signingKey orphans existing manifests.
      const unpinned = new S3Target({
        endpoint: s3.url,
        bucket: s3.bucket,
        prefix: "sign-test",
        region: "auto",
        accessKeyId: "k2",
        secretAccessKey: newSecret,
      });
      await expect(new BackupStore(unpinned).fetch(r.key)).rejects.toThrow(
        /not signed by this backup target's credentials/,
      );

      // Pinning the derived 64-char hex signingKey lets the rotated bucket key verify old manifests.
      const pinnedHex = S3Target.deriveS3SigningKey(oldSecret).toString("hex");
      expect(pinnedHex).toMatch(/^[0-9a-f]{64}$/);
      const pinned = new S3Target({
        endpoint: s3.url,
        bucket: s3.bucket,
        prefix: "sign-test",
        region: "auto",
        accessKeyId: "k2",
        secretAccessKey: newSecret,
        signingKey: pinnedHex,
      });
      expect(pinned.signingKey.equals(original.signingKey)).toBe(true);
      const { fetched, cleanup } = await new BackupStore(pinned).fetch(r.key);
      expect(fetched.manifest.app).toBe("crm");
      cleanup();

      expect(
        () =>
          new S3Target({
            endpoint: s3.url,
            bucket: s3.bucket,
            prefix: "sign-test",
            region: "auto",
            accessKeyId: "k2",
            secretAccessKey: newSecret,
            signingKey: "not-hex",
          }),
      ).toThrow(/64-character hex/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("warns in bay doctor on S3 targets without signingKey, without shadowing enabled warning, and stays silent on DirTarget", async () => {
    // The check's request to the target is the one thing here that waits on
    // more than this process (#Q6196): this target answers without one.
    class AnsweringS3Target extends S3Target {
      public override async probe(): Promise<void> {}
    }
    const baseS3 = {
      endpoint: s3.url,
      bucket: s3.bucket,
      prefix: "doc-test",
      accessKeyId: "k",
      secretAccessKey: "s",
    };
    const backupCheck = (alepha: Alepha) => {
      const doctor = alepha.inject(BayDoctor);
      const check = doctor.list().find((c) => c.name === "apps.backup")!;
      return doctor.runOne(check, { user: true });
    };
    const runDoctor = async (
      backupConfig: typeof baseS3 & { enabled: boolean; signingKey?: string },
    ) => {
      const dir = mkdtempSync(join(tmpdir(), "bay-doc-"));
      try {
        const alepha = Alepha.create();
        const config = alepha.inject(ConfigStore);
        config.platform = "linux";
        const cfgPath = join(dir, "config.json");
        writeFileSync(
          cfgPath,
          JSON.stringify({
            apps: {
              enabled: true,
              dataDir: join(dir, "apps-data"),
              backup: backupConfig,
            },
          }),
        );
        await config.load(cfgPath);
        const paths = alepha.inject(BayPaths);
        paths.forDoctor = () => ({
          mode: "user",
          config: cfgPath,
          state: join(dir, "state.json"),
          socket: join(dir, "control.sock"),
          pidFile: join(dir, "bay.pid"),
          dataDir: dir,
        });
        alepha.inject(BackupsDoctorChecks);
        alepha.inject(BackupTargetProvider).targetOverride =
          new AnsweringS3Target({ region: "auto", ...backupConfig });
        await alepha.start();
        return await backupCheck(alepha);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    const bothOffAndUnpinned = await runDoctor({ ...baseS3, enabled: false });
    expect(bothOffAndUnpinned.status).toBe("warn");
    expect(bothOffAndUnpinned.detail).toContain("scheduled backups are off");
    expect(bothOffAndUnpinned.detail).toContain("apps:backup:signingKey");

    const enabledUnpinned = await runDoctor({ ...baseS3, enabled: true });
    expect(enabledUnpinned.status).toBe("warn");
    expect(enabledUnpinned.detail).not.toContain("scheduled backups are off");
    expect(enabledUnpinned.detail).toContain("apps:backup:signingKey");

    const enabledPinned = await runDoctor({
      ...baseS3,
      enabled: true,
      signingKey: S3Target.deriveS3SigningKey("s").toString("hex"),
    });
    expect(enabledPinned.status).toBe("ok");

    // DirTarget uses .bay-backup-key, so apps:backup:signingKey is never warned about.
    const dirTargetRoot = mkdtempSync(join(tmpdir(), "bay-dirtarget-"));
    try {
      const alepha = Alepha.create();
      const config = alepha.inject(ConfigStore);
      config.platform = "linux";
      const cfgPath = join(dirTargetRoot, "config.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          apps: {
            enabled: true,
            backup: {
              enabled: true,
              target: "dir",
              path: join(dirTargetRoot, "bak"),
            },
          },
        }),
      );
      await config.load(cfgPath);
      const backups = alepha.inject(Backups);
      const dirTarget = new DirTarget(join(dirTargetRoot, "bak"));
      backups.targetOverride = dirTarget;
      const paths = alepha.inject(BayPaths);
      paths.forDoctor = () => ({
        mode: "user",
        config: cfgPath,
        state: join(dirTargetRoot, "state.json"),
        socket: join(dirTargetRoot, "control.sock"),
        pidFile: join(dirTargetRoot, "bay.pid"),
        dataDir: dirTargetRoot,
      });
      alepha.inject(BackupsDoctorChecks);
      await alepha.start();
      const check = await backupCheck(alepha);
      expect(check.detail).not.toContain("apps:backup:signingKey");
    } finally {
      rmSync(dirTargetRoot, { recursive: true, force: true });
    }
  });
});

describe("locked-delete tolerance (#Q5432)", () => {
  it("recognizes R2's ObjectLockedByBucketPolicy HTTP 409 error from Bun.S3Client", async () => {
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><Error><Code>ObjectLockedByBucketPolicy</Code><Message>Object is locked</Message></Error>`,
          { status: 409, headers: { "content-type": "application/xml" } },
        );
      },
    });
    try {
      const target = new S3Target({
        endpoint: `http://127.0.0.1:${srv.port}`,
        bucket: "locked-bucket",
        prefix: "host-1",
        region: "auto",
        accessKeyId: "k",
        secretAccessKey: "s",
      });
      let caught: unknown;
      try {
        await target.delete("stacks/lore-next/db/test.dump.gz.json");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      expect(S3Target.isLockedDeleteError(caught)).toBe(true);
      expect(S3Target.isLockedDeleteError(new Error("other"))).toBe(false);
    } finally {
      await srv.stop();
    }
  });

  it("skips locked app backups in BackupStore.prune without deleting data or failing older unlocked prunes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bay-lock-app-"));
    try {
      const data = join(dir, "data");
      mkdirSync(data, { recursive: true });
      makeDb(join(data, "app.db"), 3).close();
      const base = new DirTarget(join(dir, "bak"));
      const baseStore = new BackupStore(base);

      // Write 3 backups at distinct timestamps.
      const b1 = await baseStore.backup(
        "crm",
        "production",
        "crm-production",
        data,
        {
          trigger: "manual",
        },
      );
      await Bun.sleep(1100);
      const b2 = await baseStore.backup(
        "crm",
        "production",
        "crm-production",
        data,
        {
          trigger: "manual",
        },
      );
      await Bun.sleep(1100);
      const b3 = await baseStore.backup(
        "crm",
        "production",
        "crm-production",
        data,
        {
          trigger: "manual",
        },
      );

      // Lock b2 (simulating a bucket lock on newer backups), leave b1 unlocked.
      const b2Prefix = b2.key.slice(0, -"manifest.json".length);
      const deleteCalls: string[] = [];
      const lockedTarget: BackupTarget = {
        label: base.label,
        signingKey: base.signingKey,
        putFile: (k, p) => base.putFile(k, p),
        put: (k, b) => base.put(k, b),
        get: (k) => base.get(k),
        stream: (k) => base.stream(k),
        list: (p) => base.list(p),
        probe: () => base.probe(),
        async delete(key) {
          deleteCalls.push(key);
          if (key.startsWith(b2Prefix)) {
            const err = new Error("locked") as Error & { code: string };
            err.code = "ObjectLockedByBucketPolicy";
            throw err;
          }
          await base.delete(key);
        },
      };

      const lockedSeen: string[] = [];
      const removed = await new BackupStore(lockedTarget).prune(
        "crm-production",
        {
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
        },
        (entryKey) => lockedSeen.push(entryKey),
      );

      // b3 kept (newest), b2 deferred (manifest hit lock first -> data untouched), b1 pruned.
      expect(removed.map((e) => e.key)).toEqual([b1.key]);
      expect(lockedSeen).toEqual([b2.key]);
      // Manifest of b2 was attempted first and no data file of b2 was attempted after it.
      const b2Deletes = deleteCalls.filter((k) => k.startsWith(b2Prefix));
      expect(b2Deletes).toEqual([b2.key]);
      // b2 still intact on target (manifest + data); b1 gone; b3 intact.
      const remaining = (await baseStore.list("crm-production")).map(
        (e) => e.key,
      );
      expect(remaining).toEqual([b3.key, b2.key]);

      // Non-lock delete error still fails the prune.
      const brokenTarget: BackupTarget = {
        ...lockedTarget,
        async delete() {
          const err = new Error("AccessDenied") as Error & { code: string };
          err.code = "AccessDenied";
          throw err;
        },
      };
      await expect(
        new BackupStore(brokenTarget).prune("crm-production", {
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
        }),
      ).rejects.toThrow(/AccessDenied/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
