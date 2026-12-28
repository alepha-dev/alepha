import { type Infer, z } from "alepha";

/**
 * The bucket of the daily repository bundles, apart from the app's `S3_*` one
 * so the key that writes uploads cannot reach them.
 *
 * All or nothing: with `CODE_BACKUP_S3_ENDPOINT` unset the daily bundles go to
 * the app's own storage, and with it set the three others are required.
 */
export const codeBackupEnvSchema = z.object({
  /**
   * S3 endpoint of the bucket, e.g. `https://s3.eu-central-003.backblazeb2.com`.
   */
  CODE_BACKUP_S3_ENDPOINT: z.string().meta({ secret: false }),

  CODE_BACKUP_S3_BUCKET_NAME: z.string().meta({ secret: false }),

  /**
   * @default "auto"
   */
  CODE_BACKUP_S3_REGION: z.string().meta({ secret: false }).optional(),

  /**
   * A key that lists, reads and writes, and cannot delete or edit the bucket.
   */
  CODE_BACKUP_S3_ACCESS_KEY_ID: z.string(),

  CODE_BACKUP_S3_SECRET_ACCESS_KEY: z.string(),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof codeBackupEnvSchema>> {}
}
