import { $storage } from "alepha/api/files";

import { ArtifactLimits } from "./ArtifactLimits.ts";
import { ArtifactService } from "./ArtifactService.ts";

/**
 * The deploy package's buckets, as a boot class listed in its module (#Q3404).
 *
 * A `$storage` is a boot primitive: an upload names its bucket, and the
 * bucket is looked up by name among every declared one, so it has to exist
 * before the first request. Declared on a controller, it made the
 * controller a boot class; declared here, the controllers stay pure and
 * reach their bucket through this class.
 */
export class DeployBuckets {
  public static readonly ERROR_ATTACHMENT_BUCKET = "error-attachments";
  public static readonly ERROR_ATTACHMENT_MAX_SIZE_MB = 10;

  /**
   * Bucket for files attached to error thread comments (#Q5719).
   */
  public readonly errorAttachments = $storage({
    name: DeployBuckets.ERROR_ATTACHMENT_BUCKET,
    description: "Error thread comment attachments",
    maxSize: DeployBuckets.ERROR_ATTACHMENT_MAX_SIZE_MB,
  });

  /**
   * Where the tarballs live.
   *
   * ## ⚠️ The ceiling, and what it is really bounding
   *
   * {@link ArtifactLimits.MAX_ARTIFACT_BYTES}, 96 MB: the ingress/buffering
   * ceiling, which the project's own cap (`lore.artifact.limits`, 64 MB by
   * default, #Q4542, #Q5324) can only lower.
   *
   * It is not only a storage quota. `z.file()` materialises the part before
   * `$secure` runs, so this number is also how much an UNAUTHENTICATED request
   * can buffer in RAM, and it stays under Cloudflare Tunnel's 100 MB request
   * body cap with room for multipart framing and auxiliary parts.
   *
   * The MIME list is the zstd and gzip families plus the catch-all every
   * `curl -F` sends. It is a usability guard rather than a security control -
   * the type is client-supplied - and the real check on the content is that
   * the bytes have to decompress into a tar carrying a readable
   * `manifest.json`.
   *
   * ⚠️ **gzip stays listed.** `alepha pack` produces zstd now, but artifacts
   * pushed before the move are still in the registry and a re-push of one must
   * not be refused on its type.
   */
  public readonly artifacts = $storage({
    name: ArtifactService.BUCKET,
    description: "Build artifacts pushed by CI",
    maxSize: ArtifactLimits.MAX_ARTIFACT_BYTES / (1024 * 1024),
    // The pusher is recorded on the file (#Q4541), not charged for it: the
    // account CI pushes with would fill its 1 GB `maxUserSize` with builds
    // in a few dozen pushes, then have its own attachments refused too. The
    // project's caps are `lore.artifact.limits`; the total still counts.
    userQuota: false,
    mimeTypes: [
      "application/zstd",
      "application/x-zstd",
      "application/gzip",
      "application/x-gzip",
      "application/x-compressed-tar",
      "application/octet-stream",
    ],
  });
}
