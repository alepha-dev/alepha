import {
  Button,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";
import {
  AgentJobStepper,
  type JobLiveState,
  type LandingBranch,
  LandingBranchList,
} from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Bell, BellRing } from "lucide-react";

import { jobMachineOf } from "../host-jobs/jobLane.ts";
import { JOB_STATUS_ICON } from "../host-jobs/jobStatusIcon.ts";
import { JOB_HEADER_STATUS, jobArgsText, jobClock } from "./jobsHeaderText.ts";
import { useJobLastLine } from "./useJobLastLine.ts";

export interface PromptJobsRowProps {
  job: HostJobResource;
  /**
   * The prompt's title, its name when the list of prompts has not loaded.
   */
  title: string;
  /**
   * Now, in milliseconds, ticking while the list is open: the elapsed time
   * of a running job follows it.
   */
  now: number;
  /**
   * The list is open: a running job's last line is read only then.
   */
  open: boolean;
  /**
   * Whether this row should poll the job's log tail while open (#Q5626).
   * Defaults to true; `PromptJobsButton` caps this across many concurrent jobs.
   */
  tailPreview?: boolean;
  /**
   * The job's own page (`jobHref`): its Agents session, its CI run, or the
   * jobs page that redirects to one.
   */
  href: string;
  /**
   * The row was followed: the list closes.
   */
  onOpen: () => void;
  /**
   * The branches this job lands, when it is the project's `land` job
   * (#Q5846): listed under the row in place of its last line.
   */
  landing?: LandingBranch[];
  /**
   * Opens "Notify me when it's done" on the job (#Q5897): given for a job in
   * flight only, an ended one has nothing left to tell.
   */
  onNotify?: () => void;
  /**
   * What the job does now, while it says so or writes nothing (#Q6544).
   */
  live?: JobLiveState & { text: string };
  /**
   * The member asked already.
   */
  notified?: boolean;
}

/**
 * One job of the header's jobs list (#Q4514): its status glyph, the prompt
 * and its args, the host, and for a running job the elapsed time, its steps
 * as the compact bar when it has some (#Q4545), and the last line of its
 * transcript. Labels only, no sentence. The row is a link to the job's page
 * (#Q5814), so a middle or Ctrl/Cmd click opens it in a new tab.
 *
 * The `land` job lists the branches it lands instead of its last line
 * (#Q5846), each linked to its epic or quest: below the row's link, since a
 * link cannot hold links.
 *
 * A job in flight offers "Notify me when it's done" (#Q5897) on a right
 * click (a long press on touch) and by the bell at its end, a control of its
 * own beside the link, for a keyboard or a finger. The bell is lit once
 * asked.
 */
const PromptJobsRow = (props: PromptJobsRowProps) => {
  const { tr } = useI18n();
  const { job } = props;
  // Its machine has not picked it up (#Q6536): it waits, as a queued one.
  const awaits = Boolean(job.awaitsMachine);
  const status = JOB_STATUS_ICON[awaits ? "queued" : job.status];
  const Glyph = status.icon;
  const running = job.status === "running" && !awaits;
  const last = useJobLastLine(
    job.id,
    job.input.agent,
    props.open && running && !props.landing && (props.tailPreview ?? true),
  );
  const args = jobArgsText(job);
  const started = job.startedAt ?? job.queuedAt;
  // "Auto" while a job that named no machine waits for one (#Q6755).
  const machine = jobMachineOf(job, tr("jobs.machine.auto"));
  const detail =
    job.status === "queued" || running
      ? machine
      : awaits
        ? [machine, tr("jobs.status.awaitsMachine")].filter(Boolean).join(" · ")
        : [machine, tr(JOB_HEADER_STATUS[job.status])]
            .filter(Boolean)
            .join(" · ");

  const notifyLabel = props.notified
    ? tr("jobs.ping.on")
    : tr("jobs.ping.label");
  const NotifyIcon = props.notified ? BellRing : Bell;

  const row = (
    <div className="hover:bg-hover-weak flex w-full items-start">
      <Link
        href={props.href}
        className="flex min-w-0 flex-1 flex-col gap-1 px-3 py-2 text-left"
        data-testid="jobs-header-row"
        data-status={awaits ? "awaits-machine" : job.status}
        onClick={props.onOpen}
      >
        <span className="grid w-full grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-2">
          <Glyph className={cn("mt-0.5 size-4", status.className)} />
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium">
              {props.title}
              {args && (
                <span className="text-muted-foreground font-normal">
                  {" "}
                  {args}
                </span>
              )}
            </span>
            <span className="text-muted-foreground block truncate text-xs">
              {detail}
            </span>
          </span>
          <span
            className="text-muted-foreground font-mono text-xs tabular-nums"
            data-testid="jobs-header-elapsed"
          >
            {running ? jobClock((props.now - Date.parse(started)) / 1000) : ""}
          </span>
        </span>
        {running && job.steps && (
          <span className="block ps-6" data-testid="jobs-header-steps">
            <AgentJobStepper
              compact
              steps={job.steps}
              {...(job.pace ? { pace: job.pace } : {})}
              {...(job.overrun ? { overrun: job.overrun } : {})}
              running
              className="w-40"
            />
          </span>
        )}
        {running && props.live && (
          <span
            className="flex items-center gap-2 ps-6"
            data-testid="jobs-header-live-row"
          >
            {props.live.progress !== undefined && (
              <span className="bg-muted-foreground/15 h-1 w-40 overflow-hidden rounded-full">
                <span
                  className={cn(
                    "block h-full rounded-full",
                    props.live.tone === "bad" ? "bg-danger" : "bg-primary",
                  )}
                  style={{ width: `${props.live.progress}%` }}
                />
              </span>
            )}
            <span
              className={cn(
                "font-mono text-[11px] tabular-nums",
                props.live.tone === "warn"
                  ? "text-warning-text"
                  : props.live.tone === "bad"
                    ? "text-danger-text"
                    : "text-primary-text",
              )}
            >
              {props.live.text}
            </span>
          </span>
        )}
        {running && last && !props.landing && (
          <span
            className="text-muted-foreground block truncate ps-6 font-mono text-[11px]"
            data-testid="jobs-header-last-line"
          >
            {last}
          </span>
        )}
      </Link>
      {props.onNotify && (
        <Button
          type="button"
          size="icon-xs"
          variant="minimal"
          className="me-2 mt-1.5 shrink-0"
          aria-label={notifyLabel}
          aria-pressed={!!props.notified}
          title={notifyLabel}
          onClick={props.onNotify}
          data-testid="jobs-header-notify"
        >
          <NotifyIcon
            className={cn("size-3.5", props.notified && "text-primary")}
            aria-hidden
          />
        </Button>
      )}
    </div>
  );

  return (
    <li className="border-b last:border-b-0">
      {props.onNotify ? (
        <ContextMenu>
          <ContextMenuTrigger render={<div />}>{row}</ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              onClick={props.onNotify}
              data-testid="jobs-header-notify-item"
            >
              <NotifyIcon className="size-4" aria-hidden />
              {notifyLabel}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        row
      )}
      {props.landing && props.landing.length > 0 && (
        <div className="ps-9 pe-3 pb-1.5" data-testid="jobs-header-landing-job">
          <LandingBranchList
            branches={props.landing}
            onNavigate={props.onOpen}
            testIdPrefix="jobs-header-landing-"
            className="max-h-40"
          />
        </div>
      )}
    </li>
  );
};

export default PromptJobsRow;
