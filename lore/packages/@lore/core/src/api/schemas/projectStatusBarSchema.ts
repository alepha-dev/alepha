import { type Infer, z } from "alepha";

import { pullRequestStateSchema } from "./pullRequestStateSchema.ts";

/**
 * Snapshot backing the desktop-only project status bar (#Q5518).
 *
 * Each section is optional and omitted when the underlying feature is not
 * configured, has nothing to report, or the viewer lacks the permission it
 * reads under (so a member without `account:read` or `machine:read` still gets
 * a 200 with the sections they may see).
 */
export const projectStatusBarSchema = z.object({
  /**
   * Open and draft pull requests for the project's connected repository
   * (GitHub/GitLab today, extensible for future Lore-native PRs).
   * Omitted when the project has no connected repository.
   */
  pullRequests: z
    .object({
      source: z.enum(["github", "gitlab", "lore"]),
      repository: z.string(),
      repositoryUrl: z.string().optional(),
      openCount: z.integer().min(0),
      draftCount: z.integer().min(0),
      total: z.integer().min(0),
      failingCount: z.integer().min(0),
      readyCount: z.integer().min(0),
      /**
       * Whether the viewer may trigger the `land-pull-requests` workflow from
       * this bar: `machine:read`, `prompts` capability on, the built-in prompt
       * registered, a ready Agent host, a landing-capable forge, and a merge
       * policy other than `review`.
       */
      canLand: z.boolean(),
      /**
       * True while a non-held landing batch is already in flight.
       */
      landingBusy: z.boolean(),
      landingPrNumber: z.integer().optional(),
      landingPrUrl: z.string().optional(),
      items: z.array(
        pullRequestStateSchema.extend({
          /**
           * Whether this specific pull request can be handed to the lander.
           */
          canLand: z.boolean(),
          /**
           * Whether the viewer can launch `fix-pr` on this pull request
           * (#Q5545): open, targets the default branch, in conflict / failing /
           * skipped, and neither from a fork nor modifying workflows.
           */
          canFix: z.boolean().optional(),
          /**
           * Why Fix PR is disabled on a qualifying pull request (#Q5545).
           */
          fixDisabledReason: z.enum(["workflows", "fork"]).optional(),
          /**
           * Active `fix-pr` job currently queued or running on this pull
           * request (#Q5545).
           */
          fixJobId: z.uuid().optional(),
          /**
           * Backing `Job` Agent Session room for `fixJobId` (#E236, #Q5600).
           */
          fixJobSessionRoomId: z.string().optional(),
        }),
      ),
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
   * Latest pushed CI coverage run (lines, statements, functions, branches).
   * Omitted when Reports > Quality is off, the viewer lacks `quality:read`, or
   * nothing has been pushed yet.
   */
  coverage: z
    .object({
      lines: z.number(),
      statements: z.number(),
      functions: z.number(),
      branches: z.number(),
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
