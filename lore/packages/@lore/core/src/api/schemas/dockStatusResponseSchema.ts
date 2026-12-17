import { type Infer, z } from "alepha";

/**
 * Lightweight live status counts for each docked project (#Q5394): running and
 * stalled agent jobs, open errors, down monitors, open feedback, and unread
 * chat messages. Fetched in one batched request by `useDockStatus` so project
 * rail hover cards open immediately with zero per-hover requests.
 */
export const dockStatusResponseSchema = z.object({
  items: z.array(
    z.object({
      projectId: z.integer(),
      runningJobs: z.integer().min(0),
      stalledJobs: z.integer().min(0),
      openErrors: z.integer().min(0),
      downMonitors: z.integer().min(0),
      openFeedback: z.integer().min(0),
      unreadChat: z.integer().min(0),
    }),
  ),
});

export type DockStatusResponse = Infer<typeof dockStatusResponseSchema>;
export type DockStatusItem = DockStatusResponse["items"][number];
