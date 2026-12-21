import { useClient, useInject, useQuery } from "alepha/react";

import type { UserDockController } from "../../../../api/controllers/UserDockController.ts";
import type { DockStatusItem } from "../../../../api/schemas/dockStatusResponseSchema.ts";
import { HOST_JOB_CHANGED } from "../../../../api/schemas/hostJobValues.ts";
import { MemberFeedHub } from "../../services/MemberFeedHub.ts";
import { useMemberFeed } from "../shared/useMemberFeed.ts";

/**
 * The query key the dock's live status counts live under (#Q5394). Invalidated
 * via `MemberFeedHub.refresh` when a host job changes or on feed resync, and
 * by chat's live feed when chat unread changes.
 */
export const DOCK_STATUS_KEY = "dock-status";

/**
 * Live per-project status counts for every docked project (#Q5394): running
 * and stalled agent jobs, open errors, down monitors, open feedback, and
 * unread chat messages.
 *
 * One batched request (`getDockStatus`) for all docked projects so project
 * rail hover cards open with zero layout shift and no per-hover fetch.
 * Refreshed via `MemberFeed` on `job.changed` and feed resync.
 */
export const useDockStatus = (
  projectIds: number[],
): Map<number, DockStatusItem> => {
  const dockApi = useClient<UserDockController>();
  const ids = [...new Set(projectIds)].sort((a, b) => a - b);
  const idKey = ids.join(",");

  const status = useQuery<Map<number, DockStatusItem>>(
    {
      key: [DOCK_STATUS_KEY, idKey],
      enabled: ids.length > 0,
      refetchOnFocus: true,
      // An invalidation drops the entry, and without this the hook reads
      // nothing until the refetch answers: every dot unmounts and comes back,
      // and a running dot's pulse restarts. Opening a chat room marks it read
      // and invalidates this key, so each Project ↔ Chat switch did (#Q5806).
      keepPreviousData: true,
      handler: async () => {
        const answer = await dockApi.getDockStatus({
          body: { projectIds: ids },
        });
        return new Map(answer.items.map((it) => [it.projectId, it]));
      },
      // A hover card's live status that fails to load stays quiet, never a toast.
      onError: () => {},
    },
    [dockApi, idKey],
  );

  const hub = useInject(MemberFeedHub);
  useMemberFeed<{ projectId?: number; status?: string }>(
    HOST_JOB_CHANGED,
    (frame) => {
      if (ids.length === 0) return;
      if (frame.projectId !== undefined && !ids.includes(frame.projectId)) {
        return;
      }
      hub.refresh([DOCK_STATUS_KEY]);
    },
    () => {
      if (ids.length > 0) {
        hub.refresh([DOCK_STATUS_KEY]);
      }
    },
  );

  return status.data ?? new Map();
};
