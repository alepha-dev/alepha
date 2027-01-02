import { useInject } from "alepha/react";
import { useEffect, useRef } from "react";

import { MemberFeedHub } from "../../services/MemberFeedHub.ts";

/**
 * Listen to one `kind` of the member's live feed (#Q4759), and to its
 * resyncs: `onResync` runs on every reconnection, and on a first connection
 * that was slow to come, when what the page shows must be read again.
 *
 * The socket is the shell's, held once per tab: this opens none. A handler
 * that wants fresh data calls `refresh(key)` (the hub's), which waits for a
 * hidden tab to be visible before anything is read.
 *
 * The callbacks are read at call time, so the subscription never restarts
 * for a new closure.
 */
export const useMemberFeed = <T = Record<string, unknown>>(
  kind: string,
  onFrame: (data: T) => void,
  onResync?: () => void,
): MemberFeedHub => {
  const hub = useInject(MemberFeedHub);
  const latest = useRef({ onFrame, onResync });
  latest.current = { onFrame, onResync };

  useEffect(() => {
    const offFrame = hub.on(kind, (data) => latest.current.onFrame(data as T));
    const offResync = hub.onResync(() => latest.current.onResync?.());
    return () => {
      offFrame();
      offResync();
    };
  }, [hub, kind]);

  return hub;
};
