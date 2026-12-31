import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  generateHybridIdentity,
  generateX25519Identity,
  identityToRecipient,
} from "age-encryption";
import { Alepha } from "alepha";

import { AppStore } from "../src/apps/AppStore.ts";
import { Backups } from "../src/backups/Backups.ts";
import { BackupsDoctorChecks } from "../src/backups/BackupsDoctorChecks.ts";
import { type BackupTarget, DirTarget } from "../src/backups/BackupTarget.ts";
import {
  collectHostFiles,
  decryptHostTar,
  fetchVerifiedHostBackup,
  encryptHostTar,
  HostBackups,
  restoreHostTar,
} from "../src/backups/HostBackups.ts";
import { HostChangeNotifier } from "../src/backups/HostChangeNotifier.ts";
import { ConfigStore } from "../src/config/ConfigStore.ts";
import { StateStore } from "../src/config/StateStore.ts";
import { BayDoctor } from "../src/core/BayDoctor.ts";
import { BayPaths, type BayPathSet } from "../src/core/BayPaths.ts";
import { extractHostTar, packHostTar } from "../src/helpers/hostTar.ts";

const bin = join(import.meta.dir, "../src/bin/bay.ts");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bay-host-bak-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const makePaths = (root: string): BayPathSet => ({
  mode: "user",
  config: join(root, "config.json"),
  state: join(root, "state.json"),
  socket: join(root, "control.sock"),
  pidFile: join(root, "bay.pid"),
  dataDir: join(root, "data"),
});

async function runBay(
  args: string[],
  options: { env?: Record<string, string>; stdin?: Uint8Array } = {},
) {
  const proc = Bun.spawn(["bun", bin, ...args], {
    env: { ...process.env, ...options.env },
    stdin: options.stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

describe("hostTar (#Q5434)", () => {
  it("round-trips regular files including PAX long paths (>100 bytes)", () => {
    const longPath = `ingress/caddy/certificates/acme-v02.api.letsencrypt.org-directory/${"a".repeat(60)}.example.app/cert.pem`;
    expect(longPath.length).toBeGreaterThan(100);
    const tar = packHostTar([
      { path: "config.json", data: new TextEncoder().encode('{"a":1}') },
      { path: longPath, data: new TextEncoder().encode("CERT-DATA") },
    ]);
    const extracted = extractHostTar(tar);
    expect(extracted.map((e) => e.path)).toEqual(["config.json", longPath]);
    expect(new TextDecoder().decode(extracted[1]!.data)).toBe("CERT-DATA");
  });

  it("rejects path traversal and symlink entries", () => {
    expect(() =>
      packHostTar([{ path: "../etc/passwd", data: new Uint8Array([1]) }]),
    ).toThrow(/unsafe archive path/);

    // Craft a valid tar header with symlink typeflag "2".
    const header = new Uint8Array(1536); // 1 header + 2 zero blocks
    const enc = new TextEncoder();
    header.set(enc.encode("stacks/evil/link"), 0);
    header.set(enc.encode("0000777\0"), 100);
    header.set(enc.encode("0000000\0"), 108);
    header.set(enc.encode("0000000\0"), 116);
    header.set(enc.encode("00000000000\0"), 124);
    header.set(enc.encode("00000000000\0"), 136);
    header.fill(0x20, 148, 156);
    header[156] = "2".charCodeAt(0);
    header.set(enc.encode("ustar\0"), 257);
    header.set(enc.encode("00"), 263);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i]!;
    header.set(enc.encode(sum.toString(8).padStart(6, "0")), 148);
    header[154] = 0;
    header[155] = 0x20;
    expect(() => extractHostTar(header)).toThrow(/non-regular tar entry/);
  });
});

describe("HostBackups (#Q5434)", () => {
  it("packs config, state, apps' .env, stacks, and ingress while skipping data/, releases/, .backups/, temp dirs, symlinks, and sockets", async () => {
    const srcRoot = join(dir, "src");
    const paths = makePaths(srcRoot);
    mkdirSync(srcRoot, { recursive: true });
    writeFileSync(paths.config, '{"apps":{"enabled":true}}');
    writeFileSync(paths.state, '{"apps":{}}');

    // App files: only .env should be packed, never data/ or releases/ or storage/.
    const appDir = join(paths.dataDir, "apps", "lore-next");
    mkdirSync(join(appDir, "data"), { recursive: true });
    mkdirSync(join(appDir, "releases", "r1"), { recursive: true });
    mkdirSync(join(appDir, "storage"), { recursive: true });
    writeFileSync(join(appDir, ".env"), "APP_SECRET=topsecret\n");
    writeFileSync(join(appDir, "data", "app.db"), "sqlite-bytes");
    writeFileSync(join(appDir, "releases", "r1", "server.js"), "js-code");
    writeFileSync(join(appDir, "storage", "blob1"), "upload");

    // Stack files: keep .owner, .env, registries.json, revisions/1/compose.yaml;
    // skip .backups/, revisions/.incoming-123/, revisions/.dry-run/, and symlinks.
    const stackDir = join(paths.dataDir, "stacks", "lore-next");
    mkdirSync(join(stackDir, "revisions", "1"), { recursive: true });
    mkdirSync(join(stackDir, "revisions", ".incoming-abc"), {
      recursive: true,
    });
    mkdirSync(join(stackDir, "revisions", ".dry-run"), { recursive: true });
    mkdirSync(join(stackDir, ".backups"), { recursive: true });
    writeFileSync(join(stackDir, ".owner"), "lore/next\n");
    writeFileSync(join(stackDir, ".env"), "PG_PASS=secret\n");
    writeFileSync(join(stackDir, "registries.json"), "[]");
    writeFileSync(
      join(stackDir, "revisions", "1", "compose.yaml"),
      "services: {}\n",
    );
    writeFileSync(
      join(stackDir, "revisions", ".incoming-abc", "compose.yaml"),
      "tmp",
    );
    writeFileSync(join(stackDir, "revisions", ".dry-run", "x"), "tmp");
    writeFileSync(join(stackDir, ".backups", "temp.dump"), "tmp");
    symlinkSync(paths.config, join(stackDir, "symlink.txt"));

    // Ingress: regular files packed, Unix socket skipped.
    const caddyAdmin = join(paths.dataDir, "ingress", "caddy", "admin");
    const cfDir = join(paths.dataDir, "ingress", "cloudflared");
    mkdirSync(caddyAdmin, { recursive: true });
    mkdirSync(cfDir, { recursive: true });
    writeFileSync(join(cfDir, "token"), "cf-tunnel-token");

    const sockPath = join(caddyAdmin, "admin.sock");
    const sockServer = createServer();
    await new Promise<void>((resolve) => sockServer.listen(sockPath, resolve));
    try {
      const files = collectHostFiles(paths, paths.dataDir);
      const names = files.map((f) => f.path);
      expect(names).toEqual([
        "apps/lore-next/.env",
        "config.json",
        "ingress/cloudflared/token",
        "stacks/lore-next/.env",
        "stacks/lore-next/.owner",
        "stacks/lore-next/registries.json",
        "stacks/lore-next/revisions/1/compose.yaml",
        "state.json",
      ]);
      expect(names.some((n) => n.includes("data/"))).toBe(false);
      expect(names.some((n) => n.includes("releases/"))).toBe(false);
      expect(names.some((n) => n.includes(".backups"))).toBe(false);
      expect(names.some((n) => n.includes(".incoming-"))).toBe(false);
      expect(names.some((n) => n.includes(".dry-run"))).toBe(false);
      expect(names.some((n) => n.includes("admin.sock"))).toBe(false);
      expect(names.some((n) => n.includes("symlink.txt"))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => sockServer.close(() => resolve()));
    }
  });

  it("encrypts to an age key, signs manifest, verifies, restores with 0600/0700 perms and resets missing-release apps", async () => {
    const identity = await generateX25519Identity();
    const recipient = await identityToRecipient(identity);

    const srcRoot = join(dir, "host-a");
    const srcPaths = makePaths(srcRoot);
    mkdirSync(srcPaths.dataDir, { recursive: true });
    mkdirSync(join(srcPaths.dataDir, "apps", "lore-next"), {
      recursive: true,
    });
    mkdirSync(join(srcPaths.dataDir, "stacks", "lore-next", "revisions", "4"), {
      recursive: true,
    });
    writeFileSync(
      join(srcPaths.dataDir, "apps", "lore-next", ".env"),
      "SIGIL_KEY=secret-sigil\n",
    );
    writeFileSync(
      join(
        srcPaths.dataDir,
        "stacks",
        "lore-next",
        "revisions",
        "4",
        "compose.yaml",
      ),
      "services:\n  db:\n    image: postgres:17-alpine\n",
    );
    writeFileSync(
      srcPaths.config,
      JSON.stringify({
        apps: {
          enabled: true,
          backup: { enabled: true, hostRecipient: recipient },
        },
      }),
    );
    writeFileSync(
      srcPaths.state,
      JSON.stringify({
        apps: {
          "lore.web/next": {
            name: "lore.web",
            env: "next",
            runtime: "bun",
            static: false,
            release: "r42",
            replicas: [{ slot: 0, port: 41000 }],
            slot: "blue",
          },
          "lore.db/next": {
            name: "lore.db",
            env: "next",
            runtime: "image",
            static: false,
            release: "revision 4",
          },
          "docs/production": {
            name: "docs",
            env: "production",
            runtime: "static",
            static: true,
            release: "r9",
          },
        },
      }),
    );

    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(srcPaths.config);
    // hostRecipient is a public key, NOT masked as a secret.
    expect(config.isSecret("apps:backup:hostRecipient")).toBe(false);
    // Invalid bech32 checksum is refused by ConfigStore.parse.
    expect(() =>
      config.parse({
        apps: { backup: { hostRecipient: `age1${"a".repeat(58)}` } },
      }),
    ).toThrow(/apps:backup:hostRecipient: the age public key is not valid/);
    // A hardware key is named as such, not as a broken one (#Q6383).
    expect(() =>
      config.parse({
        apps: { backup: { hostRecipient: "age1tag1qqqqqqqq" } },
      }),
    ).toThrow(/apps:backup:hostRecipient: .*hardware and plugin keys/);

    await alepha.inject(StateStore).load(srcPaths.state);
    const target = new DirTarget(join(dir, "bucket"));
    alepha.inject(Backups).targetOverride = target;
    const hostBackups = alepha.inject(HostBackups);
    hostBackups.usePaths(srcPaths);

    const backup = await hostBackups.backup("manual");
    expect(backup.key).toMatch(/^host\/.*\.tar\.age$/);
    expect(backup.files).toBe(4);
    expect(alepha.inject(StateStore).current.hostBackup?.last?.key).toBe(
      backup.key,
    );

    // Fetch with manifest signature + sha256 verification, then decrypt and restore onto empty Bay.
    const verified = await fetchVerifiedHostBackup(target);
    expect(verified.key).toBe(backup.key);
    const plainTar = await decryptHostTar(verified.ciphertext, identity);

    const destRoot = join(dir, "host-b");
    const destPaths = makePaths(destRoot);
    const restored = restoreHostTar(plainTar, destPaths);
    expect(restored.files).toEqual([
      "apps/lore-next/.env",
      "config.json",
      "stacks/lore-next/revisions/4/compose.yaml",
      "state.json",
    ]);
    // Non-image, non-static app without `current` symlink has release/replicas/slot reset;
    // image app and static site stay untouched.
    expect(restored.resetApps).toEqual(["lore.web/next"]);

    const restoredState = JSON.parse(readFileSync(destPaths.state, "utf8"));
    expect(restoredState.apps["lore.web/next"].release).toBe("");
    expect(restoredState.apps["lore.web/next"].replicas).toBeUndefined();
    expect(restoredState.apps["lore.web/next"].slot).toBeUndefined();
    expect(restoredState.apps["lore.db/next"].release).toBe("revision 4");
    expect(restoredState.apps["docs/production"].release).toBe("r9");

    // Restored files are 0600, directories are 0700.
    expect(statSync(destPaths.config).mode & 0o777).toBe(0o600);
    expect(statSync(destPaths.state).mode & 0o777).toBe(0o600);
    const envDest = join(destPaths.dataDir, "apps", "lore-next", ".env");
    expect(statSync(envDest).mode & 0o777).toBe(0o600);
    expect(
      statSync(join(destPaths.dataDir, "apps", "lore-next")).mode & 0o777,
    ).toBe(0o700);
    expect(readFileSync(envDest, "utf8")).toBe("SIGIL_KEY=secret-sigil\n");

    // Refuses overwrite without --force.
    expect(() => restoreHostTar(plainTar, destPaths)).toThrow(/--force/);
    expect(() =>
      restoreHostTar(plainTar, destPaths, { force: true }),
    ).not.toThrow();
  });

  it("accepts a post-quantum recipient (age1pq1...), age-keygen's default since age 1.4, and decrypts with its identity (#Q5858)", async () => {
    const identity = await generateHybridIdentity();
    const recipient = await identityToRecipient(identity);
    expect(recipient.startsWith("age1pq1")).toBe(true);

    const config = Alepha.create().inject(ConfigStore);
    const parsed = config.parse({
      apps: { backup: { hostRecipient: recipient } },
    });
    expect(parsed.apps.backup.hostRecipient).toBe(recipient);
    // A corrupted PQ recipient is still refused, by its bech32 checksum.
    const last = recipient.endsWith("q") ? "p" : "q";
    expect(() =>
      config.parse({
        apps: { backup: { hostRecipient: `${recipient.slice(0, -1)}${last}` } },
      }),
    ).toThrow(/apps:backup:hostRecipient/);

    const tar = packHostTar([
      { path: "config.json", data: new TextEncoder().encode("{}") },
    ]);
    const ciphertext = await encryptHostTar(tar, recipient);
    expect(await decryptHostTar(ciphertext, `${identity}\n`)).toEqual(tar);
  });

  it("prunes host backups manifest-first with locked-delete tolerance", async () => {
    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    const cfgPath = join(dir, "config.json");
    writeFileSync(cfgPath, JSON.stringify({ apps: { enabled: true } }));
    await config.load(cfgPath);
    await alepha.inject(StateStore).load(join(dir, "state.json"));

    const base = new DirTarget(join(dir, "bucket-lock"));
    // Two backups on the same day -> daily:30 drops the older same-day one (locked),
    // and an older same-day backup from 2 days ago (unlocked) is pruned.
    const putHost = async (stamp: string) => {
      const k = `host/${stamp}.tar.age`;
      await base.put(k, new Uint8Array(128));
      await base.put(`${k}.json`, "{}");
      return k;
    };
    const oldSameDay = await putHost("2026-12-10T01-00-00.000Z");
    const keptOldDay = await putHost("2026-12-10T03-00-00.000Z");
    const lockedSameDay = await putHost("2026-12-17T01-00-00.000Z");
    const newest = await putHost("2026-12-17T03-00-00.000Z");

    const deletes: string[] = [];
    const lockedTarget: BackupTarget = {
      label: base.label,
      signingKey: base.signingKey,
      putFile: (k, p) => base.putFile(k, p),
      put: (k, b) => base.put(k, b),
      get: (k) => base.get(k),
      stream: (k) => base.stream(k),
      list: (p) => base.list(p),
      probe: () => base.probe(),
      async delete(k) {
        deletes.push(k);
        if (k === lockedSameDay || k === `${lockedSameDay}.json`) {
          const err = new Error("locked") as Error & { code: string };
          err.code = "ObjectLockedByBucketPolicy";
          throw err;
        }
        await base.delete(k);
      },
    };
    alepha.inject(Backups).targetOverride = lockedTarget;
    const hostBackups = alepha.inject(HostBackups);
    const pruned = await hostBackups.prune(
      new Date("2026-12-18T00:00:00.000Z"),
    );
    expect(pruned).toBe(1); // oldSameDay pruned, lockedSameDay deferred
    expect(deletes.filter((k) => k.startsWith(lockedSameDay))).toEqual([
      `${lockedSameDay}.json`,
    ]);
    expect(await base.get(lockedSameDay)).toBeDefined();
    expect(await base.get(`${lockedSameDay}.json`)).toBeDefined();
    expect(await base.get(oldSameDay)).toBeUndefined();
    expect(await base.get(keptOldDay)).toBeDefined();
    expect(await base.get(newest)).toBeDefined();
  });

  it("debounces change-triggered host backups and ignores StateStore ticks", async () => {
    const identity = await generateX25519Identity();
    const recipient = await identityToRecipient(identity);
    const root = join(dir, "debounce");
    const paths = makePaths(root);
    mkdirSync(paths.dataDir, { recursive: true });
    writeFileSync(
      paths.config,
      JSON.stringify({
        apps: {
          enabled: true,
          backup: { enabled: true, hostRecipient: recipient },
        },
      }),
    );
    writeFileSync(paths.state, "{}");

    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(paths.config);
    const state = alepha.inject(StateStore);
    await state.load(paths.state);
    alepha.inject(Backups).targetOverride = new DirTarget(join(dir, "deb-bak"));
    const hostBackups = alepha.inject(HostBackups);
    hostBackups.usePaths(paths);
    hostBackups.debounceMs = 60;
    // Counted as asked for: a second one started while the first runs is
    // refused, and would leave no trace in the list.
    const asked: string[] = [];
    const backup = hostBackups.backup.bind(hostBackups);
    hostBackups.backup = (trigger?: string) => {
      asked.push(trigger ?? "manual");
      return backup(trigger);
    };

    // Metrics/state ticks do NOT trigger a host backup.
    await state.update((s) => {
      s.metrics.inventoryAt = new Date().toISOString();
    });
    await Bun.sleep(100);
    expect((await hostBackups.list()).length).toBe(0);

    // Multiple rapid mutations coalesce into a single backup.
    const notifier = alepha.inject(HostChangeNotifier);
    notifier.notify("app-env:a");
    notifier.notify("stack-vars:b");
    // Packing, encrypting and writing it takes as long as the machine needs.
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && (await hostBackups.list()).length === 0) {
      await Bun.sleep(20);
    }
    expect((await hostBackups.list()).length).toBe(1);
    // And no second one a debounce window later.
    await Bun.sleep(150);
    expect((await hostBackups.list()).length).toBe(1);
    expect(asked).toEqual(["change:stack-vars:b"]);

    // Disabling apps:backup:enabled cancels an armed debounce timer.
    // Armed for longer than writing the config takes on a loaded machine.
    hostBackups.debounceMs = 1_000;
    notifier.notify("app-env:c");
    expect(hostBackups["debounceTimer"]).toBeDefined();
    await config.set(paths.config, "apps:backup:enabled", false);
    await config.reload();
    // The timer would find backups off and do nothing: it has to be gone.
    expect(hostBackups["debounceTimer"]).toBeUndefined();
    await Bun.sleep(1_200);
    expect((await hostBackups.list()).length).toBe(1);
    expect(asked.length).toBe(1);
  }, 30_000);

  it("reads hostBackup.last from state.json on disk in bay doctor even before StateStore.load", async () => {
    const identity = await generateX25519Identity();
    const recipient = await identityToRecipient(identity);
    const root = mkdtempSync(join(dir, "doc-disk-"));
    const paths = makePaths(root);
    writeFileSync(
      paths.config,
      JSON.stringify({
        apps: {
          enabled: true,
          backup: {
            enabled: true,
            target: "dir",
            path: join(root, "bak"),
            hostRecipient: recipient,
          },
        },
      }),
    );
    writeFileSync(
      paths.state,
      JSON.stringify({
        hostBackup: {
          last: {
            at: "2026-12-18T00:00:00.000Z",
            key: "host/2026-12-18T00-00-00.000Z.tar.age",
            trigger: "manual",
            bytes: 100,
            storedBytes: 120,
            files: 5,
          },
        },
      }),
    );
    const alepha = Alepha.create();
    const config = alepha.inject(ConfigStore);
    config.platform = "linux";
    await config.load(paths.config);
    // Deliberately do NOT call StateStore.load — simulates CLI `bay doctor`.
    alepha.inject(Backups).targetOverride = new DirTarget(join(root, "bak"));
    const bayPaths = alepha.inject(BayPaths);
    bayPaths.forDoctor = () => paths;
    alepha.inject(BackupsDoctorChecks);
    await alepha.start();
    const report = await alepha.inject(BayDoctor).run({ user: true });
    const check = report.checks.find((c) => c.name === "apps.hostBackup")!;
    expect(check.status).toBe("ok");
    expect(check.detail).toContain("last 2026-12-18T00:00:00.000Z (5 files)");
  });

  it("omits .env from Backups.notCovered when hostRecipient is set and reports hostBackup status in bay doctor", async () => {
    const identity = await generateX25519Identity();
    const recipient = await identityToRecipient(identity);

    const runCheck = async (withRecipient: boolean) => {
      const root = mkdtempSync(join(dir, "cov-"));
      const paths = makePaths(root);
      writeFileSync(
        paths.config,
        JSON.stringify({
          apps: {
            enabled: true,
            backup: {
              enabled: true,
              target: "dir",
              path: join(root, "bak"),
              ...(withRecipient ? { hostRecipient: recipient } : {}),
            },
          },
        }),
      );
      const alepha = Alepha.create();
      const config = alepha.inject(ConfigStore);
      config.platform = "linux";
      await config.load(paths.config);
      await alepha.inject(StateStore).load(paths.state);
      const backups = alepha.inject(Backups);
      backups.targetOverride = new DirTarget(join(root, "bak"));
      const store = alepha.inject(AppStore);
      await store.upsert({
        name: "crm",
        env: "production",
        domains: [],
        release: "r1",
        port: 40000,
        runtime: "bun",
        static: false,
      });
      const inv = backups.inventoryFields(store.get("crm/production")!);
      const bayPaths = alepha.inject(BayPaths);
      bayPaths.forDoctor = () => paths;
      alepha.inject(BackupsDoctorChecks);
      await alepha.start();
      const report = await alepha.inject(BayDoctor).run({ user: true });
      const check = report.checks.find((c) => c.name === "apps.hostBackup")!;
      return { notCovered: inv.backup!.notCovered!, check };
    };

    const without = await runCheck(false);
    expect(without.notCovered).toContain(".env (secrets)");
    expect(without.check.status).toBe("warn");

    const withRec = await runCheck(true);
    expect(withRec.notCovered).not.toContain(".env (secrets)");
    expect(withRec.check.status).toBe("ok");
  });

  it("CLI bay host restore refuses running Bay, restores from local .tar.age with --identity, and restores pre-decrypted tar from stdin (-)", async () => {
    const identity = await generateX25519Identity();
    const recipient = await identityToRecipient(identity);
    const idFile = join(dir, "identity.txt");
    writeFileSync(idFile, `# host key\n${identity}\n`, { mode: 0o600 });

    const tar = packHostTar([
      {
        path: "config.json",
        data: new TextEncoder().encode('{"metrics":{"interval":"2m"}}'),
      },
      { path: "state.json", data: new TextEncoder().encode('{"apps":{}}') },
      {
        path: "apps/demo-prod/.env",
        data: new TextEncoder().encode("SECRET=42\n"),
      },
    ]);
    const enc = new (await import("age-encryption")).Encrypter();
    enc.addRecipient(recipient);
    const tarAge = await enc.encrypt(tar);
    const tarAgeFile = join(dir, "host.tar.age");
    writeFileSync(tarAgeFile, tarAge);

    // 1. Restore from local .tar.age + --identity onto empty BAY_HOME.
    const home1 = join(dir, "home1");
    mkdirSync(home1, { recursive: true });
    const res1 = await runBay(
      ["host", "restore", "--user", "--identity", idFile, "--file", tarAgeFile],
      { env: { BAY_HOME: home1, HOME: home1, XDG_CONFIG_HOME: home1 } },
    );
    expect(res1.code).toBe(0);
    expect(res1.stdout).toContain("restored 3 files");
    expect(
      readFileSync(join(home1, "data", "apps", "demo-prod", ".env"), "utf8"),
    ).toBe("SECRET=42\n");

    // 2. Restore pre-decrypted tar piped on stdin (`--file -`, no `--identity`).
    const home2 = join(dir, "home2");
    mkdirSync(home2, { recursive: true });
    const res2 = await runBay(["host", "restore", "--user", "--file", "-"], {
      env: { BAY_HOME: home2, HOME: home2, XDG_CONFIG_HOME: home2 },
      stdin: tar,
    });
    expect(res2.code).toBe(0);
    expect(res2.stdout).toContain("restored 3 files");
    expect(readFileSync(join(home2, "config", "config.json"), "utf8")).toBe(
      '{"metrics":{"interval":"2m"}}',
    );

    // 3. Refuses while Bay is running.
    const home3 = join(dir, "home3");
    mkdirSync(home3, { recursive: true });
    const env3 = { BAY_HOME: home3, HOME: home3, XDG_CONFIG_HOME: home3 };
    const daemon = Bun.spawn(["bun", bin, "start", "--user", "--foreground"], {
      env: { ...process.env, ...env3 },
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      const deadline = Date.now() + 10_000;
      while (
        !existsSync(join(home3, "data", "control.sock")) &&
        Date.now() < deadline
      ) {
        await Bun.sleep(50);
      }
      await Bun.sleep(200);
      const blocked = await runBay(
        ["host", "restore", "--user", "--force", "--file", "-"],
        { env: env3, stdin: tar },
      );
      expect(blocked.code).not.toBe(0);
      expect(blocked.stdout + blocked.stderr).toContain("Bay is running");
    } finally {
      daemon.kill("SIGTERM");
      await daemon.exited;
    }
  }, 30_000);
});
