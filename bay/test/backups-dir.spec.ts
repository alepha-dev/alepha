import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Alepha } from "alepha";

import { AppStore } from "../src/apps/AppStore.ts";
import { AppSupervisor } from "../src/apps/AppSupervisor.ts";
import { Backups } from "../src/backups/Backups.ts";
import { BackupsDoctorChecks } from "../src/backups/BackupsDoctorChecks.ts";
import { DirTarget } from "../src/backups/BackupTarget.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { loadEnvFile, writeEnvFile } from "../src/helpers/appEnv.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bay-backups-dir-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const rows = (path: string) => {
  const db = new Database(path, { readonly: true });
  try {
    return (db.query("SELECT count(*) c FROM items").get() as { c: number }).c;
  } finally {
    db.close(true);
  }
};

const fill = (path: string, n: number) => {
  mkdirSync(join(path, ".."), { recursive: true });
  const db = new Database(path, { create: true });
  db.run("CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, v TEXT)");
  for (let i = 0; i < n; i++) db.run("INSERT INTO items (v) VALUES ('x')");
  db.close(true);
};

const setup = async () => {
  const root = join(dir, "apps");
  const target = join(dir, "backups");
  const configPath = join(dir, "config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      apps: {
        enabled: true,
        dataDir: root,
        backup: { enabled: true, target: "dir", path: target },
      },
    }),
  );
  const alepha = Alepha.create();
  const config = alepha.inject(ConfigStore);
  config.platform = "linux";
  await config.load(configPath);
  const state = alepha.inject(StateStore);
  await state.load(join(dir, "state.json"));
  await state.update((s) => {
    s.machineId = "11111111-1111-4111-8111-111111111111";
  });
  alepha.inject(AppSupervisor).use(root);
  const store = alepha.inject(AppStore);
  await store.upsert({
    name: "crm",
    env: "production",
    domains: [],
    release: "r1",
    port: 3000,
    runtime: "node",
    static: false,
    stopped: true,
  });
  const instance = join(root, "apps", "crm-production");
  mkdirSync(join(instance, "data"), { recursive: true });
  writeEnvFile(join(instance, ".env"), { APP_SECRET: "sealed-with" });
  return {
    backups: alepha.inject(Backups),
    store,
    target,
    instance,
    data: join(instance, "data"),
  };
};

describe("a folder as the backup target", () => {
  it("backs up, lists, restores at a time and dry-runs, with the folder alone", async () => {
    const { backups, target, data, instance } = await setup();
    expect(backups.target()?.target.label).toBe(`dir://${target}`);
    fill(join(data, "app.db"), 10);
    const first = await backups.backup("crm/production");
    expect(
      existsSync(
        join(target, first.key.replace(/manifest\.json$/, "files/app.db.gz")),
      ),
    ).toBe(true);
    expect(statSync(join(target, ".bay-backup-key")).mode & 0o777).toBe(0o600);

    fill(join(data, "app.db"), 5);
    await Bun.sleep(1100);
    const second = await backups.backup("crm/production", {
      trigger: "manual",
      tag: "later",
    });
    expect((await backups.list("crm/production")).map((b) => b.key)).toEqual([
      second.key,
      first.key,
    ]);

    const dry = await backups.restore("crm/production", {
      at: first.manifest.createdAt,
      dryRun: true,
      trigger: "cli",
    });
    expect(dry).toMatchObject({ dryRun: true, key: first.key });
    expect(rows(join(data, "app.db"))).toBe(15);

    await Bun.sleep(1100);
    const restored = await backups.restore("crm/production", {
      at: first.manifest.createdAt,
      trigger: "cli",
    });
    expect(restored.key).toBe(first.key);
    expect(restored.preRestoreKey).toContain("-pre-restore/");
    expect(rows(join(data, "app.db"))).toBe(10);
    expect(loadEnvFile(join(instance, ".env")).APP_SECRET).toBe("sealed-with");
  });

  it("brings APP_SECRET back on a first deploy onto a fresh machine", async () => {
    const { backups, data, instance } = await setup();
    fill(join(data, "app.db"), 3);
    await backups.backup("crm/production");
    rmSync(join(data, "app.db"));
    writeFileSync(join(data, "app.db"), "");
    writeEnvFile(join(instance, ".env"), { APP_SECRET: "minted-now" });
    await Bun.sleep(1100);
    const outcome = await backups.autoRestore(
      "crm/production",
      new Date(),
      true,
    );
    expect(outcome.appSecret).toBe("restored");
    expect(rows(join(data, "app.db"))).toBe(3);
    expect(loadEnvFile(join(instance, ".env")).APP_SECRET).toBe("sealed-with");
  });

  it("refuses a manifest written without the folder's key, and prunes by retention", async () => {
    const { backups, target, data } = await setup();
    fill(join(data, "app.db"), 1);
    await backups.setPolicy("crm/production", {
      retention: { keep: 1, keepTagged: false },
    });
    const first = await backups.backup("crm/production");
    const manifest = join(target, first.key);
    const signed = readFileSync(manifest, "utf8");
    writeFileSync(join(target, ".bay-backup-key"), "0".repeat(64));
    // A new target reads the key again, as a new machine would.
    const other = new DirTarget(target);
    expect(other.signingKey.equals(backups.target()!.target.signingKey)).toBe(
      false,
    );
    expect(signed).toMatch(/"trigger":\s*"manual"/);
    writeFileSync(
      manifest,
      signed.replace(/"trigger":\s*"manual"/, '"trigger": "schedule"'),
    );
    await expect(
      backups.restore("crm/production", {
        key: first.key,
        dryRun: true,
        trigger: "cli",
      }),
    ).rejects.toThrow(/not signed/);
    writeFileSync(manifest, signed);
    await Bun.sleep(1100);
    const second = await backups.backup("crm/production");
    expect((await backups.list("crm/production")).map((b) => b.key)).toEqual([
      second.key,
    ]);
    // Pruning leaves no empty folder behind.
    expect(
      existsSync(join(target, first.key.replace(/\/manifest\.json$/, ""))),
    ).toBe(false);
  });

  it("keeps every key inside the folder", async () => {
    const t = new DirTarget(join(dir, "t"));
    for (const key of ["../x", "/abs", "a//b", "a/./b", ".bay-backup-key"])
      await expect(t.put(key, "x")).rejects.toThrow(/not a backup key/);
    await t.put("a/b", "x");
    expect(await t.get("a/b")).toEqual(new TextEncoder().encode("x"));
    expect(await t.get("a/c")).toBeUndefined();
    expect((await t.list("a/")).map((o) => o.key)).toEqual(["a/b"]);
    await t.probe();
  });
});

describe("the folder target's configuration and doctor check", () => {
  const parse = (apps: Record<string, unknown>) => () => {
    const config = Alepha.create().inject(ConfigStore);
    config.platform = "linux";
    return config.parse({ apps } as never);
  };

  it("refuses a relative folder, or one inside or around the apps' data", () => {
    expect(parse({ backup: { target: "dir", path: "backups" } })).toThrow(
      /absolute/,
    );
    expect(
      parse({
        dataDir: "/srv/bay",
        backup: { target: "dir", path: "/srv/bay/backups" },
      }),
    ).toThrow(/another disk/);
    expect(
      parse({ dataDir: "/srv/bay", backup: { target: "dir", path: "/srv" } }),
    ).toThrow(/another disk/);
    expect(
      parse({
        dataDir: "/srv/bay",
        backup: { target: "dir", path: "/mnt/backup/bay" },
      }),
    ).not.toThrow();
  });

  it("fails a folder on the apps' own filesystem, and reports free space", () => {
    const same = BackupsDoctorChecks.checkDirTarget(
      join(dir, "not-yet", "backups"),
      join(dir, "apps"),
    );
    expect(same.status).toBe("fail");
    expect(same.detail).toMatch(/same filesystem .* GiB free$/);
    // /dev is a filesystem of its own on Linux and macOS alike.
    const other = BackupsDoctorChecks.checkDirTarget("/dev", dir);
    expect(other.status).toBe("ok");
  });
});
