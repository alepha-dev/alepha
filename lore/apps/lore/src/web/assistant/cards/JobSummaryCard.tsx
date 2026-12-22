import { cn } from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";
import { useI18n } from "alepha/react/i18n";
import {
  Ban,
  CircleCheck,
  CircleHelp,
  CircleX,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { JobCardFormat } from "./JobCardFormat.ts";
import type { JobSummaryProduced } from "./JobSummary.ts";

export interface JobSummaryCardProps {
  /**
   * The session's host job, ended.
   */
  job: HostJobResource;
  produced: JobSummaryProduced;
  /**
   * Brings a counted step's card into view.
   */
  onFocus?: (stepId: string) => void;
}

/**
 * The card that ends a finished job's transcript (#Q5809): how it ended and
 * when, why it failed in plain words above the raw reason (#Q6031), the
 * worktree its host kept however it ended (#Q6058), what the run took (time,
 * turns, tokens, cost, as the inspector reads them from the host job), and what
 * it produced, as counts that bring the matching card into view rather than
 * repeating it.
 */
const JobSummaryCard = (props: JobSummaryCardProps) => {
  const { tr, l } = useI18n();
  const { job, produced } = props;

  const outcome: {
    key: string;
    label: string;
    Icon: LucideIcon;
    tone: string;
  } = job.waiting
    ? {
        key: "waiting",
        label: tr("assistant.card.summary.waiting"),
        Icon: CircleHelp,
        tone: "text-warning-text",
      }
    : job.status === "succeeded"
      ? {
          key: "done",
          label: tr("assistant.card.summary.done"),
          Icon: CircleCheck,
          tone: "text-success-text",
        }
      : job.status === "cancelled"
        ? {
            key: "cancelled",
            label: tr("assistant.card.summary.cancelled"),
            Icon: Ban,
            tone: "text-muted-foreground",
          }
        : {
            key: "failed",
            label:
              job.status === "timed_out"
                ? tr("assistant.card.summary.timedOut")
                : tr("assistant.card.summary.failed"),
            Icon: CircleX,
            tone: "text-danger-text",
          };

  // Why it failed, in plain words (#Q6031): the known causes only, the raw
  // reason below says the rest. A job stopped for its silence also reads
  // `timed_out`, but it never ran past its timeout.
  const reason = job.reason ?? "";
  const why =
    outcome.key !== "failed"
      ? undefined
      : job.status === "timed_out"
        ? reason.startsWith("no output for")
          ? undefined
          : tr("assistant.card.summary.why.timedOut")
        : reason.startsWith("out_of_credit:")
          ? tr("assistant.card.summary.why.outOfCredit")
          : reason.startsWith("lost:")
            ? tr("assistant.card.summary.why.lost")
            : reason.includes("quota_exceeded:")
              ? tr("assistant.card.summary.why.quotaExceeded")
              : reason.includes("context_limit:")
                ? tr("assistant.card.summary.why.contextLimit")
                : undefined;

  // A job cancelled while queued never ran: its wait is no run time.
  const started = job.startedAt;
  const durationMs =
    job.endedAt && started
      ? Math.max(0, Date.parse(job.endedAt) - Date.parse(started))
      : undefined;
  const stats: string[] = [];
  const duration = JobCardFormat.duration(durationMs);
  if (duration) stats.push(duration);
  if (job.turns !== undefined) {
    stats.push(
      tr("assistant.card.summary.turns", { args: [String(job.turns)] }),
    );
  }
  if (job.inputTokens !== undefined || job.outputTokens !== undefined) {
    stats.push(
      tr("assistant.card.summary.tokens", {
        args: [
          (job.inputTokens ?? 0).toLocaleString(),
          (job.outputTokens ?? 0).toLocaleString(),
        ],
      }),
    );
  }
  if (job.costUsd !== undefined) stats.push(`$${job.costUsd.toFixed(2)}`);

  const counts: { key: string; label: string; stepId?: string }[] = [];
  if (produced.files.count > 0) {
    counts.push({
      key: "files",
      label:
        produced.files.count === 1
          ? tr("assistant.card.summary.fileOne")
          : tr("assistant.card.summary.files", {
              args: [String(produced.files.count)],
            }),
      stepId: produced.files.stepId,
    });
  }
  if (produced.commits.count > 0 || produced.commits.branches.length > 0) {
    const commits =
      produced.commits.count === 1
        ? tr("assistant.card.summary.commitOne")
        : tr("assistant.card.summary.commits", {
            args: [String(produced.commits.count)],
          });
    counts.push({
      key: "commits",
      label: produced.commits.branches.length
        ? tr("assistant.card.summary.pushed", {
            args: [commits, produced.commits.branches.join(", ")],
          })
        : commits,
      stepId: produced.commits.stepId,
    });
  }
  if (produced.lore.count > 0) {
    counts.push({
      key: "lore",
      label:
        produced.lore.count === 1
          ? tr("assistant.card.summary.loreOne")
          : tr("assistant.card.summary.lore", {
              args: [String(produced.lore.count)],
            }),
      stepId: produced.lore.stepId,
    });
  }
  if (produced.tests) {
    counts.push({
      key: "tests",
      label:
        produced.tests.failed > 0
          ? tr("assistant.card.summary.testsFailed", {
              args: [String(produced.tests.failed)],
            })
          : tr("assistant.card.summary.testsPassed", {
              args: [String(produced.tests.passed)],
            }),
      stepId: produced.tests.stepId,
    });
  }

  const countNode = (count: (typeof counts)[number]): ReactNode =>
    count.stepId && props.onFocus ? (
      <button
        key={count.key}
        type="button"
        data-testid={`job-summary-${count.key}`}
        onClick={() => props.onFocus!(count.stepId!)}
        className="hover:text-foreground underline decoration-dotted underline-offset-2"
      >
        {count.label}
      </button>
    ) : (
      <span key={count.key} data-testid={`job-summary-${count.key}`}>
        {count.label}
      </span>
    );

  return (
    <div
      data-testid="job-summary-card"
      data-outcome={outcome.key}
      className={cn(
        "bg-card border-border overflow-hidden rounded-lg border text-xs",
      )}
    >
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <outcome.Icon
          aria-hidden="true"
          className={cn("size-3.5 shrink-0", outcome.tone)}
        />
        <span className="font-medium" data-testid="job-summary-outcome">
          {outcome.label}
        </span>
        {job.endedAt && (
          <span className="text-muted-foreground ms-auto shrink-0">
            {l(job.endedAt, { date: "lll" })}
          </span>
        )}
      </div>
      {why && (
        <p className="px-2.5 pt-1 break-words" data-testid="job-summary-why">
          {why}
        </p>
      )}
      {outcome.key === "failed" && job.reason && (
        <p
          className="text-muted-foreground px-2.5 pt-1 break-words"
          data-testid="job-summary-reason"
        >
          {job.reason}
        </p>
      )}
      {job.warning && (
        <p
          className={cn(
            "px-2.5 pt-1 break-words",
            outcome.key === "failed"
              ? "text-muted-foreground"
              : "text-warning-text",
          )}
          data-testid="job-summary-warning"
        >
          {job.warning}
        </p>
      )}
      {stats.length > 0 && (
        <p
          className="text-muted-foreground px-2.5 pt-1 font-mono tabular-nums"
          data-testid="job-summary-stats"
        >
          {stats.join(" · ")}
        </p>
      )}
      <div
        className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5 px-2.5 pt-1 pb-2"
        data-testid="job-summary-produced"
      >
        {counts.length > 0
          ? counts.map(countNode)
          : tr("assistant.card.summary.nothing")}
      </div>
    </div>
  );
};

export default JobSummaryCard;
