import { cn } from "@alepha/ui";
import { TraceRuns } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import LiveElapsed from "./LiveElapsed.tsx";
import LiveRing from "./LiveRing.tsx";
import type { SessionLiveState } from "./SessionLive.ts";
import { useLiveLabel } from "./useLiveLabel.ts";

export interface SessionLiveHeaderProps {
  live: SessionLiveState;
  /**
   * It writes nothing: when it last did (#Q6544).
   */
  silentSince?: string;
}

/**
 * What the job does now and for how long, in the session's top bar (#Q6540).
 */
const SessionLiveHeader = (props: SessionLiveHeaderProps) => {
  const { tr } = useI18n();
  const labelOf = useLiveLabel();
  const run = props.live.main?.run;
  const tone = props.silentSince
    ? "warn"
    : run && TraceRuns.failed(run)
      ? "bad"
      : "live";
  return (
    <div
      data-testid="session-live-header"
      data-phase={props.live.phase}
      data-tone={tone}
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-1.5 text-xs",
        tone === "warn" && "text-warning-text",
        tone === "bad" && "text-danger-text",
      )}
    >
      <LiveRing
        className={
          tone === "warn"
            ? "border-warning animate-none"
            : tone === "bad"
              ? "border-danger"
              : undefined
        }
      />
      <span aria-live="polite" className="truncate font-medium max-sm:sr-only">
        {props.silentSince
          ? tr("assistant.live.silent.header")
          : labelOf(props.live)}
      </span>
      <LiveElapsed
        since={props.silentSince ?? props.live.since}
        className={tone === "live" ? undefined : "text-current opacity-80"}
      />
    </div>
  );
};

export default SessionLiveHeader;
