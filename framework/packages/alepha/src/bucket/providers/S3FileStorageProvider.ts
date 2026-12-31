import { Buffer } from "node:buffer";

import {
  $env,
  $inject,
  Alepha,
  AlephaError,
  clampSliceBounds,
  type FileLike,
} from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileDetector, FileSystemProvider } from "alepha/system";
import { S3mini } from "s3mini";

import { FileNotFoundError } from "../errors/FileNotFoundError.ts";
import { MultipartChunker } from "../helpers/MultipartChunker.ts";
import { type S3Env, s3EnvSchema } from "../schemas/s3EnvSchema.ts";
import type { FileStorageProvider } from "./FileStorageProvider.ts";

/**
 * S3-compatible file storage provider for Node.js.
 *
 * Backed by `s3mini` (zero-dep, ~20 KB). Works with AWS S3, Cloudflare R2,
 * MinIO, DigitalOcean Spaces, Backblaze B2, and any other S3-compatible service.
 *
 * Uses path-style addressing (`<endpoint>/<S3_BUCKET_NAME>`), and keys every
 * object as `{prefix}/{container}/{fileId}` - the same scheme as
 * {@link R2FileStorageProvider}.
 *
 * **Required environment variables:**
 * - `S3_ENDPOINT`, `S3_BUCKET_NAME`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
 *
 * **Optional:**
 * - `S3_REGION` (default `auto`)
 * - `S3_KEY_PREFIX` (prefix, for multi-app buckets), or `APP_NAME` as a fallback
 *
 * Earlier versions created **one S3 bucket per container** and provisioned
 * them at boot. That capped container count at the account's bucket limit and
 * created infrastructure implicitly. The bucket is now yours to create; the
 * provider only writes keys into it.
 */
export class S3FileStorageProvider implements FileStorageProvider {
  /**
   * The waits, in milliseconds, before each new try of a request the storage
   * failed to answer. One upload has these waits and no more, however many
   * requests it takes.
   */
  protected static readonly UPLOAD_RETRY_WAITS = [100, 300, 900];

  /**
   * The connection failures worth another try. A timeout is not one: it
   * already took as long as the caller can wait.
   */
  protected static readonly NETWORK_CODES = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ECONNABORTED",
    "EPIPE",
    "EAI_AGAIN",
    "ENOTFOUND",
    "ENETUNREACH",
    "EHOSTUNREACH",
    "UND_ERR_SOCKET",
    "ConnectionClosed",
    "ConnectionRefused",
    "FailedToOpenSocket",
  ]);

  protected readonly chunker = new MultipartChunker();

  protected readonly log = $logger();
  protected readonly env = this.readEnv();
  protected readonly alepha = $inject(Alepha);
  protected readonly fileSystem = $inject(FileSystemProvider);
  protected readonly fileDetector = $inject(FileDetector);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected client?: S3Client;

  /**
   * Key prefix, so several apps can share one bucket.
   *
   * `S3_KEY_PREFIX` first, then `alepha.name` (`APP_NAME`, else the build's app
   * name, else `"app"`): never the bucket root, so two apps with neither
   * variable no longer write over each other.
   */
  public get prefix(): string {
    return this.env.S3_KEY_PREFIX || this.alepha.name;
  }

  /**
   * Where the bucket and its key come from: the `S3_*` variables. A subclass
   * for a second bucket reads its own names here, and the app then needs no
   * `S3_*` one.
   */
  protected readEnv(): S3Env {
    return $env(s3EnvSchema);
  }

  protected getClient(): S3Client {
    if (!this.client) {
      const endpoint = this.env.S3_ENDPOINT.replace(/\/+$/, "");
      this.client = new S3mini({
        accessKeyId: this.env.S3_ACCESS_KEY_ID,
        secretAccessKey: this.env.S3_SECRET_ACCESS_KEY,
        region: this.env.S3_REGION || "auto",
        endpoint: `${endpoint}/${this.env.S3_BUCKET_NAME}`,
      });
    }
    return this.client;
  }

  /**
   * Object key: `{prefix}/{container}/{fileId}`. Mirrors R2 exactly so a
   * container means the same thing on every backend.
   */
  protected key(container: string, fileId: string): string {
    this.assertKeySegment(container, "bucket name");
    this.assertKeySegment(fileId, "file id");
    return [this.prefix, container, fileId].join("/");
  }

  /**
   * Everything under one container, as a key prefix ending in `/`.
   */
  protected containerPrefix(container: string): string {
    return `${this.key(container, "")}`;
  }

  /**
   * File ids and container names are path segments of the object key. A
   * separator or a dot-dot in either would read or delete outside the
   * container, so they are refused here,
   * the same way the local provider refuses them for filesystem paths.
   */
  protected assertKeySegment(value: string, label: string): void {
    // An empty id is allowed: `list()` addresses the container itself with
    // one, and an empty key cannot leave it.
    if (/[/\\]/.test(value) || value.includes("..") || value.startsWith(".")) {
      throw new AlephaError(`Invalid ${label}: '${value}'`);
    }
  }

  protected createId(mimeType: string): string {
    const ext = this.fileDetector.getExtensionFromMimeType(mimeType);
    return `${this.crypto.randomUUID()}.${ext}`;
  }

  /**
   * Uploads a file, streaming it when its size is not known up front.
   *
   * A `FileLike` built from a request body reports `size === 0` until it is
   * read, so asking it for an `arrayBuffer()` is asking for the whole payload
   * in RAM — which is exactly what a streamed upload exists to avoid. Known
   * sizes keep the single `PutObject`: it is one request instead of three, and
   * a small file has nothing to gain from multipart.
   *
   * A request the storage answers with a 5xx, or a connection that fails, is
   * tried again, at most three times per upload and with about a second of
   * waiting in all. A 4xx is not. The failure is
   * thrown once the tries are spent, and not logged here: whoever catches it
   * reports it.
   */
  public async upload(
    bucketName: string,
    file: FileLike,
    fileId?: string,
  ): Promise<string> {
    fileId ??= this.createId(file.type);

    this.log.trace(
      `Uploading file '${file.name}' to bucket '${bucketName}' with id '${fileId}'...`,
    );

    const client = this.getClient();
    const key = this.key(bucketName, fileId);
    const waits = [...S3FileStorageProvider.UPLOAD_RETRY_WAITS];

    try {
      if (file.size > 0) {
        const buffer = new Uint8Array(await file.arrayBuffer());
        await this.retrying(waits, () =>
          client.putObject(
            key,
            buffer,
            file.type || "application/octet-stream",
            undefined,
            { "x-amz-meta-name": encodeURIComponent(file.name) },
            file.size,
          ),
        );
      } else {
        await this.uploadStreamed(client, key, file, waits);
      }

      this.log.trace(`File uploaded successfully: ${fileId}`);
      return fileId;
    } catch (error) {
      // An `AlephaError` came from this framework and already says what it
      // means — `InvalidFileError` carries a status, and re-dressing it as a
      // generic "Upload failed" dropped that status on the floor, so a refusal
      // the caller could have acted on arrived as an anonymous 500. It reaches
      // here at all because a streamed upload's size cap can only fire
      // mid-transfer, inside the transport call. R2 relayed it; S3 did not.
      if (error instanceof AlephaError) {
        throw error;
      }
      if (error instanceof Error) {
        throw new AlephaError(`Upload failed: ${error.message}`, {
          cause: error,
        });
      }
      throw error;
    }
  }

  /**
   * Uploads a stream of unknown length as a multipart upload.
   *
   * The only shape S3 offers for "I do not know how big this is": a single
   * `PutObject` demands a `Content-Length` the sender does not have.
   *
   * A failure aborts the upload. Without that, every interrupted transfer would
   * leave its parts billed and invisible — S3 keeps them until someone says
   * otherwise, and nobody ever does.
   */
  protected async uploadStreamed(
    client: S3Client,
    key: string,
    file: FileLike,
    waits: number[],
  ): Promise<void> {
    // Decided by reading, not by asking: `size` is 0 for a stream and 0 for an
    // empty file alike, so the first part is taken and multipart begins only if
    // a second one follows. One `PutObject` beats three requests, and S3
    // refuses to complete an upload of a single short part anyway.
    const parts = this.chunker.parts(file)[Symbol.asyncIterator]();
    const first = await parts.next();
    const head = first.done ? new Uint8Array(0) : first.value;
    const second = await parts.next();

    if (second.done) {
      await this.retrying(waits, () =>
        client.putObject(
          key,
          head,
          file.type || "application/octet-stream",
          undefined,
          { "x-amz-meta-name": encodeURIComponent(file.name) },
          head.length,
        ),
      );
      return;
    }

    const uploadId = await this.retrying(waits, () =>
      client.getMultipartUploadId(key, file.type || "application/octet-stream"),
    );

    const uploaded: S3UploadedPart[] = [];
    // Each part is held until it is stored, so it is the part that is sent
    // again: the stream itself can be read only once.
    const send = async (data: Uint8Array) => {
      const partNumber = uploaded.length + 1;
      uploaded.push(
        await this.retrying(waits, () =>
          client.uploadPart(key, uploadId, data, partNumber),
        ),
      );
    };

    try {
      await send(head);
      await send(second.value);
      for (let it = await parts.next(); !it.done; it = await parts.next()) {
        await send(it.value);
      }
      await this.retrying(waits, () =>
        client.completeMultipartUpload(key, uploadId, uploaded),
      );
    } catch (error) {
      await client.abortMultipartUpload(key, uploadId).catch((abortError) => {
        this.log.warn(
          `Failed to abort multipart upload ${uploadId}`,
          abortError,
        );
      });
      throw error;
    }
  }

  /**
   * Sends one request of an upload, again when the storage failed to answer it
   * and the upload has a wait left: each one is taken from `waits`. The
   * request must hold its bytes, as a stream is spent by the first try.
   */
  protected async retrying<T>(
    waits: number[],
    request: () => Promise<T>,
  ): Promise<T> {
    while (true) {
      try {
        return await request();
      } catch (error) {
        const wait = this.isTransient(error) ? waits.shift() : undefined;
        if (wait === undefined) {
          throw error;
        }
        this.log.debug(`Upload request failed, trying again in ${wait} ms`, {
          error: error instanceof Error ? error.message : String(error),
        });
        await this.dateTime.wait([wait, "milliseconds"]);
      }
    }
  }

  /**
   * Whether the same request may succeed in a moment: the storage answered a
   * 5xx, or the connection failed before it answered.
   */
  protected isTransient(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }
    const { status, code, cause } = error as Error & {
      status?: number;
      code?: string;
      cause?: { code?: string };
    };
    if (status) {
      return status >= 500;
    }
    // Node names the failure on the cause of its `fetch failed`, Bun on the
    // error itself.
    return S3FileStorageProvider.NETWORK_CODES.has(code ?? cause?.code ?? "");
  }

  public async download(bucketName: string, fileId: string): Promise<FileLike> {
    this.log.trace(
      `Downloading file '${fileId}' from bucket '${bucketName}'...`,
    );

    const client = this.getClient();
    const response = await client.getObjectResponse(
      this.key(bucketName, fileId),
    );

    if (!response) {
      throw new FileNotFoundError(
        `File '${fileId}' not found in bucket '${bucketName}'`,
      );
    }

    const mimeType =
      response.headers.get("content-type") ||
      this.fileDetector.getContentType(fileId);

    const metaName = response.headers.get("x-amz-meta-name");
    const name = metaName ? decodeURIComponent(metaName) : fileId;

    const contentLength = response.headers.get("content-length");
    const size = contentLength ? Number.parseInt(contentLength, 10) : 0;

    // `response.body` is null only for a zero-byte object.
    if (!response.body || (contentLength && size === 0)) {
      await response.body?.cancel();
      return this.fileSystem.createFile({
        buffer: Buffer.alloc(0),
        name,
        type: mimeType,
      });
    }
    // No length to slice against: the body, streamed whole.
    if (!contentLength) {
      return this.fileSystem.createFile({
        stream: response.body,
        name,
        type: mimeType,
      });
    }

    const key = this.key(bucketName, fileId);
    const lastModified = Date.parse(
      response.headers.get("last-modified") ?? "",
    );
    // The first whole read streams the body this GET opened, never buffered;
    // a later one, or a slice, sends a request of its own (a slice with a
    // `Range` header), so a `Range` reply reads only the bytes asked for and
    // repeat reads work. A slice taken first cancels the unread body.
    let first: ReadableStream<Uint8Array> | undefined =
      response.body as ReadableStream<Uint8Array>;
    const take = () => {
      const body = first;
      first = undefined;
      return body;
    };
    const view = (from: number, to: number) => {
      const length = Math.max(0, to - from);
      const whole = from === 0 && to === size;
      const open = async (): Promise<ReadableStream<Uint8Array>> => {
        if (whole) {
          const body = take();
          if (body) return body;
        } else {
          await take()?.cancel();
        }
        const ranged = await client.getObjectRaw(key, whole, from, to);
        if (!ranged.body) {
          throw new FileNotFoundError(
            `File '${fileId}' not found in bucket '${bucketName}'`,
          );
        }
        return ranged.body as ReadableStream<Uint8Array>;
      };
      const stream = () => {
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        return new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (length === 0) {
              controller.close();
              return;
            }
            reader ??= (await open()).getReader();
            const { done, value } = await reader.read();
            if (done) {
              controller.close();
            } else {
              controller.enqueue(value);
            }
          },
          cancel(reason) {
            return reader?.cancel(reason);
          },
        });
      };
      const arrayBuffer = async () =>
        await new Response(stream()).arrayBuffer();
      return {
        type: mimeType,
        size: length,
        stream: () => stream() as unknown as ReadableStream,
        arrayBuffer,
        text: async () => new TextDecoder().decode(await arrayBuffer()),
      };
    };

    return {
      name,
      lastModified: Number.isNaN(lastModified)
        ? this.dateTime.nowMillis()
        : lastModified,
      ...view(0, size),
      slice: (start?: number, end?: number) =>
        view(...clampSliceBounds(size, start, end)),
    };
  }

  public async exists(bucketName: string, fileId: string): Promise<boolean> {
    this.log.trace(
      `Checking existence of file '${fileId}' in bucket '${bucketName}'...`,
    );

    const client = this.getClient();
    const result = await client.objectExists(this.key(bucketName, fileId));
    return result === true;
  }

  public async delete(bucketName: string, fileId: string): Promise<void> {
    this.log.trace(`Deleting file '${fileId}' from bucket '${bucketName}'...`);

    const client = this.getClient();

    // S3 DELETE is idempotent (204 either way) — check existence explicitly
    // so `delete()` behaves like Memory/Local/R2 and throws on a missing id
    // instead of silently succeeding.
    if (!(await this.exists(bucketName, fileId))) {
      throw new FileNotFoundError(
        `File '${fileId}' not found in bucket '${bucketName}'`,
      );
    }

    try {
      await client.deleteObject(this.key(bucketName, fileId));
    } catch (error) {
      this.log.error("Failed to delete file:", error);
      // The file exists (checked above); a failed DELETE is a storage
      // error, not a missing file, and callers that swallow NotFound
      // must not swallow this.
      throw new AlephaError(`Error deleting file '${fileId}'`, {
        cause: error,
      });
    }
  }

  public async list(bucketName: string): Promise<string[]> {
    this.log.trace(`Listing files in bucket '${bucketName}'...`);
    const client = this.getClient();
    // Scope to this container. Every container now shares one S3 bucket, so
    // listing without the prefix would return every other container's keys.
    const prefix = this.containerPrefix(bucketName);
    // Flat, single-page listing (~1000 keys). Not a search API.
    const objects = await client.listObjects(undefined, prefix);
    if (!objects) return [];
    return objects.map((object) =>
      object.Key.startsWith(prefix)
        ? object.Key.slice(prefix.length)
        : object.Key,
    );
  }

  public async deleteMany(
    bucketName: string,
    fileIds: string[],
  ): Promise<void> {
    if (fileIds.length === 0) return;
    this.log.trace(
      `Deleting ${fileIds.length} files from bucket '${bucketName}'...`,
    );
    const client = this.getClient();
    // S3 DeleteObjects caps at 1000 keys per request.
    for (let i = 0; i < fileIds.length; i += 1000) {
      const keys = fileIds
        .slice(i, i + 1000)
        .map((id) => this.key(bucketName, id));
      try {
        await client.deleteObjects(keys);
      } catch (error) {
        this.log.error("Failed to delete files:", error);
        throw new AlephaError("Error deleting files", { cause: error });
      }
    }
  }
}

/**
 * The part of the `s3mini` client this provider calls.
 *
 * `s3mini` ships inside `alepha`, so a published declaration cannot name its
 * `S3mini`, which satisfies this.
 */
export interface S3Client {
  putObject(
    key: string,
    data: Uint8Array,
    fileType?: string,
    ssecHeaders?: undefined,
    additionalHeaders?: Record<`x-amz-${string}`, string>,
    contentLength?: number,
  ): Promise<Response>;
  getObjectResponse(key: string): Promise<Response | null>;
  getObjectRaw(
    key: string,
    wholeFile?: boolean,
    rangeFrom?: number,
    rangeTo?: number,
  ): Promise<Response>;
  objectExists(key: string): Promise<boolean | null>;
  deleteObject(key: string): Promise<boolean>;
  deleteObjects(keys: string[]): Promise<boolean[]>;
  listObjects(
    delimiter?: string,
    prefix?: string,
  ): Promise<Array<{ Key: string }> | null>;
  getMultipartUploadId(key: string, fileType?: string): Promise<string>;
  uploadPart(
    key: string,
    uploadId: string,
    data: Uint8Array,
    partNumber: number,
  ): Promise<S3UploadedPart>;
  completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: S3UploadedPart[],
  ): Promise<unknown>;
  abortMultipartUpload(key: string, uploadId: string): Promise<unknown>;
}

export interface S3UploadedPart {
  partNumber: number;
  etag: string;
}
