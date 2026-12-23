import { z } from "alepha";
import { $parameter } from "alepha/api/parameters";

/**
 * How much one project may keep in its artifact registry (#Q4542).
 *
 * Until these, nothing bounded growth: a project could push any number of
 * builds and store any total, and the one cap there was, the archive's size,
 * was a static `z.file({ maxBytes })` that only a redeploy could move.
 *
 * Three caps, read by `ArtifactService` on every push:
 *
 * - **rows per project**, archives and images together, checked only when a
 *   push would add a row: a re-push, a `latest` replace and a `--force` add
 *   none;
 * - **one archive's size**, under a platform ceiling the push schema keeps;
 * - **the archives' total**, the sum of `artifacts.size` over the project's
 *   archives. Images store no bytes in Lore and do not count toward it.
 */
export class ArtifactLimits {
  /**
   * Rows per project when nothing says otherwise: a hundred is months of
   * pinned releases for a project with a few apps, `latest` costing one row
   * per app and runtime however often it moves.
   */
  public static readonly DEFAULT_MAX_ARTIFACTS = 100;

  /**
   * One archive's size when nothing says otherwise (#Q5324). Sized well above
   * typical packed Alepha apps while leaving headroom below Cloudflare
   * Tunnel's 100 MB request body ceiling.
   */
  public static readonly DEFAULT_MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;

  /**
   * The archives' total per project when nothing says otherwise.
   */
  public static readonly DEFAULT_MAX_BYTES_PER_PROJECT = 1000 * 1024 * 1024;

  /**
   * The most one archive may weigh, whatever an admin sets.
   *
   * ## ⚠️ Bounded by ingress and buffering, not by taste
   *
   * Cloudflare Tunnel (Free/Pro) enforces a 100 MB HTTP request body cap
   * (`413` at the edge before reaching Lore), and `z.file({ maxBytes })`
   * buffers the upload in RAM before `$secure` runs (`ServerMultipartProvider`).
   * 96 MB stays under the 100 MB ingress limit with room for multipart framing
   * and auxiliary parts (`assets`, `schema`, `commits`) while bounding
   * unauthenticated buffering; the parameter can only lower it.
   */
  public static readonly MAX_ARTIFACT_BYTES = 96 * 1024 * 1024;

  /**
   * Overridable from `/admin/parameters` without a redeploy, as
   * `DeployLimits` and `ProjectLimits` are.
   *
   * ⚠️ Every key is OPTIONAL, for the reason `ProjectLimits` writes down:
   * `ParameterProvider` returns a version saved under an older schema hash
   * as-is, so a key added later comes back `undefined` from an override an
   * admin already set. The helpers below put the default behind each one.
   */
  public readonly limits = $parameter({
    name: "lore.artifact.limits",
    description:
      "How many artifacts a project may keep, how large one archive may be, and how many bytes its archives may hold in all.",
    schema: z.object({
      maxArtifactsPerProject: z
        .integer()
        .min(1)
        .max(100_000)
        .meta({ title: "Artifacts per project" })
        .optional(),
      // Capped by the platform; see MAX_ARTIFACT_BYTES.
      maxArtifactBytes: z
        .integer()
        .min(1024)
        .max(ArtifactLimits.MAX_ARTIFACT_BYTES)
        .meta({ title: "Largest archive", $control: { unit: "bytes" } })
        .optional(),
      maxBytesPerProject: z
        .integer()
        .min(1024)
        .max(1024 * 1024 * 1024 * 1024)
        .meta({
          title: "All archives of a project",
          $control: { unit: "bytes" },
        })
        .optional(),
    }),
    default: {
      maxArtifactsPerProject: ArtifactLimits.DEFAULT_MAX_ARTIFACTS,
      maxArtifactBytes: ArtifactLimits.DEFAULT_MAX_ARTIFACT_BYTES,
      maxBytesPerProject: ArtifactLimits.DEFAULT_MAX_BYTES_PER_PROJECT,
    },
  });

  public async maxArtifactsPerProject(): Promise<number> {
    return (
      (await this.limits.get()).maxArtifactsPerProject ??
      ArtifactLimits.DEFAULT_MAX_ARTIFACTS
    );
  }

  /**
   * One archive's cap, never past {@link MAX_ARTIFACT_BYTES}.
   *
   * ⚠️ Clamped here as well as in the schema, as `DeployLimits.timeoutMs()`
   * is: a version saved under an older schema comes back as-is, unchecked.
   */
  public async maxArtifactBytes(): Promise<number> {
    return Math.min(
      (await this.limits.get()).maxArtifactBytes ??
        ArtifactLimits.DEFAULT_MAX_ARTIFACT_BYTES,
      ArtifactLimits.MAX_ARTIFACT_BYTES,
    );
  }

  public async maxBytesPerProject(): Promise<number> {
    return (
      (await this.limits.get()).maxBytesPerProject ??
      ArtifactLimits.DEFAULT_MAX_BYTES_PER_PROJECT
    );
  }

  /**
   * A byte count as a person reads it in a refusal: `64 MB`, `1.4 MB`.
   */
  public static megabytes(bytes: number): string {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
}
