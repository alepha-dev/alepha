import type { JobStepFull } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";

import JobCardOutputLine from "./JobCardOutputLine.tsx";

export interface JobCardFullOutputProps {
  /**
   * The step read back whole, or `undefined` when the log no longer holds
   * it.
   */
  step: JobStepFull | undefined;
}

/**
 * A command's whole output, read back from its job's log (#Q5878): what
 * the Command and Tests cards show in place of their last lines once
 * "Show all" is pressed.
 */
const JobCardFullOutput = (props: JobCardFullOutputProps) => {
  const { tr } = useI18n();
  const output = props.step?.output;
  if (output === undefined) {
    return (
      <div
        data-testid="job-card-full-output"
        className="text-muted-foreground border-border border-t px-3 py-1.5 text-[11px]"
      >
        {tr("assistant.card.full.gone")}
      </div>
    );
  }
  const lines = output.replace(/\s+$/, "").split(/\r?\n/);
  return (
    <div
      data-testid="job-card-full-output"
      className="text-foreground/90 border-border max-h-96 overflow-auto border-t px-3 py-2 font-mono text-[11px] leading-relaxed"
    >
      {lines.map((line, index) => (
        // Lines of an output have no identity but their place.
        <JobCardOutputLine key={index} line={line} />
      ))}
      {props.step?.truncated && (
        <div className="text-muted-foreground">
          {tr("assistant.card.full.truncated")}
        </div>
      )}
    </div>
  );
};

export default JobCardFullOutput;
