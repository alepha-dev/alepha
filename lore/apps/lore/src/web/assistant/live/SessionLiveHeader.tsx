import LiveElapsed from "./LiveElapsed.tsx";
import LiveRing from "./LiveRing.tsx";
import type { SessionLiveState } from "./SessionLive.ts";
import { useLiveLabel } from "./useLiveLabel.ts";

export interface SessionLiveHeaderProps {
  live: SessionLiveState;
}

/**
 * What the job does now and for how long, in the session's top bar (#Q6540).
 */
const SessionLiveHeader = (props: SessionLiveHeaderProps) => {
  const labelOf = useLiveLabel();
  return (
    <div
      data-testid="session-live-header"
      data-phase={props.live.phase}
      className="flex min-w-0 shrink-0 items-center gap-1.5 text-xs"
    >
      <LiveRing />
      <span aria-live="polite" className="truncate font-medium max-sm:sr-only">
        {labelOf(props.live)}
      </span>
      <LiveElapsed since={props.live.since} />
    </div>
  );
};

export default SessionLiveHeader;
