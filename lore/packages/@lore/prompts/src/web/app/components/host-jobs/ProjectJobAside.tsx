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
import JobUsualBar from "./JobUsualBar.tsx";
import ProjectJobPullRequests from "./ProjectJobPullRequests.tsx";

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
   * The pull request whose Land the PR dialog opens with the page (#Q4696).
   */
  land?: number;
}

/**
 * The job's identity (#Q4286): titled by its prompt and args as a person
 * says them, its status and duration, the prompt it ran, and its facts as
 * rows. Hidden below `md`, as on every detail page: the Transcript tab
 * carries the status, the failure and the reply on its own.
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
  const cause =
    job.cause?.kind === "event"
      ? tr("jobs.cause.event", { args: [job.cause.event ?? ""] })
      : job.cause?.kind === "schedule"
        ? tr("jobs.cause.schedule")
        : job.startedByName
          ? tr("jobs.cause.handBy", { args: [job.startedByName] })
          : tr("jobs.cause.hand");
  const seconds =
    job.startedAt && job.endedAt
      ? (Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 1000
      : undefined;
  const row = (
    label: string,
    value: React.ReactNode | undefined,
  ): DetailAsideRow[] =>
    value === undefined || value === "" ? [] : [{ label, value }];
  const totals = props.totals;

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
    ...row(tr("jobs.col.cause"), cause),
    ...row(tr("jobs.field.host"), job.hostSlug),
    // The agent and the model that ran (#Q4304): the one the run named,
    // else the one the agent CLI reported, as the server reads it once the
    // job ended or the page reads it from the transcript meanwhile.
    ...row(
      tr("jobs.field.agent"),
      joined(
        job.input.agent,
        job.input.model ?? job.model ?? props.sessionModel,
      ),
    ),
    // The agent account it signed in with (#Q4636).
    ...row(tr("jobs.field.agentAccount"), job.input.agentAccount?.name),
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
    // When its log last moved (#Q4718), while it runs: a job silent for
    // long is stuck, whatever its steps say.
    ...row(
      tr("jobs.field.lastOutput"),
      job.status === "running" ? time(job.lastEventAt) : undefined,
    ),
    // What it read, and with which GitHub credential (#Q4365).
    ...row(
      tr("jobs.field.source"),
      joined(
        job.input.source
          ? {
              none: tr("jobs.source.none"),
              read: tr("jobs.source.read"),
              write: tr("jobs.source.write"),
            }[job.input.source.mode]
          : undefined,
        job.input.credential === "app"
          ? tr("jobs.github.app")
          : job.input.credential === "host"
            ? tr("jobs.github.host")
            : undefined,
      ),
    ),
    ...row(
      tr("jobs.field.code"),
      joined(
        job.input.source?.ref,
        job.input.source?.branch,
        job.commit?.slice(0, 12),
      ),
    ),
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
    // An exit code says something only when it is not 0.
    ...row(tr("jobs.field.exit"), failed ? String(job.exitCode) : undefined),
    // Tokens first (#Q4502): what a run spent, whatever the host pays.
    ...row(
      tr("jobs.field.usage"),
      joined(
        totals?.inputTokens === undefined && totals?.outputTokens === undefined
          ? undefined
          : tr("jobs.usage.tokens", {
              args: [
                (totals?.inputTokens ?? 0).toLocaleString(),
                (totals?.outputTokens ?? 0).toLocaleString(),
              ],
            }),
        totals?.turns === undefined
          ? undefined
          : tr("jobs.usage.turns", { args: [String(totals.turns)] }),
        totals?.costUsd === undefined
          ? undefined
          : tr("jobs.usage.cost", {
              args: ["$" + totals.costUsd.toFixed(2)],
            }),
      ),
    ),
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
            <span className="flex items-center gap-2 text-sm">
              <JobStatusBadge status={job.status} />
              {seconds !== undefined && (
                <span className="text-muted-foreground tabular-nums">
                  {durationText(seconds)}
                </span>
              )}
            </span>
            {/* Its steps (#Q4434): quest k of N, live while it runs (the page
              reads the job every 3 s), its final count once it ended. */}
            {job.steps && (
              <AgentJobStepper
                steps={job.steps}
                {...(job.pace ? { pace: job.pace } : {})}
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

/**
 * `1 min 12 s`, `45 s`, `2 h 3 min`.
 */
const durationText = (seconds: number): string => {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes} min ${s % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

export default ProjectJobAside;
