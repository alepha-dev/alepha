import { InspectorSection } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import { useAssistantToolLabel } from "../useAssistantToolLabel.ts";
import LiveElapsed from "./LiveElapsed.tsx";
import LiveProgress from "./LiveProgress.tsx";
import LiveRing from "./LiveRing.tsx";
import type { SessionLiveStep } from "./SessionLive.ts";

export interface SessionRunningNowProps {
  steps: ReadonlyArray<SessionLiveStep>;
  onFocusStep: (stepId: string) => void;
}

/**
 * The inspector's list of what the job runs now (#Q6540), each row leading to
 * its step in the session.
 */
const SessionRunningNow = (props: SessionRunningNowProps) => {
  const { tr } = useI18n();
  const toolLabel = useAssistantToolLabel();
  if (props.steps.length === 0) return null;
  return (
    <InspectorSection title={tr("assistant.live.now")}>
      {props.steps.map((step, index) => (
        <button
          key={step.id ?? index}
          type="button"
          data-testid="session-running-step"
          disabled={!step.id}
          title={step.label}
          onClick={() => step.id && props.onFocusStep(step.id)}
          className="hover:bg-hover-weak -mx-2 flex min-h-[30px] items-center gap-2 rounded-md px-2 text-left"
        >
          <LiveRing />
          {step.label ? (
            <span className="min-w-0 flex-1 truncate font-mono text-xs">
              {step.label}
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate">
              {toolLabel(step.tool, "running")}
            </span>
          )}
          <LiveProgress run={step.run} className="w-16" />
          <LiveElapsed since={step.startedAt} />
        </button>
      ))}
    </InspectorSection>
  );
};

export default SessionRunningNow;
