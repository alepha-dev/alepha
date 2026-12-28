import { type Infer, z } from "alepha";

export const s3EnvSchema = z.object({
  /**
   * S3 endpoint URL. The bucket name is appended (path-style) per request.
   *
   * Examples:
   * - AWS S3: `https://s3.us-east-1.amazonaws.com`
   * - Cloudflare R2: `https://<account-id>.r2.cloudflarestorage.com`
   * - MinIO: `http://localhost:9000`
   * - DigitalOcean Spaces: `https://<region>.digitaloceanspaces.com`
   */
  S3_ENDPOINT: z.string().meta({ secret: false }),

  /**
   * The one S3 bucket that holds every container.
   *
   * Containers are key prefixes inside it, not separate buckets.
   */
  S3_BUCKET_NAME: z.string().meta({ secret: false }),

  /**
   * AWS region or "auto" for R2.
   *
   * @default "auto"
   */
  S3_REGION: z.string().meta({ secret: false }).optional(),

  /**
   * Access key ID for S3 authentication.
   */
  S3_ACCESS_KEY_ID: z.string(),

  /**
   * Secret access key for S3 authentication.
   */
  S3_SECRET_ACCESS_KEY: z.string(),

  /**
   * Key prefix for every object this app writes, so several apps can share one
   * bucket without seeing each other's keys.
   *
   * Takes precedence over `APP_NAME`, which is the older way to say the same
   * thing and remains the fallback so already-deployed objects do not move.
   * Prefer this one from a deployment: `APP_NAME` also namespaces cookies and
   * the `Server-Timing` header, so a host that repurposed it to lay out object
   * storage would log every user out as a side effect.
   *
   * @example
   * S3_KEY_PREFIX=apps/lore/production/blobs
   */
  S3_KEY_PREFIX: z.string().meta({ secret: false }).optional(),
});

export type S3Env = Infer<typeof s3EnvSchema>;

declare module "alepha" {
  interface Env extends Partial<S3Env> {}
}
