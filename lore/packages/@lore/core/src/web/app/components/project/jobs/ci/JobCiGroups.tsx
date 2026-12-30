import { useI18n } from "alepha/react/i18n";
import { useState } from "react";

import {
  type JobCiGroup,
  JobCiRuns,
} from "../../../../../../api/schemas/JobCiRuns.ts";
import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import type { JobCiState } from "../../../../../../api/schemas/jobCiStepSchema.ts";
import JobRunMark from "../../../shared/live/JobRunMark.tsx";
import JobCiFold from "./JobCiFold.tsx";
import JobCiGroupRow from "./JobCiGroupRow.tsx";

export interface JobCiGroupsProps {
  projectId: number;
  run: JobCiRun;
}

/**
 * How many running lines show before the rest is one more.
 */
const LIVE_SHOWN = 6;

/**
 * The jobs of a run that has several: what failed first, then what runs, the
 * rest a line each.
 */
const JobCiGroups = (props: JobCiGroupsProps) => {
  const { tr } = useI18n();
  const [all, setAll] = useState(false);
  const groups = JobCiRuns.groups(props.run.jobs);
  const by = (state: JobCiState) => groups.filter((it) => it.state === state);
  const count = (items: JobCiGroup[]) =>
    items.reduce((sum, it) => sum + it.jobs.length, 0);
  const row = (group: JobCiGroup) => (
    <JobCiGroupRow
      key={group.jobs[0]!.id}
      projectId={props.projectId}
      ci={props.run.ci}
      group={group}
    />
  );
  const live = by("running");
  // One more line would say no more than the job itself.
  const hidden = live.length > LIVE_SHOWN + 1 ? live.slice(LIVE_SHOWN) : [];
  const passed = by("passed");
  const skipped = by("skipped");
  const next = by("pending");
  return (
    <>
      {by("failed").map(row)}
      {(all || hidden.length === 0 ? live : live.slice(0, LIVE_SHOWN)).map(row)}
      {hidden.length > 0 && (
        <li>
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll(!all)}
            className="text-muted-foreground hover:bg-hover-weak flex w-full items-center gap-2 px-2.5 py-1 text-left"
          >
            <JobRunMark state="running" />
            {all
              ? tr("jobs.ci.jobs.fewer")
              : tr("jobs.ci.jobs.running", { args: [String(count(hidden))] })}
          </button>
        </li>
      )}
      {passed.length > 0 && (
        <JobCiFold
          state="passed"
          label={
            count(passed) === 1
              ? tr("jobs.ci.jobs.passed.one")
              : tr("jobs.ci.jobs.passed", { args: [String(count(passed))] })
          }
        >
          {passed.map(row)}
        </JobCiFold>
      )}
      {skipped.length > 0 && (
        <JobCiFold
          state="skipped"
          label={
            count(skipped) === 1
              ? tr("jobs.ci.jobs.skipped.one")
              : tr("jobs.ci.jobs.skipped", { args: [String(count(skipped))] })
          }
        >
          {skipped.map(row)}
        </JobCiFold>
      )}
      {next.length > 0 && (
        <JobCiFold
          state="pending"
          label={
            count(next) === 1
              ? tr("jobs.ci.jobs.next.one")
              : tr("jobs.ci.jobs.next", { args: [String(count(next))] })
          }
        >
          {next.map(row)}
        </JobCiFold>
      )}
    </>
  );
};

export default JobCiGroups;
