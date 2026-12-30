import { cn } from "@alepha/ui";
import { JobCiRuns, TraceRuns } from "@lore/core/schemas";
import { LiveElapsed, LiveRing } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { SessionLiveState } from "./SessionLive.ts";
import { useCiLabel } from "./useCiLabel.ts";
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
  const ciLabelOf = useCiLabel();
  const ci = props.live.phase === "waiting" ? props.live.ci : undefined;
  const run = props.live.main?.run;
  const tone = props.silentSince
    ? "warn"
    : (run && TraceRuns.failed(run)) || (ci && JobCiRuns.failed(ci))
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
          : ci
            ? ciLabelOf(ci)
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
