import { z } from "alepha";
import { $parameter } from "alepha/api/parameters";

/**
 * Lore-wide soft caps on project / membership / quest growth. Versioned
 * via `$parameter` so an admin can bump them from `/admin/parameters`
 * without a redeploy. Each call site reads the current value with
 * `await this.limits.maxProjectsPerUser.get()` (or the slim helpers
 * below) so a change goes live across instances within one notification
 * round-trip.
 */
export class ProjectLimits {
  limits = $parameter({
    // Name value kept as "lore.campaign.limits", not renamed to
    // "lore.project.limits": `$parameter` persists overrides keyed by this
    // exact string in the `parameters` table (set via /admin/parameters) —
    // same reasoning that keeps the storage bucket names
    // (`campaign-icons`, `archive-blobs`, `petition-attachments`)
    // un-renamed after their entity-level renames. Renaming the key would
    // silently orphan any override an admin has already set, with no error
    // — the app would fall back to the hardcoded `default` below.
    name: "lore.campaign.limits",
    description:
      "Per-user / per-project hard caps. Bump for power users without a redeploy.",
    schema: z.object({
      maxProjectsPerUser: z
        .integer()
        .min(1)
        .max(10_000)
        .meta({ title: "Projects per user" }),
      maxMembersPerProject: z
        .integer()
        .min(1)
        .max(10_000)
        .meta({ title: "Members per project" }),
      maxQuestsPerProject: z
        .integer()
        .min(1)
        .max(100_000)
        .meta({ title: "Quests per project" }),
      maxReleasesPerProject: z
        .integer()
        .min(1)
        .max(1_000)
        .meta({ title: "Releases per project" }),
      /**
       * ⚠️ Optional where the four above are required, and that is not
       * sloppiness.
       *
       * `ParameterProvider` validates content against the current schema only
       * when the stored SCHEMA HASH matches; a version saved under an older
       * hash is returned as-is. So an override an admin has already set for
       * this parameter comes back missing any key added later, and a required
       * key would be `undefined` at the call site with the type saying
       * otherwise. For a retention cap that reads as "keep zero rows".
       *
       * Optional here, with {@link ProjectLimits.DEFAULT_MAX_QUALITY_RUNS}
       * behind it in the helper, so an old override loses the new knob rather
       * than the whole sweep.
       */
      maxQualityRunsPerProject: z
        .integer()
        .min(1)
        .max(100_000)
        .meta({ title: "Quality runs kept per project" })
        .optional(),
      /**
       * Build reports kept per project (#Q6817), optional for the same
       * reason.
       */
      maxBuildReportsPerProject: z
        .integer()
        .min(1)
        .max(100_000)
        .meta({ title: "Build reports kept per project" })
        .optional(),
      /**
       * Commands kept per host, terminal ones, swept by
       * `HostCommandJobs`. Optional for the same reason as the key above:
       * an override saved before this key existed comes back without it.
       */
      maxCommandsPerHost: z
        .integer()
        .min(1)
        .max(100_000)
        .meta({ title: "Commands kept per machine" })
        .optional(),
      /**
       * A repository's size cap, in MiB, checked before a push is accepted
       * where the backend can measure it (bare repositories on disk).
       * Artifacts holds its own cap of 1 GB per repository.
       */
      maxRepositorySizeMb: z
        .integer()
        .min(1)
        .max(1_000_000)
        .meta({ title: "Repository size, in MB" })
        .optional(),
    }),
    default: {
      // Raised from 10 on 2026-09-07 (feedback #P2133). The schema has
      // always allowed up to 10,000; 10 was a number nobody had revisited,
      // and the reporter met it with 8 live projects because the count was
      // also charging them for 7 deleted ones.
      maxProjectsPerUser: 100,
      // Every member counts against one cap. An override
      // already stored in `parameters` wins over these.
      maxMembersPerProject: 5_000,
      maxQuestsPerProject: 100_000,
      maxReleasesPerProject: 200,
      maxQualityRunsPerProject: 500,
      maxBuildReportsPerProject: 500,
      maxCommandsPerHost: 200,
      maxRepositorySizeMb: 1024,
    },
  });

  /**
   * Terminal commands kept per host when nothing says otherwise. Two
   * hundred is months of restarts on a quiet machine and a few weeks of
   * deploys on a busy one, which is as far back as anyone reads a queue.
   */
  public static readonly DEFAULT_MAX_COMMANDS_PER_HOST = 200;

  /**
   * A repository's size cap when nothing says otherwise: Artifacts' own 1 GB,
   * so a Docker Lore refuses what Cloudflare would.
   */
  public static readonly DEFAULT_MAX_REPOSITORY_SIZE_MB = 1024;

  /**
   * Runs kept per project when nothing says otherwise.
   *
   * 500 is roughly a year of daily pushes on one branch, and the reason there
   * is a cap at all rather than a `$storage` TTL: a TTL would have
   * `system.files.purge-deleted` delete the raw reports hourly once past expiry,
   * destroying exactly the history that justifies keeping them.
   */
  public static readonly DEFAULT_MAX_QUALITY_RUNS = 500;

  /**
   * Build reports kept per project when nothing says otherwise: a row per
   * branch and day, as the quality runs.
   */
  public static readonly DEFAULT_MAX_BUILD_REPORTS = 500;

  /**
   * Maximum number of projects a single user can create. Read at the
   * top of `ProjectController.createProject`.
   */
  public async maxProjectsPerUser(): Promise<number> {
    return (await this.limits.get()).maxProjectsPerUser;
  }

  /**
   * Maximum number of members on a single project.
   */
  public async maxMembersPerProject(): Promise<number> {
    return (await this.limits.get()).maxMembersPerProject;
  }

  /**
   * Maximum number of quests under a single project.
   */
  public async maxQuestsPerProject(): Promise<number> {
    return (await this.limits.get()).maxQuestsPerProject;
  }

  /**
   * Maximum number of releases under a single project.
   */
  public async maxReleasesPerProject(): Promise<number> {
    return (await this.limits.get()).maxReleasesPerProject;
  }

  /**
   * Quality runs kept per project. Read by the `$job` sweep in `QualityJobs`.
   *
   * Falls back rather than trusting the stored value to carry the key - see
   * the note on the schema field above.
   */
  public async maxQualityRunsPerProject(): Promise<number> {
    return (
      (await this.limits.get()).maxQualityRunsPerProject ??
      ProjectLimits.DEFAULT_MAX_QUALITY_RUNS
    );
  }

  /**
   * Build reports kept per project. Read by the `$job` sweep in
   * `BuildReportJobs`.
   */
  public async maxBuildReportsPerProject(): Promise<number> {
    return (
      (await this.limits.get()).maxBuildReportsPerProject ??
      ProjectLimits.DEFAULT_MAX_BUILD_REPORTS
    );
  }

  /**
   * Terminal commands kept per host. Read by the `$job` sweep in
   * `HostCommandJobs`, with the same fallback shape as the quality cap.
   */
  public async maxCommandsPerHost(): Promise<number> {
    return (
      (await this.limits.get()).maxCommandsPerHost ??
      ProjectLimits.DEFAULT_MAX_COMMANDS_PER_HOST
    );
  }

  /**
   * A repository's size cap, in bytes. Read before a push on a backend that
   * can measure it.
   */
  public async maxRepositorySizeBytes(): Promise<number> {
    const mb =
      (await this.limits.get()).maxRepositorySizeMb ??
      ProjectLimits.DEFAULT_MAX_REPOSITORY_SIZE_MB;
    return mb * 1024 * 1024;
  }
}
