import type {
  AgentTranscriptTotals,
  HostJobResource,
} from "@lore/core/schemas";

import JobStatusBadge from "./JobStatusBadge.tsx";
import { durationText } from "./jobText.ts";
import { useJobFacts } from "./useJobFacts.ts";

export interface ProjectJobHeaderProps {
  job: HostJobResource;
  totals?: AgentTranscriptTotals;
  /**
   * The model the agent CLI reported at its start, read from the transcript.
   */
  sessionModel?: string;
}

/**
 * A finished job's key facts, at the top of its transcript (#Q4731): its
 * status and duration, then what started it, where and with what it ran, on
 * what code, and what it spent. They leave the aside once the job is done,
 * which keeps the rest; a phone, which shows no aside, reads them here.
 */
const ProjectJobHeader = (props: ProjectJobHeaderProps) => {
  const { job } = props;
  const facts = useJobFacts(job, {
    ...(props.totals ? { totals: props.totals } : {}),
    ...(props.sessionModel ? { sessionModel: props.sessionModel } : {}),
  });
  const rows = [...facts.cause, ...facts.ran, ...facts.code, ...facts.usage];

  return (
    <header
      className="bg-card flex flex-col gap-3 rounded-lg border px-4 py-3"
      data-testid="job-header"
    >
      <span className="flex items-center gap-2 text-sm">
        <JobStatusBadge status={job.status} />
        {facts.seconds !== undefined && (
          <span
            className="text-muted-foreground tabular-nums"
            data-testid="job-header-duration"
          >
            {durationText(facts.seconds)}
          </span>
        )}
      </span>
      {rows.length > 0 && (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {rows.map((row) => (
            <div key={row.label} className="flex min-w-0 flex-col">
              <dt className="text-muted-foreground text-xs">{row.label}</dt>
              <dd className="break-words">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </header>
  );
};

export default ProjectJobHeader;
