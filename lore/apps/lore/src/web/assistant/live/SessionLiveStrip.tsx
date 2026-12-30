import LiveElapsed from "./LiveElapsed.tsx";
import LiveProgress from "./LiveProgress.tsx";
import LiveRing from "./LiveRing.tsx";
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
  const main = props.live.main;
  return (
    <div
      data-testid="session-live-strip"
      className="bg-muted/60 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs"
    >
      <LiveRing />
      <span className="shrink-0 font-medium">{labelOf(props.live)}</span>
      {main?.label && (
        <span
          title={main.label}
          className="text-muted-foreground min-w-0 truncate font-mono text-[11px]"
        >
          {main.label}
        </span>
      )}
      <span className="flex-1" />
      <LiveProgress run={main?.run} className="w-24 max-sm:hidden" />
      <LiveElapsed since={main?.startedAt ?? props.live.since} />
    </div>
  );
};

export default SessionLiveStrip;
