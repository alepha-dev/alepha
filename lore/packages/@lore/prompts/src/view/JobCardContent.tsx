import { Badge, Button } from "@alepha/ui/view";
import {
  AskFirstButton,
  OpenInLore,
  useLoreCall,
  useViewNow,
} from "@lore/core/view";
import { Square } from "lucide-react";
import { useState } from "react";

import { jobInFlight } from "../web/app/components/host-jobs/jobStatusIcon.ts";
import { durationText } from "../web/app/components/host-jobs/jobText.ts";
import JobCardProgress from "./JobCardProgress.tsx";
import JobCardReply from "./JobCardReply.tsx";
import JobCardStatus from "./JobCardStatus.tsx";
import type { FollowedJob } from "./JobFollower.ts";

export interface JobCardContentProps {
  followed: FollowedJob;
  title: { name: string; about?: string };
  /**
   * The job is not the run that was asked for, but the running one it waits
   * behind.
   */
  behind: boolean;
  url?: string;
  refresh: () => Promise<void>;
}

/**
 * A job, as the card shows it once it was read.
 */
const JobCardContent = (props: JobCardContentProps) => {
  const { job, continued } = props.followed;
  const running = jobInFlight(job.status);
  const now = useViewNow(running);
  const call = useLoreCall();
  const [stopping, setStopping] = useState<string>();
  const [refusal, setRefusal] = useState<string>();

  const stop = async () => {
    setRefusal(undefined);
    try {
      await call("job_cancel", { id: job.id });
      setStopping(job.id);
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
      return;
    }
    // Its answer lacks what only one job's read says.
    await props.refresh();
  };

  // A job that never started took no time: how long it waited says nothing.
  const from = Date.parse(job.startedAt ?? job.queuedAt);
  const seconds = running
    ? (now - from) / 1000
    : job.startedAt && job.endedAt
      ? (Date.parse(job.endedAt) - from) / 1000
      : undefined;
  const quiet = [job.machineSlug, job.input.agent].filter(Boolean).join(" · ");

  return (
    <>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 text-base font-semibold break-words">
              {props.title.name}
            </h1>
            <JobCardStatus job={job} />
            {continued && <Badge variant="outline">Continued</Badge>}
          </div>
          {props.title.about && (
            <p className="text-muted-foreground break-words">
              {props.title.about}
            </p>
          )}
        </div>
        {seconds !== undefined && (
          <span className="shrink-0 tabular-nums">{durationText(seconds)}</span>
        )}
      </div>

      {props.behind && (
        <p>
          {running
            ? "Your run starts when this one ends."
            : "This run has ended, and yours starts after it."}
        </p>
      )}
      {job.status === "queued" && job.waitReason && <p>{job.waitReason}</p>}
      {!running && job.waiting && (
        <p>Answer its question in Lore: the work goes on from there.</p>
      )}
      {!running && job.status !== "succeeded" && job.reason && (
        <p className="break-words whitespace-pre-line">{job.reason}</p>
      )}
      {!running && job.result && (
        <JobCardReply text={job.result} cut={job.resultTruncated === true} />
      )}

      <JobCardProgress job={job} now={now} />

      <div className="flex flex-wrap items-center gap-2">
        <p className="text-muted-foreground min-w-0 flex-1">{quiet}</p>
        {running &&
          !props.behind &&
          (stopping === job.id ? (
            <Button size="sm" variant="outlined" loading>
              Stopping
            </Button>
          ) : (
            <AskFirstButton
              label="Stop"
              icon={<Square aria-hidden="true" />}
              question="Stop this job?"
              confirmLabel="Stop it"
              cancelLabel="Keep it running"
              onConfirm={stop}
            />
          ))}
        <OpenInLore url={props.url} />
      </div>
      {refusal && <p className="text-danger-text break-words">{refusal}</p>}
    </>
  );
};

export default JobCardContent;
