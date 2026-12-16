import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  cn,
  textLinkUnderlineClassName,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { DetailAside, type DetailAsideRow } from "@alepha/ui/shell";
import type {
  AgentTranscriptTotals,
  HostJobResource,
  PromptJobArg,
} from "@lore/core/schemas";
import { AgentJobStepper, type I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";

import JobStatusBadge from "./JobStatusBadge.tsx";
import { durationText } from "./jobText.ts";
import JobUsualBar from "./JobUsualBar.tsx";
import ProjectJobLandingBatch from "./ProjectJobLandingBatch.tsx";
import ProjectJobPullRequests from "./ProjectJobPullRequests.tsx";
import { useJobFacts } from "./useJobFacts.ts";

export interface ProjectJobAsideProps {
  job: HostJobResource;
  projectSlug: string;
  /**
   * The prompt's title, when the project still has it; a deleted custom
   * prompt shows its name, unlinked.
   */
  promptTitle?: string;
  totals?: AgentTranscriptTotals;
  /**
   * The model the agent CLI reported at its start, read from the
   * transcript (#Q4304): the Model row's last fallback, for a running job
   * the server has not named one for yet.
   */
  sessionModel?: string;
  /**
   * Whether the job is done: its key facts then head the transcript
   * (`ProjectJobHeader`), and the aside leaves them out (#Q4731).
   */
  done?: boolean;
  /**
   * The pull request whose Land the PR dialog opens with the page (#Q4696).
   */
  land?: number;
}

/**
 * The job's identity (#Q4286): titled by its prompt and args as a person
 * says them, its status and duration, the prompt it ran, and its facts as
 * rows. Hidden below `md`, as on every detail page: the Transcript tab
 * carries the status, the failure and the reply on its own, and once the
 * job is done its key facts too (#Q4731).
 */
const ProjectJobAside = (props: ProjectJobAsideProps) => {
  const { tr, l } = useI18n<I18n, "en">();
  const { job } = props;
  const base = `/${props.projectSlug}` as const;
  const hrefOf = (arg: PromptJobArg): `/${string}` | undefined => {
    if (arg.type === "quest") return `${base}/quests/${arg.value}`;
    if (arg.type === "epic") return `${base}/epics/${arg.value}`;
    if (arg.type === "feedback")
      return `${base}/feedback?feedback=${arg.value}`;
    return undefined;
  };
  const title = job.prompt ? (props.promptTitle ?? job.prompt) : job.kind;
  const row = (
    label: string,
    value: React.ReactNode | undefined,
  ): DetailAsideRow[] =>
    value === undefined || value === "" ? [] : [{ label, value }];
  const facts = useJobFacts(job, {
    ...(props.totals ? { totals: props.totals } : {}),
    ...(props.sessionModel ? { sessionModel: props.sessionModel } : {}),
  });
  const seconds = facts.seconds;
  // Once the job is done, its key facts head its transcript (#Q4731): the
  // aside keeps the rest, rather than saying them twice.
  const done = props.done ?? false;

  const joined = (...parts: Array<string | undefined>) =>
    parts.filter((it) => it !== undefined && it !== "").join(" · ");
  const time = (at: string | undefined) =>
    at ? l(at, { date: "lll" }) : undefined;
  // When it ran, in one row (#Q4583): its start, or its queueing while it
  // waits, with the three times on hover and under Details.
  const times = joined(
    `${tr("jobs.field.queued")} ${time(job.queuedAt)}`,
    job.startedAt
      ? `${tr("jobs.field.started")} ${time(job.startedAt)}`
      : undefined,
    job.endedAt ? `${tr("jobs.field.ended")} ${time(job.endedAt)}` : undefined,
  );
  const failed = job.exitCode !== undefined && job.exitCode !== 0;

  // What a reader looks for, one fact a row (#Q4583): what started it,
  // where and with what it ran, when, on what code, what it opened and what
  // it spent. The rest waits under Details.
  const rows: DetailAsideRow[] = [
    ...(done ? [] : [...facts.cause, ...facts.ran]),
    ...row(
      tr(job.startedAt ? "jobs.field.started" : "jobs.field.queued"),
      <Tooltip>
        <TooltipTrigger
          render={
            <span data-testid="job-when" aria-label={times}>
              {time(job.startedAt ?? job.queuedAt)}
            </span>
          }
        />
        <TooltipContent>{times}</TooltipContent>
      </Tooltip>,
    ),
    // While it waits, the machines that could take it (#Q5275): the Machines
    // list seeded with the job's agent on the Agent hosts.
    ...row(
      tr("jobs.field.machines"),
      job.status === "queued" ? (
        <Link
          href={`/${props.projectSlug}/settings/machines?module=runners${
            job.input.agent ? `&agent=${job.input.agent}` : ""
          }`}
          className={textLinkUnderlineClassName}
          data-testid="job-machines"
        >
          {tr("jobs.machines.couldRun")}
        </Link>
      ) : undefined,
    ),
    // When its log last moved (#Q4718), while it runs: a job silent for
    // long is stuck, whatever its steps say.
    ...row(
      tr("jobs.field.lastOutput"),
      job.status === "running" ? time(job.lastEventAt) : undefined,
    ),
    ...(done ? [] : facts.code),
    // Its pull requests and where they stand (#Q4369).
    ...row(
      tr("jobs.field.pullRequest"),
      job.pullRequests?.length ? (
        <ProjectJobPullRequests
          job={job}
          projectSlug={props.projectSlug}
          {...(props.land ? { land: props.land } : {})}
        />
      ) : undefined,
    ),
    // A landing run's batch (#Q5103).
    ...row(
      tr("jobs.field.landingBatch"),
      job.landingBatch ? (
        <ProjectJobLandingBatch batch={job.landingBatch} />
      ) : undefined,
    ),
    // An exit code says something only when it is not 0.
    ...row(tr("jobs.field.exit"), failed ? String(job.exitCode) : undefined),
    ...(done ? [] : facts.usage),
  ];
  // Rarely read: kept, folded under Details at the foot of the aside.
  const details: DetailAsideRow[] = [
    ...row(tr("jobs.field.workspace"), job.input.workspace),
    ...row(tr("jobs.field.queued"), time(job.queuedAt)),
    ...row(tr("jobs.field.started"), time(job.startedAt)),
    ...row(tr("jobs.field.ended"), time(job.endedAt)),
    ...row(tr("jobs.field.lastOutput"), time(job.lastEventAt)),
    ...row(
      tr("jobs.field.exit"),
      job.exitCode === undefined || failed ? undefined : String(job.exitCode),
    ),
    { label: tr("jobs.field.id"), copy: job.id },
  ];

  return (
    <div className="flex flex-col gap-3">
      <DetailAside
        avatar={false}
        header={
          <div className="flex flex-col gap-2" data-testid="job-aside">
            <h1
              className="text-base leading-snug font-semibold"
              data-testid="job-title"
            >
              {title}{" "}
              {(job.args ?? []).map((arg) => {
                const text =
                  [arg.reference, arg.title].filter(Boolean).join(" ") ||
                  (arg.type === "member" ? "" : arg.value);
                if (!text) return null;
                const href = hrefOf(arg);
                return href ? (
                  <Link
                    key={arg.name}
                    href={href}
                    className={cn(textLinkUnderlineClassName, "font-normal")}
                  >
                    {text}
                  </Link>
                ) : (
                  <span key={arg.name} className="font-normal">
                    {text}
                  </span>
                );
              })}
            </h1>
            {!done && (
              <span className="flex items-center gap-2 text-sm">
                <JobStatusBadge status={job.status} />
                {seconds !== undefined && (
                  <span className="text-muted-foreground tabular-nums">
                    {durationText(seconds)}
                  </span>
                )}
              </span>
            )}
            {/* Its steps (#Q4434): quest k of N, live while it runs (the page
              reads the job every 3 s), its final count once it ended. */}
            {job.steps && (
              <AgentJobStepper
                steps={job.steps}
                {...(job.pace ? { pace: job.pace } : {})}
                {...(job.overrun ? { overrun: job.overrun } : {})}
                running={job.status === "running"}
                {...(job.startedAt ? { startedAt: job.startedAt } : {})}
                timeoutSeconds={job.input.timeoutSeconds}
                className="mt-1"
              />
            )}
            {/* A job with no steps, timed against its prompt's last runs
              (#Q4435): nothing under 5 of them. */}
            {!job.steps &&
              job.status === "running" &&
              job.usual &&
              job.startedAt && (
                <JobUsualBar usual={job.usual} startedAt={job.startedAt} />
              )}
            {job.prompt && (
              <span className="text-muted-foreground text-xs">
                {tr("jobs.runOf")}{" "}
                {props.promptTitle ? (
                  <Link
                    href={`${base}/settings/prompts`}
                    className={textLinkUnderlineClassName}
                    data-testid="job-run-prompt"
                  >
                    {props.promptTitle}
                  </Link>
                ) : (
                  <span data-testid="job-run-prompt">{job.prompt}</span>
                )}
              </span>
            )}
          </div>
        }
        rows={rows}
      />
      <Collapsible data-testid="job-details">
        <CollapsibleTrigger
          chevron
          className="text-muted-foreground hover:text-foreground"
          data-testid="job-details-toggle"
        >
          {tr("jobs.field.details")}
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="pt-2">
            <DetailAside avatar={false} rows={details} />
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
};

export default ProjectJobAside;
