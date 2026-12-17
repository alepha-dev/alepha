import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { S3mini, type UploadPart } from "s3mini";

import { loadEnvFile, writeEnvFile } from "../apps/appEnv.ts";
import { type AppRecord, AppStore, instanceSegment } from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlRefusal, ControlServer } from "../control/ControlServer.ts";
import { HostChangeNotifier } from "./HostChangeNotifier.ts";

/** The local file storage keeps each blob's name and type beside it. */
const META_SUFFIX = ".meta.json";
const PART = 16 * 1024 * 1024;

interface Blob {
  container: string;
  fileId: string;
  path: string;
  size: number;
  mtimeMs: number;
}

/**
 * `bay apps storage migrate`: an app's uploads moved from its `storage/`
 * folder to the storage bucket (`apps:storage`), under the same keys the
 * framework's S3 provider reads (`<prefix>/<container>/<fileId>`, its name
 * in `x-amz-meta-name`), then the app switched over by its `.env`.
 *
 * Two passes: everything while the app serves, then, with the app
 * stopped, what changed meanwhile, so no upload is lost and the downtime
 * is the second pass only. The local copy stays until someone removes it.
 */
export class StorageMigrator {
  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly store = $inject(AppStore);
  protected readonly supervisor = $inject(AppSupervisor);
  protected readonly control = $inject(ControlServer);
  protected readonly hostChanges = $inject(HostChangeNotifier);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.control.route("POST", "/v1/apps/storage/migrate", ({ body }) => {
        const b = body as { key?: string; dryRun?: boolean };
        if (!b?.key) throw new ControlRefusal("name the app: name/env", 400);
        return this.migrate(b.key, { dryRun: b.dryRun });
      });
    },
  });

  protected blobs(storageDir: string): Blob[] {
    const out: Blob[] = [];
    if (!existsSync(storageDir)) return out;
    for (const container of readdirSync(storageDir)) {
      const dir = join(storageDir, container);
      if (container.startsWith(".") || !statSync(dir).isDirectory()) continue;
      for (const fileId of readdirSync(dir)) {
        if (fileId.endsWith(META_SUFFIX) || fileId.startsWith(".")) continue;
        const path = join(dir, fileId);
        const st = statSync(path);
        if (!st.isFile()) continue;
        out.push({
          container,
          fileId,
          path,
          size: st.size,
          mtimeMs: st.mtimeMs,
        });
      }
    }
    return out;
  }

  protected async upload(client: S3mini, prefix: string, blob: Blob) {
    let name = blob.fileId;
    let type = "application/octet-stream";
    const metaPath = `${blob.path}${META_SUFFIX}`;
    if (existsSync(metaPath)) {
      try {
        const meta = JSON.parse(readFileSync(metaPath, "utf8"));
        if (typeof meta.name === "string") name = meta.name;
        if (typeof meta.type === "string") type = meta.type;
      } catch {
        // a meta file we cannot read: the id stands in for the name
      }
    }
    const key = `${prefix}/${blob.container}/${blob.fileId}`;
    const headers = { "x-amz-meta-name": encodeURIComponent(name) };
    if (blob.size <= PART) {
      const body = new Uint8Array(await Bun.file(blob.path).arrayBuffer());
      await client.putObject(key, body, type, undefined, headers, body.length);
      return;
    }
    const uploadId = await client.getMultipartUploadId(
      key,
      type,
      undefined,
      headers,
    );
    const parts: UploadPart[] = [];
    try {
      const file = Bun.file(blob.path);
      for (let at = 0, n = 1; at < blob.size; at += PART, n++) {
        const chunk = new Uint8Array(
          await file.slice(at, Math.min(at + PART, blob.size)).arrayBuffer(),
        );
        parts.push(await client.uploadPart(key, uploadId, chunk, n));
      }
      await client.completeMultipartUpload(key, uploadId, parts);
    } catch (error) {
      await client.abortMultipartUpload(key, uploadId).catch(() => {});
      throw error;
    }
  }

  public async migrate(key: string, options: { dryRun?: boolean } = {}) {
    const app = this.store.get(key);
    if (!app) throw new ControlRefusal(`no app ${key} on this Bay`, 404);
    if (app.static || app.runtime === "image")
      throw new ControlRefusal(
        `${key} keeps no uploads Bay provisioned (static site or image app)`,
        412,
      );
    if (app.storageBackend === "s3")
      throw new ControlRefusal(
        `${key}'s uploads already live in the storage bucket`,
        409,
      );
    const s = this.config.current.apps.storage;
    if (!s.endpoint || !s.bucket || !s.accessKeyId || !s.secretAccessKey)
      throw new ControlRefusal(
        "no storage bucket: set apps:storage:endpoint, :bucket, :accessKeyId and :secretAccessKey (bay set), with a key that is not the backups'",
        412,
      );
    const instance = this.supervisor.instance(app);
    const envPath = join(instance, ".env");
    const env = loadEnvFile(envPath);
    if (env.S3_ENDPOINT && !env.STORAGE_PATH)
      throw new ControlRefusal(
        `${key} already writes to a bucket of its own (S3_ENDPOINT in its .env)`,
        409,
      );
    const storageDir = env.STORAGE_PATH || join(instance, "storage");
    const prefix = `${s.prefix.replace(/^\/+|\/+$/g, "")}/${instanceSegment(app.name, app.env)}`;
    const first = this.blobs(storageDir);
    const bytes = first.reduce((n, b) => n + b.size, 0);
    if (options.dryRun)
      return {
        dryRun: true,
        files: first.length,
        bytes,
        to: `s3://${s.bucket}/${prefix}/`,
      };
    const release = this.supervisor.claim(key, "storage migrate");
    try {
      const client = new S3mini({
        accessKeyId: s.accessKeyId,
        secretAccessKey: s.secretAccessKey,
        region: s.region,
        endpoint: `${s.endpoint.replace(/\/+$/, "")}/${s.bucket}`,
      });
      const passStart = this.dateTime.nowMillis();
      for (const blob of first) await this.upload(client, prefix, blob);
      const wasRunning = !app.stopped && (await this.supervisor.running(app));
      const hold = this.supervisor.hold(key);
      let second: Blob[] = [];
      try {
        if (wasRunning) await this.supervisor.stop(app);
        const seen = new Map(first.map((b) => [b.path, b]));
        second = this.blobs(storageDir).filter((b) => {
          const before = seen.get(b.path);
          return !before || b.mtimeMs >= passStart || before.size !== b.size;
        });
        for (const blob of second) await this.upload(client, prefix, blob);
        const next = loadEnvFile(envPath);
        delete next.STORAGE_PATH;
        Object.assign(next, {
          S3_ENDPOINT: s.endpoint,
          S3_BUCKET_NAME: s.bucket,
          S3_REGION: s.region,
          S3_ACCESS_KEY_ID: s.accessKeyId,
          S3_SECRET_ACCESS_KEY: s.secretAccessKey,
          S3_KEY_PREFIX: prefix,
        });
        writeEnvFile(envPath, next);
        this.hostChanges.notify(`storage-migrate:${key}`);
        const updated: AppRecord = await this.store.patch(key, (a) => {
          a.storageBackend = "s3";
        });
        if (wasRunning) await this.supervisor.start(updated);
      } finally {
        hold();
      }
      this.log.info("Uploads moved to the storage bucket", {
        app: key,
        files: first.length,
        again: second.length,
        bucket: s.bucket,
      });
      return {
        files: first.length,
        bytes,
        copiedWhileStopped: second.length,
        to: `s3://${s.bucket}/${prefix}/`,
        kept: `${storageDir} keeps its copy: remove it once the app serves its uploads from the bucket`,
      };
    } finally {
      release();
    }
  }
}
