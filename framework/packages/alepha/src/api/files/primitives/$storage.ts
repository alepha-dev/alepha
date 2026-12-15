import type { PrimitiveSide } from "alepha";
import {
  $inject,
  createPrimitive,
  type FileLike,
  Primitive,
  type Service,
} from "alepha";
import { FileStorageProvider, MemoryFileStorageProvider } from "alepha/bucket";
import type { DateTime, DurationLike } from "alepha/datetime";
import { KIND } from "alepha/internal";
import type { Page } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import type { FileEntity } from "../entities/files.ts";
import type { FileQuery } from "../schemas/fileQuerySchema.ts";
import { type FileScope, FileService } from "../services/FileService.ts";
import { FileSettings } from "../services/FileSettings.ts";

/**
 * Declares a named, constrained place to keep files.
 *
 * A storage is a logical partition - a prefix inside one cloud bucket, or one
 * directory on disk. It is **not** a cloud bucket per storage: `S3` and `R2`
 * key objects as `{prefix}/{storage}/{fileId}`, the prefix being
 * `S3_KEY_PREFIX`, else `alepha.name`; the local filesystem as
 * `{storage}/{fileId}` under its own directory.
 *
 * Every upload writes a row to the `files` table alongside the blob, which is
 * what makes {@link StoragePrimitive.list} a real paginated query, and what
 * makes `ttl`, `tags` and creator tracking work at all. That is why `$storage`
 * lives in `alepha/api/files` and needs an ORM connection.
 *
 * **Routes it mounts.** Declaring a `$storage` brings in `AlephaApiFiles`,
 * which mounts, under the API prefix (`/api` by default):
 *
 * - `POST /api/files` (`file:create`): uploads to `default`, or to the storage
 *   `?bucket=` names when it sets `clientUploads: true` (403 otherwise).
 * - `GET /api/files/:id` (`file:read`): then
 *   `FileAccessProvider.assertReadable`, by default the uploader or an admin
 *   only. `Cache-Control: private`.
 * - `GET /api/public/files/:id` (anonymous): `FileAccessProvider.assertPublic`,
 *   by default deny-all (404). `Cache-Control: public`, a week.
 * - `GET /api/files`, `GET /api/files/stats` (`admin:file:read`),
 *   `PATCH /api/files/:id` (`admin:file:update`), `DELETE /api/files/:id` and
 *   `POST /api/files/delete` (`admin:file:delete`).
 *
 * Both read routes are closed by default. To open a storage, substitute a
 * subclass of `FileAccessProvider` that lets its `bucket` through in
 * `assertReadable` and/or `assertPublic`.
 *
 * **Need blobs without a database?** Inject `FileStorageProvider` from
 * `alepha/bucket` directly. You get `upload`/`download`/`delete`/`list`
 * against S3, R2 or disk, and you give up metadata, expiry, querying and the
 * HTTP endpoints.
 *
 * @example
 * ```ts
 * class Media {
 *   avatars = $storage({
 *     mimeTypes: ["image/jpeg", "image/png", "image/webp"],
 *     maxSize: 2,
 *   });
 *
 *   // Temporary uploads clean themselves up.
 *   scratch = $storage({ ttl: [1, "day"], maxSize: 50 });
 *
 *   async setAvatar(file: FileLike, user: UserAccountToken) {
 *     const stored = await this.avatars.upload(file, { user });
 *     return stored.id;
 *   }
 * }
 * ```
 */
export const $storage = (options: StoragePrimitiveOptions = {}) =>
  createPrimitive(StoragePrimitive, options);

// ---------------------------------------------------------------------------------------------------------------------

export interface StoragePrimitiveOptions {
  /**
   * Unique name for this storage. Becomes the key prefix in the backend and
   * the `bucket` discriminator on every `files` row.
   *
   * Defaults to the property key it is declared on.
   *
   * @example "avatars"
   * @example "petition-attachments"
   */
  name?: string;

  /**
   * Human-readable purpose, surfaced by the inspector and the admin UI.
   */
  description?: string;

  /**
   * Allowed MIME types. An upload with any other type is rejected with
   * `InvalidFileError`.
   *
   * MIME types are client-supplied and trivially spoofed, treat this as a
   * usability guard, not a security control.
   *
   * @example ["image/jpeg", "image/png"]
   */
  mimeTypes?: string[];

  /**
   * Maximum file size in **megabytes**. Larger uploads are rejected with
   * `FileTooLargeError`.
   *
   * The ceiling an operator may tighten at runtime, never raise: the
   * `api.files` parameter lowers it per storage or app-wide (see
   * `FileSettings`).
   *
   * @default 10
   */
  maxSize?: number;

  /**
   * Default lifetime for files placed here. The expiry is stored per row as
   * `expirationDate`; a cron job (`system.files.purge-deleted`) deletes rows and
   * blobs once they are past it.
   *
   * Override per upload with `upload(file, { ttl })`.
   *
   * @example [7, "days"]
   */
  ttl?: DurationLike;

  /**
   * Let a client name this storage in `POST /files?bucket=`.
   *
   * Off by default: a storage an app declares for its own server-side writes
   * (build artifacts, exports, backups) is not a place a signed-in user may
   * drop files into just because the name is guessable. A storage the
   * browser uploads to directly opts in. Server code calling
   * `$storage.upload` or `FileService.uploadFile` is unaffected.
   *
   * @default false
   */
  clientUploads?: boolean;

  /**
   * Count this storage's files in their uploader's share of
   * `filesOptions.maxUserSize`.
   *
   * On by default. Set `false` for a storage whose files are an
   * application's own data rather than a person's (build artifacts, exports,
   * backups) that an upload still attributes to whoever made it: the row
   * keeps its `creator`, so the uploader is still shown and still owns it,
   * but the upload is not checked against that user's quota, and the files
   * already in this storage are left out of the sum that quota is read from.
   * Otherwise the account a CI pipeline pushes with fills its quota with
   * builds, and every later upload of that person, to any storage, is
   * refused.
   *
   * They still count toward `filesOptions.maxTotalSize`, which is about the
   * bill rather than about fairness between users.
   *
   * @default true
   */
  userQuota?: boolean;

  /**
   * Storage backend.
   *
   * - `"memory"`: in-process, lost on restart (tests)
   * - a `FileStorageProvider` subclass: e.g. `S3FileStorageProvider`
   * - omitted: the injected default for the environment
   */
  provider?: Service<FileStorageProvider> | "memory";

  /**
   * This interface is **open for augmentation**: a package that adds an
   * upload-time concern declares its own option here rather than getting a
   * field reserved for it in core. Pair it with a `files:upload:before`
   * subscriber that reads `storage.options` and acts on it, and core carries
   * neither the option nor the dependency behind it.
   *
   * ```ts
   * declare module "alepha/api/files" {
   *   interface StoragePrimitiveOptions {
   *     image?: { maxWidth: number };
   *   }
   * }
   * ```
   *
   * Installing such a package makes the option available, typed, at every
   * `$storage({ ... })` call site with no import, and uninstalling it stops
   * those call sites compiling, which is the honest outcome, since the option
   * would no longer do anything.
   */
}

// ---------------------------------------------------------------------------------------------------------------------

export interface StorageUploadOptions {
  /**
   * Who uploaded this. Recorded on the row for audit and ownership checks.
   */
  user?: UserAccountToken;

  /**
   * Free-form labels, queryable via `list({ tags })`.
   */
  tags?: string[];

  /**
   * Lifetime for this file, overriding the storage's `ttl`.
   */
  ttl?: DurationLike;

  /**
   * Exact expiry instant. Takes precedence over `ttl`.
   */
  expirationDate?: string | DateTime;
}

/**
 * The app-level half of a read or delete on a storage handle.
 *
 * The bucket boundary is not in here: the handle applies its own, always.
 */
export interface StorageAccessOptions {
  /**
   * Only act on a file this user uploaded, answering `NotFoundError`
   * otherwise. Ownership is the app's notion, so the app supplies the id -
   * but expressing it here keeps it in the query, where it cannot be
   * forgotten between reading the row and checking it.
   */
  creator?: string;
}

// ---------------------------------------------------------------------------------------------------------------------

export class StoragePrimitive extends Primitive<StoragePrimitiveOptions> {
  /**
   * `boot` for the pure controller rule: read by FileService and the build through alepha.primitives.
   */
  public static override readonly side: PrimitiveSide = "boot";

  /**
   * Megabytes a storage takes when it declares no {@link
   * StoragePrimitiveOptions.maxSize}.
   *
   * Here rather than repeated as a default parameter, because three places
   * needed it and one of them did not have it: the transport deferred to the
   * application-wide 5 MB, so a bucket that declared nothing was held at half
   * what this primitive documents.
   */
  public static readonly DEFAULT_MAX_SIZE_MB = 10;

  public readonly provider = this.$provider();

  protected readonly fileService = $inject(FileService);

  protected readonly settings = $inject(FileSettings);

  public get name(): string {
    return this.options.name ?? this.config.propertyKey;
  }

  /**
   * The size ceiling for this storage, in megabytes: the declared or default
   * size, lowered by the `api.files` parameter's override for it or its
   * app-wide `maxFileSize`.
   *
   * Read from the parameter's cache: the upload path loads it first
   * (`FileService.uploadFile`, and the transport's hook in
   * `StorageMultipartCapProvider`).
   */
  public get maxSize(): number {
    return this.settings.maxSizeOf(
      this.name,
      this.options.maxSize ?? StoragePrimitive.DEFAULT_MAX_SIZE_MB,
    );
  }

  /**
   * Stores the bytes and records the metadata row.
   *
   * Returns the `files` row, so `.id` is the value to persist in your own
   * tables and to hand to `GET /api/files/:id`. (The `blobId` is a storage
   * detail you should not need.)
   *
   * Not atomic: the blob is written first because the row needs its id. If
   * the insert then fails the blob is deleted, so a failure leaves nothing
   * behind rather than an orphan.
   */
  public upload(
    file: FileLike,
    options: StorageUploadOptions = {},
  ): Promise<FileEntity> {
    return this.fileService.uploadFile(file, { ...options, storage: this });
  }

  /**
   * Reads a file back by its row id.
   *
   * Scoped to this storage: an id belonging to another one is a
   * `NotFoundError`, not that storage's file.
   */
  public download(
    id: string | FileEntity,
    options: StorageAccessOptions = {},
  ): Promise<FileLike> {
    return this.fileService.streamFile(id, this.scope(options));
  }

  /**
   * Fetches the metadata row without touching the blob.
   *
   * Scoped to this storage, like {@link download}.
   */
  public get(
    id: string,
    options: StorageAccessOptions = {},
  ): Promise<FileEntity> {
    return this.fileService.getFileById(id, this.scope(options));
  }

  /**
   * Removes both the row and the blob.
   *
   * Scoped to this storage, like {@link download}.
   */
  public async delete(
    id: string,
    options: StorageAccessOptions = {},
  ): Promise<void> {
    await this.fileService.deleteFile(id, this.scope(options));
  }

  /**
   * Removes many files, batching the backend calls where the provider
   * supports it (R2/S3, up to 1000 keys per request).
   *
   * Ids outside this storage are ignored rather than refused, and do not
   * appear in the returned list.
   */
  public async deleteMany(
    ids: string[],
    options: StorageAccessOptions = {},
  ): Promise<string[]> {
    return this.fileService.deleteFiles(ids, this.scope(options));
  }

  /**
   * This handle's boundary, plus whatever ownership the caller added.
   */
  protected scope(options: StorageAccessOptions): FileScope {
    return options.creator
      ? { bucket: this.name, creator: options.creator }
      : { bucket: this.name };
  }

  /**
   * True when a row for this id exists in this storage.
   */
  public exists(id: string): Promise<boolean> {
    return this.fileService.fileExists(id, this.name);
  }

  /**
   * Paginated, filterable listing of this storage's files, a real query
   * against the `files` table.
   *
   * This is the piece raw blob storage cannot give you: `FileStorageProvider`
   * only offers a flat listing capped at the backend's page size (~1000),
   * with no filtering, ordering or total count.
   */
  public list(
    query: Omit<FileQuery, "bucket"> = {},
  ): Promise<Page<FileEntity>> {
    return this.fileService.findFiles({ ...query, bucket: this.name });
  }

  protected $provider(): FileStorageProvider {
    if (!this.options.provider) {
      return this.alepha.inject(FileStorageProvider);
    }
    if (this.options.provider === "memory") {
      return this.alepha.inject(MemoryFileStorageProvider);
    }
    return this.alepha.inject(this.options.provider);
  }
}

$storage[KIND] = StoragePrimitive;
