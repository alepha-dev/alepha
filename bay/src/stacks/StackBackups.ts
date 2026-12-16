import { Database } from "bun:sqlite";
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  chownSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

import { $inject } from "alepha";
import { $logger } from "alepha/logger";

import { type AppRecord, appKey, stackProject } from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { containerName } from "../apps/DockerClient.ts";
import { Backups } from "../backups/Backups.ts";
import type { BackupTarget } from "../backups/BackupTarget.ts";
import { ControlRefusal } from "../control/ControlServer.ts";
import { Ledger } from "../daemon/Ledger.ts";
import { compose, composeCommand } from "./compose.ts";
import { Stacks, stackKey } from "./Stacks.ts";
import type { StackBackup } from "./xlore.ts";

/** Dumps kept per service; the oldest go first. */
export const KEEP_SERVICE_DUMPS = 14;

/** A service dump's manifest, signed with the target's key: a restore refuses any other. */
export interface ServiceDumpManifest {
  stack: string;
  env: string;
  service: string;
  kind: "postgres" | "sqlite" | "command";
  at: string;
  /** The dump's own bytes and digest, before compression. */
  bytes: number;
  sha256: string;
  /** What the dump leaves out, for whoever restores it. */
  excludes: string[];
  signature: string;
}

const kindOf = (hook: StackBackup): ServiceDumpManifest["kind"] =>
  "postgres" in hook ? "postgres" : "sqlite" in hook ? "sqlite" : "command";

const signed = (m: Omit<ServiceDumpManifest, "signature">, key: Buffer) =>
  createHmac("sha256", key)
    .update(
      JSON.stringify([
        m.stack,
        m.env,
        m.service,
        m.kind,
        m.at,
        m.bytes,
        m.sha256,
        m.excludes,
      ]),
    )
    .digest("hex");

/**
 * Backups of the services Compose runs (`x-lore.backup`), on the same
 * target as the apps' and beside them, under
 * `stacks/<project>/<service>/`:
 *
 * - `postgres`: `pg_dump` in its custom format inside the container,
 *   checked with `pg_restore --list` before it is kept, and restored with
 *   `pg_restore --clean --if-exists` in one transaction, so a restore that
 *   fails halfway leaves the database as it was;
 * - `sqlite`: the file in the service's named volume, copied from the host
 *   with `VACUUM INTO` (consistent while the service writes) and checked
 *   with `integrity_check`; restored with the service stopped;
 * - `command`: the hook's stdout is the dump, its `restore` reads it back.
 *
 * Each dump is gzipped and carries a manifest signed with the target's key,
 * so a restore never replays a file somebody else put in the bucket.
 */
export class StackBackups {
  protected readonly log = $logger();
  protected readonly stacks = $inject(Stacks);
  protected readonly backups = $inject(Backups);
  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly ledger = $inject(Ledger);

  protected target(): BackupTarget {
    const store = this.backups.target();
    if (!store)
      throw new ControlRefusal(
        "backups have nowhere to go: set apps:backup:endpoint, :bucket, :accessKeyId and :secretAccessKey (bay set)",
        409,
      );
    return store.target;
  }

  protected member(stack: string, env: string, service: string): AppRecord {
    const member = this.stacks
      .members(stack, env)
      .find((m) => m.service === service);
    if (!member)
      throw new ControlRefusal(
        `${stackKey(stack, env)} has no service ${service}`,
        404,
      );
    if (member.serviceKind === "app")
      throw new ControlRefusal(
        `${service} is an app service: back it up as an app (bay apps backup ${member.name}/${env})`,
      );
    if (!member.stackBackup)
      throw new ControlRefusal(
        `service ${service} declares no x-lore.backup: add {postgres: {user, db}}, {sqlite: "/path.db"} or {command: "..."} to back it up`,
      );
    return member;
  }

  protected prefix(stack: string, env: string, service: string): string {
    return `stacks/${stackProject(stack, env)}/${service}/`;
  }

  protected workDir(stack: string, env: string): string {
    const dir = join(this.stacks.dir(stack, env), ".backups");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /** Take one dump now. An upgrade waits for it (#Q5301). */
  public backup(
    stack: string,
    env: string,
    service: string,
  ): Promise<{
    key: string;
    bytes: number;
    storedBytes: number;
    pruned: number;
  }> {
    return this.ledger.run(`backup ${appKey(service, env)} of ${stack}`, () =>
      this.takeDump(stack, env, service),
    );
  }

  protected async takeDump(
    stack: string,
    env: string,
    service: string,
  ): Promise<{
    key: string;
    bytes: number;
    storedBytes: number;
    pruned: number;
  }> {
    const member = this.member(stack, env, service);
    const hook = member.stackBackup as StackBackup;
    const container = containerName(appKey(member.name, env));
    const work = this.workDir(stack, env);
    const raw = join(work, `${randomBytes(6).toString("hex")}.dump`);
    const gz = `${raw}.gz`;
    try {
      await this.dump(container, hook, raw);
      const bytes = statSync(raw).size;
      if (!bytes)
        throw new Error(
          `the backup of ${service} wrote nothing: check its x-lore.backup`,
        );
      const sha256 = createHash("sha256");
      await pipeline(createReadStream(raw), sha256);
      await pipeline(
        createReadStream(raw),
        createGzip(),
        createWriteStream(gz),
      );
      const target = this.target();
      const at = new Date().toISOString();
      const key = `${this.prefix(stack, env, service)}${at.replaceAll(":", "-")}.dump.gz`;
      const storedBytes = await target.putFile(key, gz);
      const manifest = {
        stack,
        env,
        service,
        kind: kindOf(hook),
        at,
        bytes,
        sha256: sha256.digest("hex"),
        excludes:
          "sqlite" in hook
            ? [`files beside ${hook.sqlite} in the volumes of ${service}`]
            : [
                `files in the volumes of ${service} (the hook dumps its database, not its disk)`,
              ],
      };
      await target.put(
        `${key}.json`,
        JSON.stringify({
          ...manifest,
          signature: signed(manifest, target.signingKey),
        }),
      );
      const pruned = await this.prune(stack, env, service);
      this.log.info("Backed up a stack service", {
        stack: stackKey(stack, env),
        service,
        key,
      });
      return { key, bytes, storedBytes, pruned };
    } finally {
      rmSync(raw, { force: true });
      rmSync(gz, { force: true });
    }
  }

  /** Every dump of a service, newest first. */
  public async list(
    stack: string,
    env: string,
    service: string,
  ): Promise<Array<{ key: string; at: string; storedBytes: number }>> {
    this.member(stack, env, service);
    const objects = await this.target().list(this.prefix(stack, env, service));
    return objects
      .filter((o) => o.key.endsWith(".dump.gz"))
      .map((o) => ({
        key: o.key,
        // The name is the time it was taken, with `-` for `:`.
        at: (o.key.split("/").pop() ?? "")
          .replace(".dump.gz", "")
          .replace(/T(\d\d)-(\d\d)-(\d\d)/, "T$1:$2:$3"),
        storedBytes: o.size,
      }))
      .sort((a, b) => b.key.localeCompare(a.key));
  }

  /**
   * Put a dump back in place of the service's live data: the newest, or
   * the one named. Refuses a dump whose manifest is missing, not signed
   * with this target's key, or not of this service.
   */
  public restore(
    stack: string,
    env: string,
    service: string,
    key?: string,
  ): Promise<{ key: string; bytes: number }> {
    return this.ledger.run(`restore ${appKey(service, env)} of ${stack}`, () =>
      this.putBack(stack, env, service, key),
    );
  }

  protected async putBack(
    stack: string,
    env: string,
    service: string,
    key?: string,
  ): Promise<{ key: string; bytes: number }> {
    const member = this.member(stack, env, service);
    const hook = member.stackBackup as StackBackup;
    const target = this.target();
    const chosen = key ?? (await this.list(stack, env, service))[0]?.key;
    if (!chosen)
      throw new ControlRefusal(`service ${service} has no backup yet`, 404);
    if (!chosen.startsWith(this.prefix(stack, env, service)))
      throw new ControlRefusal(
        `${chosen} is not a backup of ${stackKey(stack, env)} ${service}`,
      );
    const manifest = await this.manifest(target, chosen);
    if (
      manifest.stack !== stack ||
      manifest.env !== env ||
      manifest.service !== service ||
      manifest.kind !== kindOf(hook)
    )
      throw new ControlRefusal(
        `${chosen} is a ${manifest.kind} dump of ${manifest.stack}/${manifest.env} ${manifest.service}, not one this service restores`,
      );
    if ("command" in hook && !hook.restore)
      throw new ControlRefusal(
        `service ${service} declares no x-lore.backup.restore: Bay cannot read a command's dump back without one`,
      );

    const work = this.workDir(stack, env);
    const raw = join(work, `${randomBytes(6).toString("hex")}.restore`);
    try {
      const sha256 = createHash("sha256");
      await pipeline(
        Readable.fromWeb((await target.stream(chosen)) as any),
        createGunzip(),
        async function* (source) {
          for await (const chunk of source) {
            sha256.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(raw, { mode: 0o600 }),
      );
      if (sha256.digest("hex") !== manifest.sha256)
        throw new Error(
          `${chosen} does not match its manifest: it was changed after it was taken`,
        );
      const container = containerName(appKey(member.name, env));
      if ("postgres" in hook)
        await this.exec(
          container,
          [
            "pg_restore",
            "--clean",
            "--if-exists",
            "--no-owner",
            "--single-transaction",
            "-U",
            hook.postgres.user,
            "-d",
            hook.postgres.db,
          ],
          { stdin: raw },
        );
      else if ("sqlite" in hook)
        await this.restoreSqlite(
          stack,
          env,
          service,
          container,
          hook.sqlite,
          raw,
        );
      else
        await this.exec(container, ["sh", "-c", hook.restore!], { stdin: raw });
      this.log.info("Restored a stack service", {
        stack: stackKey(stack, env),
        service,
        key: chosen,
      });
      return { key: chosen, bytes: manifest.bytes };
    } finally {
      rmSync(raw, { force: true });
    }
  }

  protected async manifest(
    target: BackupTarget,
    key: string,
  ): Promise<ServiceDumpManifest> {
    const body = await target.get(`${key}.json`);
    if (!body)
      throw new ControlRefusal(
        `${key} has no manifest: Bay restores only what it backed up`,
      );
    const m = JSON.parse(new TextDecoder().decode(body)) as ServiceDumpManifest;
    const want = Buffer.from(signed(m, target.signingKey), "hex");
    const got = Buffer.from(String(m.signature ?? ""), "hex");
    if (got.length !== want.length || !timingSafeEqual(got, want))
      throw new ControlRefusal(
        `${key}'s manifest is not signed with this target's key: refused`,
      );
    return m;
  }

  protected async prune(
    stack: string,
    env: string,
    service: string,
  ): Promise<number> {
    const target = this.target();
    const dumps = await this.list(stack, env, service);
    let pruned = 0;
    for (const old of dumps.slice(KEEP_SERVICE_DUMPS)) {
      await target.delete(old.key);
      await target.delete(`${old.key}.json`).catch(() => {});
      pruned++;
    }
    return pruned;
  }

  protected async dump(
    container: string,
    hook: StackBackup,
    out: string,
  ): Promise<void> {
    if ("postgres" in hook) {
      await this.exec(
        container,
        [
          "pg_dump",
          "-U",
          hook.postgres.user,
          "-d",
          hook.postgres.db,
          "--format=custom",
          "-Z0",
        ],
        { stdout: out },
      );
      await this.exec(container, ["pg_restore", "--list"], {
        stdin: out,
        stdout: "/dev/null",
      });
      return;
    }
    if ("sqlite" in hook) {
      const file = await this.hostPath(container, hook.sqlite);
      const db = new Database(file, { readonly: true });
      try {
        db.run(`VACUUM INTO '${out.replaceAll("'", "''")}'`);
      } finally {
        db.close();
      }
      const copy = new Database(out, { readonly: true });
      try {
        const row = copy.query("PRAGMA integrity_check").get() as Record<
          string,
          string
        >;
        if (Object.values(row)[0] !== "ok")
          throw new Error(
            `the copy of ${hook.sqlite} fails its integrity check`,
          );
      } finally {
        copy.close();
      }
      return;
    }
    await this.exec(container, ["sh", "-c", hook.command], { stdout: out });
  }

  /** A path in the container, as the host reaches it: under one of its named volumes. */
  protected async hostPath(container: string, path: string): Promise<string> {
    const info = await this.supervisor.docker.json<{
      Mounts?: Array<{ Type: string; Source: string; Destination: string }>;
    }>("GET", `/containers/${container}/json`);
    const mount = (info.Mounts ?? [])
      .filter((m) => m.Type === "volume")
      .filter(
        (m) => path === m.Destination || path.startsWith(`${m.Destination}/`),
      )
      .sort((a, b) => b.Destination.length - a.Destination.length)[0];
    if (!mount)
      throw new ControlRefusal(
        `${path} is in none of the container's named volumes: x-lore.backup.sqlite backs up a file in one`,
      );
    const file = join(mount.Source, relative(mount.Destination, path));
    if (!existsSync(file))
      throw new ControlRefusal(`${path} does not exist in its volume yet`);
    return file;
  }

  protected async restoreSqlite(
    stack: string,
    env: string,
    service: string,
    container: string,
    path: string,
    dump: string,
  ): Promise<void> {
    const file = await this.hostPath(container, path);
    const owner = statSync(file);
    const project = stackProject(stack, env);
    await compose(this.stacks.dir(stack, env), project, ["stop", service]);
    try {
      for (const side of ["-wal", "-shm", "-journal"])
        rmSync(`${file}${side}`, { force: true });
      copyFileSync(dump, file);
      if (process.getuid?.() === 0) chownSync(file, owner.uid, owner.gid);
    } finally {
      await compose(this.stacks.dir(stack, env), project, ["start", service]);
    }
  }

  /** `docker exec` in a service's container, its stdin and stdout files. */
  protected async exec(
    container: string,
    argv: string[],
    io: { stdin?: string; stdout?: string } = {},
  ): Promise<void> {
    const proc = Bun.spawn(
      [
        composeCommand.bin,
        "exec",
        ...(io.stdin ? ["-i"] : []),
        container,
        ...argv,
      ],
      {
        stdin: io.stdin ? Bun.file(io.stdin) : "ignore",
        stdout: io.stdout ? Bun.file(io.stdout) : "ignore",
        stderr: "pipe",
      },
    );
    const err = await new Response(proc.stderr).text();
    if ((await proc.exited) !== 0)
      throw new Error(
        `${argv.join(" ")} in ${container} failed: ${err.trim().split("\n").slice(-5).join("\n")}`,
      );
  }
}
