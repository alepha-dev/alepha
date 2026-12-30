import { JobCiRuns } from "@lore/core/schemas";
import {
  JobCiProgress,
  JobCiStatus,
  LiveElapsed,
  LiveRing,
} from "@lore/core/web";

import LiveProgress from "./LiveProgress.tsx";
import type { SessionLiveState } from "./SessionLive.ts";
import { useLiveLabel } from "./useLiveLabel.ts";

export interface SessionLiveStripProps {
  live: SessionLiveState;
}

/**
 * What the job waits on, above the message box (#Q6540): between two turns
 * nothing else on the page moves.
 */
const SessionLiveStrip = (props: SessionLiveStripProps) => {
  const labelOf = useLiveLabel();
  const { ci, main } = props.live;
  const at = ci && JobCiRuns.current(ci);
  return (
    <div
      data-testid="session-live-strip"
      className="bg-muted/60 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs"
    >
      <LiveRing />
      <span className="shrink-0 font-medium">
        {/* A call runs beside the CI run: the strip is the run's. */}
        {labelOf(ci ? { ...props.live, phase: "waiting" } : props.live)}
      </span>
      {ci ? (
        <span
          title={at}
          className={
            at
              ? "text-muted-foreground min-w-0 truncate font-mono text-[11px]"
              : "text-muted-foreground min-w-0 truncate"
          }
        >
          {at ?? <JobCiStatus run={ci} />}
        </span>
      ) : null}
      {!ci && main?.label && (
        <span
          title={main.label}
          className="text-muted-foreground min-w-0 truncate font-mono text-[11px]"
        >
          {main.label}
        </span>
      )}
      <span className="flex-1" />
      {ci ? (
        <JobCiProgress run={ci} className="w-24 max-sm:hidden" />
      ) : (
        <LiveProgress run={main?.run} className="w-24 max-sm:hidden" />
      )}
      <LiveElapsed
        since={
          ci
            ? (ci.startedAt ?? ci.requestedAt)
            : (main?.startedAt ?? props.live.since)
        }
      />
    </div>
  );
};

export default SessionLiveStrip;
