import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { S3mini } from "s3mini";

import type { CloudflareProvisionClient } from "./CloudflareProvisionClient.ts";

/**
 * Deletes and wipes Cloudflare R2 buckets over the S3-compatible protocol for
 * local/CLI teardown (#Q5475).
 *
 * Node-only: reads `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` /
 * `CLOUDFLARE_API_TOKEN` from `process.env` and uses `s3mini`, so this service
 * stays out of the `workerd` entry.
 */
export class R2BucketWiper {
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Whether a Cloudflare error message indicates the bucket is already gone.
   */
  public isMissingBucketError(msg: string): boolean {
    return (
      msg.includes("does not exist") ||
      msg.includes("NoSuchBucket") ||
      msg.includes("bucket not found")
    );
  }

  /**
   * Resolve S3 credentials for wiping an R2 bucket over the S3 protocol.
   *
   * Prefers `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` from the environment;
   * returns `null` when not configured so the caller can fall back to minting
   * an ephemeral bucket-scoped R2 token.
   */
  public resolveCredentials(): {
    accessKeyId: string;
    secretAccessKey: string;
  } | null {
    const accessKeyId = process.env.S3_ACCESS_KEY_ID;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
    if (accessKeyId && secretAccessKey) {
      return { accessKeyId, secretAccessKey };
    }
    return null;
  }

  /**
   * Delete an R2 bucket, emptying it first only when necessary.
   *
   * Cloudflare's REST `DELETE /r2/buckets/:name` succeeds on an empty bucket
   * but rejects a non-empty one. Attempts direct delete first, then empties
   * via S3 and retries once. A missing bucket is a no-op.
   */
  public async deleteBucket(
    api: CloudflareProvisionClient,
    name: string,
    jurisdiction?: string,
  ): Promise<void> {
    try {
      await api.deleteR2Bucket(name);
      return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (this.isMissingBucketError(msg)) {
        return;
      }
      this.log.debug(
        `Direct delete of r2 ${name} failed (${msg}); emptying then retrying.`,
      );
    }

    await this.wipeBucket(api, name, jurisdiction);

    try {
      await api.deleteR2Bucket(name);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (this.isMissingBucketError(msg)) {
        return;
      }
      throw error;
    }
  }

  /**
   * Empty an R2 bucket via the S3-compatible API, aborting pending multipart
   * uploads and deleting objects in batches of 1000.
   */
  public async wipeBucket(
    api: CloudflareProvisionClient,
    bucketName: string,
    jurisdiction?: string,
  ): Promise<void> {
    let creds = this.resolveCredentials();
    let mintedTokenId: string | undefined;

    if (!creds) {
      if (!process.env.CLOUDFLARE_API_TOKEN) {
        this.log.warn(
          `Skipping R2 wipe for ${bucketName}: no S3 credentials ` +
            `(S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY) and no ` +
            `CLOUDFLARE_API_TOKEN to mint a bucket-scoped token. A non-empty ` +
            `bucket must be emptied manually in the Cloudflare dashboard.`,
        );
        return;
      }
      try {
        const tokenName = `alepha-teardown-${bucketName}-${this.dateTime.nowMillis()}`;
        const token = await api.createR2Token(tokenName, bucketName);
        mintedTokenId = token.id;
        creds = {
          accessKeyId: token.accessKeyId,
          secretAccessKey: token.secretAccessKey,
        };
      } catch (error) {
        this.log.warn(
          `Skipping R2 wipe for ${bucketName}: could not mint an R2 token ` +
            `(${error instanceof Error ? error.message : String(error)}). Set S3_ACCESS_KEY_ID / ` +
            `S3_SECRET_ACCESS_KEY for reliable teardown.`,
        );
        return;
      }
    }

    try {
      const accountId = api.account;
      const host = jurisdiction
        ? `${accountId}.${jurisdiction}.r2.cloudflarestorage.com`
        : `${accountId}.r2.cloudflarestorage.com`;

      const client = new S3mini({
        accessKeyId: creds.accessKeyId,
        secretAccessKey: creds.secretAccessKey,
        region: "auto",
        endpoint: `https://${host}/${bucketName}`,
      });

      try {
        const mp = await client.listMultipartUploads();
        if ("listMultipartUploadsResult" in mp) {
          const uploads = mp.listMultipartUploadsResult.uploads ?? [];
          for (const upload of uploads) {
            const u = upload as unknown as {
              Key?: string;
              key?: string;
              UploadId?: string;
              uploadId?: string;
            };
            const key = u.Key ?? u.key;
            const uploadId = u.UploadId ?? u.uploadId;
            if (key && uploadId) {
              await client.abortMultipartUpload(key, uploadId);
            }
          }
        }
      } catch (error) {
        this.log.debug(
          `listMultipartUploads on ${bucketName} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      let cursor: string | undefined;
      let total = 0;
      while (true) {
        const page = await client.listObjectsPaged(
          undefined,
          undefined,
          1000,
          cursor,
        );
        const objects = page?.objects ?? [];
        if (objects.length === 0) {
          break;
        }
        await client.deleteObjects(objects.map((o) => o.Key));
        total += objects.length;
        cursor = page?.nextContinuationToken;
        if (!cursor) {
          break;
        }
      }

      if (total > 0) {
        this.log.info(`Emptied ${total} object(s) from bucket ${bucketName}.`);
      }
    } finally {
      if (mintedTokenId) {
        try {
          await api.deleteR2Token(mintedTokenId);
        } catch (error) {
          this.log.warn(
            `Failed to revoke ephemeral R2 token ${mintedTokenId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  }
}
