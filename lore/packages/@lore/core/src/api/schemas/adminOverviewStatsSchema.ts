import { type Infer, z } from "alepha";

/**
 * Instance-wide overview counts for the admin dashboard (#Q4966).
 *
 * Each section is populated when the caller holds the matching admin read
 * permission (`admin:project:read`, `admin:user:read`, `admin:audit:read`).
 */
export const adminOverviewStatsSchema = z.object({
  projects: z
    .object({
      total: z.integer(),
      current: z.integer(),
      previous: z.integer(),
    })
    .optional(),
  users: z
    .object({
      total: z.integer(),
      connected: z.integer(),
      signups: z.object({
        current: z.integer(),
        previous: z.integer(),
      }),
    })
    .optional(),
  failedAudits: z
    .object({
      current: z.integer(),
      previous: z.integer(),
    })
    .optional(),
});

export type AdminOverviewStats = Infer<typeof adminOverviewStatsSchema>;
