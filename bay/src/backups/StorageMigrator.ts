import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { S3mini, type UploadPart } from "s3mini";

import { type AppRecord, AppStore } from "../apps/AppStore.ts";
import { AppSupervisor } from "../apps/AppSupervisor.ts";
import { ConfigStore } from "../config/ConfigStore.ts";
import { ControlRefusal, ControlServer } from "../control/ControlServer.ts";
import { loadEnvFile, writeEnvFile } from "../helpers/appEnv.ts";
import { HostChangeNotifier } from "./HostChangeNotifier.ts";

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
 * Uses `s3mini` rather than `S3Target` (`Bun.S3Client`) because `Bun.S3Client`
 * silently drops custom `x-amz-meta-name` headers required by `alepha/bucket`'s
 * `S3FileStorageProvider` (verified on Bun 1.4.x; see `test/backups-s3.spec.ts`).
 *
 * Two passes: everything while the app serves, then, with the app
 * stopped, what changed meanwhile, so no upload is lost and the downtime
 * is the second pass only. The local copy stays until someone removes it.
 */
export class StorageMigrator {
  /** The local file storage keeps each blob's name and type beside it. */
  protected static readonly META_SUFFIX = ".meta.json";
  protected static readonly PART = 16 * 1024 * 1024;
  protected static readonly PART_RETRIES = 3;
  protected static readonly PART_RETRY_BACKOFF_MS = 500;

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
        if (!b?.key) throw new ControlRefusal("name the app: name/env");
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
        if (
          fileId.endsWith(StorageMigrator.META_SUFFIX) ||
          fileId.startsWith(".")
        )
          continue;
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
    const metaPath = `${blob.path}${StorageMigrator.META_SUFFIX}`;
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
    if (blob.size <= StorageMigrator.PART) {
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
      for (let at = 0, n = 1; at < blob.size; at += StorageMigrator.PART, n++) {
        const chunk = new Uint8Array(
          await file
            .slice(at, Math.min(at + StorageMigrator.PART, blob.size))
            .arrayBuffer(),
        );
        parts.push(
          await this.uploadPartWithRetry(client, key, uploadId, chunk, n),
        );
      }
      await client.completeMultipartUpload(key, uploadId, parts);
    } catch (error) {
      await client.abortMultipartUpload(key, uploadId).catch(() => {});
      throw error;
    }
  }

  protected async uploadPartWithRetry(
    client: S3mini,
    key: string,
    uploadId: string,
    chunk: Uint8Array,
    partNumber: number,
  ): Promise<UploadPart> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= StorageMigrator.PART_RETRIES; attempt++) {
      try {
        return await client.uploadPart(key, uploadId, chunk, partNumber);
      } catch (error) {
        lastError = error;
        if (attempt < StorageMigrator.PART_RETRIES) {
          this.log.warn("Multipart upload part failed; retrying", {
            key,
            partNumber,
            attempt,
            error,
          });
          await this.dateTime.wait(
            StorageMigrator.PART_RETRY_BACKOFF_MS * attempt,
          );
        }
      }
    }
    throw lastError;
  }

  public async migrate(key: string, options: { dryRun?: boolean } = {}) {
    const app = this.store.get(key);
    if (!app)
      throw new ControlRefusal(
        { status: 404 },
        { message: `no app ${key} on this Bay` },
      );
    if (app.static || app.runtime === "image")
      throw new ControlRefusal(
        { status: 412 },
        {
          message: `${key} keeps no uploads Bay provisioned (static site or image app)`,
        },
      );
    if (app.storageBackend === "s3")
      throw new ControlRefusal(
        { status: 409 },
        { message: `${key}'s uploads already live in the storage bucket` },
      );
    const s = this.config.current.apps.storage;
    if (!s.endpoint || !s.bucket || !s.accessKeyId || !s.secretAccessKey)
      throw new ControlRefusal(
        { status: 412 },
        {
          message:
            "no storage bucket: set apps:storage:endpoint, :bucket, :accessKeyId and :secretAccessKey (bay set), with a key that is not the backups'",
        },
      );
    const instance = this.supervisor.instance(app);
    const envPath = join(instance, ".env");
    const env = loadEnvFile(envPath);
    if (env.S3_ENDPOINT && !env.STORAGE_PATH)
      throw new ControlRefusal(
        { status: 409 },
        {
          message: `${key} already writes to a bucket of its own (S3_ENDPOINT in its .env)`,
        },
      );
    const storageDir = env.STORAGE_PATH || join(instance, "storage");
    const prefix = `${s.prefix.replace(/^\/+|\/+$/g, "")}/${AppStore.instanceSegment(app.name, app.env)}`;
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
