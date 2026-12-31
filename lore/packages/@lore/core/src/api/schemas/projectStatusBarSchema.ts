import { type Infer, z } from "alepha";

/**
 * Snapshot backing the project status bar (#Q5518).
 *
 * Each section is optional and omitted when the underlying feature is not
 * configured, has nothing to report, or the viewer lacks the permission it
 * reads under (so a member without `account:read` or `machine:read` still gets
 * a 200 with the sections they may see).
 */
export const projectStatusBarSchema = z.object({
  /**
   * Quest Flow landing (#Q5777): the branches waiting to land, the landing
   * job while one runs, and whether the viewer may start one now. Omitted
   * when nothing is waiting and no landing job runs.
   */
  landing: z
    .object({
      /**
       * One entry per branch waiting (#Q5815): the branch its quests were
       * recorded on, whatever its name, its landing quests, and its epic
       * when they are an epic's.
       */
      branches: z.array(
        z.object({
          branch: z.string(),
          quests: z.array(
            z.object({ shortId: z.integer().min(1), title: z.string() }),
          ),
          epic: z
            .object({ number: z.integer().min(1), title: z.string() })
            .optional(),
        }),
      ),
      /**
       * The `land` job, queued or running. Shown to members with
       * `machine:read` only.
       */
      job: z
        .object({
          id: z.uuid(),
          status: z.enum(["queued", "running"]),
          sessionRoomId: z.string().optional(),
        })
        .optional(),
      /**
       * Whether the viewer may start `land` now: `machine:read`, the
       * `prompts` capability on, the built-in prompt registered, a merge
       * policy other than `review`, a ready Agent host, branches waiting and
       * no landing job running.
       */
      canLand: z.boolean(),
    })
    .optional(),

  /**
   * Rate-limit quota for the project's default agent account (or host-signed-in
   * default agent) when quota data is available.
   */
  agentQuota: z
    .object({
      name: z.string(),
      provider: z.string(),
      source: z.enum(["account", "host"]),
      exhausted: z.boolean().optional(),
      limitedUntil: z.string().optional(),
      asOf: z.string().optional(),
      windows: z.array(
        z.object({
          label: z.string(),
          status: z.string(),
          usedPercent: z.integer().min(0).max(100),
          resetsAt: z.string().optional(),
          overage: z.boolean().optional(),
        }),
      ),
    })
    .optional(),

  /**
   * Machines held or borrowed by this project (online vs offline).
   * Omitted when the project has no machines or the viewer lacks `machine:read`.
   */
  machines: z
    .object({
      online: z.integer().min(0),
      offline: z.integer().min(0),
      total: z.integer().min(0),
      upgradable: z.integer().min(0),
      items: z.array(
        z.object({
          id: z.uuid(),
          slug: z.string(),
          label: z.string().optional(),
          online: z.boolean(),
          default: z.boolean().optional(),
          upgradable: z.boolean(),
          version: z.string().optional(),
          cpu: z.number().optional(),
          memory: z.number().optional(),
          disk: z.number().optional(),
          runningJobs: z.integer().min(0),
          maxJobs: z.integer().min(0),
          queuedJobs: z.integer().min(0),
          offlineSince: z.string().optional(),
        }),
      ),
    })
    .optional(),

  /**
   * Latest pushed CI coverage run (lines, functions, and statements and
   * branches when the run measured them).
   * Omitted when Reports > Quality is off, the viewer lacks `quality:read`, or
   * nothing has been pushed yet.
   */
  coverage: z
    .object({
      lines: z.number(),
      functions: z.number(),
      statements: z.number().optional(),
      branches: z.number().optional(),
      deltaLines: z.number().optional(),
      testsTotal: z.integer().min(0),
      testsPassed: z.integer().min(0),
      testsFailed: z.integer().min(0),
      testsSkipped: z.integer().min(0),
      branch: z.string(),
      commitSha: z.string(),
      day: z.string(),
    })
    .optional(),
});

export type ProjectStatusBar = Infer<typeof projectStatusBarSchema>;
