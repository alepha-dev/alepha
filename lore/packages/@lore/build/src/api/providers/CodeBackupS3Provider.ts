import { $env } from "alepha";
import { type S3Env, S3FileStorageProvider } from "alepha/bucket";

import { codeBackupEnvSchema } from "../schemas/codeBackupEnvSchema.ts";

/**
 * The bucket of the daily repository bundles, from the `CODE_BACKUP_S3_*`
 * variables. Used beside the app's own storage, never in its place.
 */
export class CodeBackupS3Provider extends S3FileStorageProvider {
  protected override readEnv(): S3Env {
    const env = $env(codeBackupEnvSchema);
    return {
      S3_ENDPOINT: env.CODE_BACKUP_S3_ENDPOINT,
      S3_BUCKET_NAME: env.CODE_BACKUP_S3_BUCKET_NAME,
      S3_REGION: env.CODE_BACKUP_S3_REGION,
      S3_ACCESS_KEY_ID: env.CODE_BACKUP_S3_ACCESS_KEY_ID,
      S3_SECRET_ACCESS_KEY: env.CODE_BACKUP_S3_SECRET_ACCESS_KEY,
    };
  }
}
