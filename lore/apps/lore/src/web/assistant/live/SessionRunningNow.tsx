import type { JobCiRun } from "@lore/core/schemas";
import {
  InspectorSection,
  JobCiProgress,
  LiveElapsed,
  LiveRing,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import { useAssistantToolLabel } from "../useAssistantToolLabel.ts";
import LiveProgress from "./LiveProgress.tsx";
import type { SessionLiveStep } from "./SessionLive.ts";
import { useCiLabel } from "./useCiLabel.ts";

export interface SessionRunningNowProps {
  steps: ReadonlyArray<SessionLiveStep>;
  /**
   * The CI runs it started that move, each with the step that started it.
   */
  ciRuns: ReadonlyArray<{ run: JobCiRun; stepId?: string }>;
  onFocusStep: (stepId: string) => void;
}

/**
 * The inspector's list of what the job runs now (#Q6540), each row leading to
 * its step in the session.
 */
const SessionRunningNow = (props: SessionRunningNowProps) => {
  const { tr } = useI18n();
  const toolLabel = useAssistantToolLabel();
  const ciLabelOf = useCiLabel();
  if (props.steps.length === 0 && props.ciRuns.length === 0) return null;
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
      {props.ciRuns.map(({ run, stepId }) => (
        <button
          key={run.id}
          type="button"
          data-testid="session-running-ci"
          disabled={!stepId}
          title={run.name}
          onClick={() => stepId && props.onFocusStep(stepId)}
          className="hover:bg-hover-weak -mx-2 flex min-h-[30px] items-center gap-2 rounded-md px-2 text-left"
        >
          <LiveRing />
          <span className="min-w-0 flex-1 truncate">{ciLabelOf(run)}</span>
          <JobCiProgress run={run} className="w-16" />
          <LiveElapsed since={run.startedAt ?? run.requestedAt} />
        </button>
      ))}
    </InspectorSection>
  );
};

export default SessionRunningNow;
