import { $module, z } from "alepha";

import { FileStorageProvider } from "./providers/FileStorageProvider.ts";
import {
  LocalFileStorageProvider,
  localFileStorageOptions,
} from "./providers/LocalFileStorageProvider.ts";
import { MemoryFileStorageProvider } from "./providers/MemoryFileStorageProvider.ts";
import { S3FileStorageProvider } from "./providers/S3FileStorageProvider.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./errors/FileNotFoundError.ts";
export * from "./errors/FileTooLargeError.ts";
export * from "./errors/InvalidFileError.ts";
export * from "./providers/FileStorageProvider.ts";
export * from "./providers/LocalFileStorageProvider.ts";
export * from "./providers/MemoryFileStorageProvider.ts";
export * from "./providers/R2FileStorageProvider.ts";
export * from "./providers/S3FileStorageProvider.ts";
export * from "./schemas/s3EnvSchema.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Raw blob storage. **Not the application-facing API.**
 *
 * There is no bucket primitive. Declare file storage with `$storage`
 * (`alepha/api/files`), which pairs every blob with a `files` row and so can
 * offer paginated listing, TTL expiry, tags, checksums, creator tracking and
 * HTTP endpoints.
 *
 * Inject `FileStorageProvider` directly only when you need blobs *without* a
 * database - you get `upload` / `download` / `delete` / `deleteMany` /
 * `exists` / `list`, keyed by a container name you manage yourself, and
 * nothing else.
 *
 * All backends treat the container name as a **key prefix inside one bucket**
 * (`{prefix}/{container}/{fileId}` - the leading prefix comes from
 * `S3_KEY_PREFIX`, else `alepha.name`, never the bucket root) or one
 * directory on disk.
 * A container is never a separate cloud bucket.
 *
 * **Providers:** Memory (testing), Local filesystem, S3-compatible
 * (AWS/MinIO), Cloudflare R2.
 *
 * @module alepha.bucket
 */
export const AlephaBucket = $module({
  name: "alepha.bucket",
  services: [FileStorageProvider],
  variants: [
    MemoryFileStorageProvider,
    LocalFileStorageProvider,
    S3FileStorageProvider,
  ],
  register: (alepha) => {
    const env = alepha.parseEnv(envSchema);
    const useS3 = !!alepha.env.S3_ENDPOINT;
    alepha.with({
      optional: true,
      provide: FileStorageProvider,
      // S3 wins whenever it is configured: a serverless deployment has no
      // disk, but it does have object storage, and falling back to memory
      // there lost every upload on the next isolate.
      use: alepha.isTest()
        ? MemoryFileStorageProvider
        : useS3
          ? S3FileStorageProvider
          : alepha.isServerless()
            ? MemoryFileStorageProvider
            : LocalFileStorageProvider,
    });

    // Let the host decide where local blobs live, the same way `DATABASE_URL`
    // lets it decide where the database lives. Unset, they go to
    // `<DATA_DIR>/buckets` (`DataDirectory` in `alepha/system`).
    //
    // The default root (`node_modules/.alepha`) sits inside the deployed
    // bundle, so a self-hosted platform that unpacks each release into its own
    // directory silently destroys every uploaded file on redeploy unless one of
    // the two is set.
    if (env.STORAGE_PATH) {
      alepha.store.set(localFileStorageOptions.key, {
        storagePath: env.STORAGE_PATH,
      });
    }
  },
});

// ---------------------------------------------------------------------------------------------------------------------

const envSchema = z.object({
  /**
   * Directory where the local file storage provider keeps blobs.
   *
   * Takes precedence over `<DATA_DIR>/buckets` (`DataDirectory` in
   * `alepha/system`). Only used when no `S3_ENDPOINT` is set,
   * which selects the S3 provider instead.
   *
   * @example
   * STORAGE_PATH=/var/lib/myapp/storage
   */
  STORAGE_PATH: z.text({
    default: "",
    secret: false,
    description:
      "Directory where the local file storage provider keeps blobs. Must live outside the deployed bundle to survive a redeploy. Ignored when S3_ENDPOINT is set.",
  }),
});
