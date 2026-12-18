import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import { formatCiDuration, parseCiStepLogs } from "./ciLogParser.ts";
import { CiStatusBadge } from "./CiStatusBadge.tsx";

export interface CiStepLogsViewerProps {
  stdout: string;
  stderr?: string;
  /**
   * Compact height limits for inline cards inside `Job` Agent Sessions
   * (#E236, #Q5599).
   */
  compact?: boolean;
  /**
   * Resets expanded step state when switching active jobs.
   */
  resetKey?: string;
}

/**
 * Collapsible per-step log viewer parsed from Bay's `::group::` /
 * `::endgroup::` markers on merged `stdout` (#E231, #Q5508, #Q5599).
 * Shared between `CodeRepoCiRunPage` and inline `JobChildCiCard`.
 */
const CiStepLogsViewer = (props: CiStepLogsViewerProps) => {
  const { tr } = useI18n();
  const [expandedSteps, setExpandedSteps] = useState<Record<number, boolean>>(
    {},
  );
  const [lastResetKey, setLastResetKey] = useState(props.resetKey);
  if (lastResetKey !== props.resetKey) {
    setLastResetKey(props.resetKey);
    setExpandedSteps({});
  }

  const parsed = parseCiStepLogs(props.stdout);
  const maxHeightClass = props.compact ? "max-h-60" : "max-h-[50vh]";
  const emptyMaxHeightClass = props.compact ? "max-h-60" : "max-h-[60vh]";

  const toggleStep = (index: number, defaultOpen: boolean) => {
    setExpandedSteps((prev) => ({
      ...prev,
      [index]: !(prev[index] ?? defaultOpen),
    }));
  };

  if (parsed.steps.length === 0) {
    return (
      <pre
        data-testid="ci-step-logs-raw"
        className={cn(
          "bg-muted/40 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre-wrap",
          emptyMaxHeightClass,
        )}
      >
        {parsed.preamble.length > 0
          ? parsed.preamble.join("\n")
          : props.stderr || tr("code.ci.run.noLogs")}
      </pre>
    );
  }

  return (
    <div data-testid="ci-step-logs-list" className="flex flex-col gap-2">
      {parsed.preamble.length > 0 && (
        <pre className="bg-muted/30 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre-wrap">
          {parsed.preamble.join("\n")}
        </pre>
      )}
      {parsed.steps.map((step) => {
        const defaultOpen =
          step.status === "failed" || step.status === "running";
        const isOpen = expandedSteps[step.index] ?? defaultOpen;
        return (
          <div
            key={step.index}
            data-testid="ci-step-log-item"
            className="overflow-hidden rounded-md border"
          >
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => toggleStep(step.index, defaultOpen)}
              className="bg-muted/30 hover:bg-hover-weak flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium"
            >
              <span className="flex items-center gap-1.5">
                {isOpen ? (
                  <ChevronDown className="size-3.5" />
                ) : (
                  <ChevronRight className="size-3.5" />
                )}
                <span>{step.name}</span>
              </span>
              <span className="flex items-center gap-2">
                <span className="text-muted-foreground font-mono">
                  {formatCiDuration(step.durationMs)}
                </span>
                <CiStatusBadge status={step.status} />
              </span>
            </button>
            {isOpen && (
              <pre
                data-testid="ci-step-log-output"
                className={cn(
                  "bg-background overflow-auto border-t p-3 font-mono text-xs whitespace-pre-wrap",
                  maxHeightClass,
                )}
              >
                {step.lines.length > 0
                  ? step.lines.join("\n")
                  : tr("code.ci.run.emptyStep")}
              </pre>
            )}
          </div>
        );
      })}
    </div>
  );
};

export default CiStepLogsViewer;
