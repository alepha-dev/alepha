import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import { Check, GitBranch, GitCommitHorizontal, X } from "lucide-react";
import { Fragment } from "react";

import type { JobCommitBranch } from "./JobCommitBranches.ts";
import type { JobCommitTrack } from "./JobCommitTracker.ts";

export interface JobCommitCardProps {
  projectSlug: string;
  branch: JobCommitBranch;
  track: JobCommitTrack;
  /**
   * Files and lines the pushed commits changed, when the repository answers.
   */
  stats?: { files: number; additions: number; deletions: number };
  /**
   * The diff: the commit in Lore Git's code view, or the pull request on a
   * GitHub repository.
   */
  diff?: { href: string; label: "lore" | "pr"; number?: number };
}

/**
 * The end of a write job (#E245, #Q5770): its commits on their branch, and
 * a Pushed → Verify → Landed tracker that keeps moving after the job ended.
 */
const JobCommitCard = (props: JobCommitCardProps) => {
  const { tr } = useI18n();
  const commits = props.branch.commits;
  const last = commits[commits.length - 1];
  const short = (sha: string | undefined) => sha?.slice(0, 7);
  const track = props.track;
  const steps: Array<{
    key: string;
    label: string;
    state: "done" | "active" | "waiting" | "failed";
    detail?: string;
    href?: string;
  }> = [
    { key: "pushed", label: tr("code.job.commit.pushed"), state: "done" },
    {
      key: "verify",
      label: tr("code.job.commit.verify"),
      state:
        track.verify === "passed"
          ? "done"
          : track.verify === "failed"
            ? "failed"
            : track.verify === "running"
              ? "active"
              : "waiting",
      ...(track.verify === "running"
        ? { detail: tr("code.job.commit.running") }
        : {}),
      ...(track.verify === "failed"
        ? { detail: tr("code.job.commit.failed"), href: track.failedUrl }
        : {}),
    },
    {
      key: "landed",
      label: tr("code.job.commit.landed"),
      state: track.landed
        ? "done"
        : track.verify === "passed"
          ? "active"
          : "waiting",
    },
  ];

  return (
    <div
      data-testid="job-commit-card"
      data-branch={props.branch.branch}
      className="bg-card border-border overflow-hidden rounded-lg border text-xs"
    >
      <div className="flex items-center gap-2 px-2.5 pt-2">
        <GitCommitHorizontal
          aria-hidden="true"
          className="text-muted-foreground size-4 shrink-0"
        />
        {last?.sha &&
          (props.diff?.label === "lore" ? (
            <Link
              href={`/${props.projectSlug}/code/commit/${last.sha}`}
              data-testid="job-commit-sha"
              className="text-primary shrink-0 font-mono hover:underline"
            >
              {short(last.sha)}
            </Link>
          ) : (
            <span
              data-testid="job-commit-sha"
              className="text-muted-foreground shrink-0 font-mono"
            >
              {short(last.sha)}
            </span>
          ))}
        <span
          data-testid="job-commit-message"
          className="text-foreground min-w-0 truncate font-medium"
        >
          {last?.message ?? tr("code.job.commit.noMessage")}
        </span>
      </div>
      {commits.length > 1 && (
        <ul data-testid="job-commit-list" className="mt-1 px-2.5">
          {commits.slice(0, -1).map((commit, index) => (
            <li
              // Commits without a sha (a quiet commit) have only their place.
              key={commit.sha ?? index}
              className="text-muted-foreground flex items-center gap-2 py-0.5 ps-6"
            >
              {commit.sha && (
                <span className="font-mono">{short(commit.sha)}</span>
              )}
              <span className="min-w-0 truncate">{commit.message}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5 ps-8 text-[11px]">
        <span className="inline-flex items-center gap-1">
          <GitBranch aria-hidden="true" className="size-3" />
          <span className="text-foreground font-mono">
            {props.branch.branch}
          </span>
          {tr("code.job.commit.pushedLower")}
        </span>
        {props.stats && (
          <>
            <span data-testid="job-commit-files">
              {tr("code.job.commit.files", {
                args: [String(props.stats.files)],
              })}
            </span>
            <span data-testid="job-commit-lines" className="font-mono">
              <span className="text-success-text">
                +{props.stats.additions}
              </span>{" "}
              <span className="text-danger-text">-{props.stats.deletions}</span>
            </span>
          </>
        )}
        {props.diff?.label === "pr" && (
          <a
            href={props.diff.href}
            target="_blank"
            rel="noreferrer"
            data-testid="job-commit-diff"
            className="hover:text-foreground ms-auto hover:underline"
          >
            {tr("code.job.commit.pullRequest", {
              args: [String(props.diff.number ?? "")],
            })}
          </a>
        )}
        {props.diff?.label === "lore" && (
          <Link
            href={props.diff.href}
            data-testid="job-commit-diff"
            className="hover:text-foreground ms-auto hover:underline"
          >
            {tr("code.job.commit.diff")}
          </Link>
        )}
      </div>
      <div
        data-testid="job-commit-tracker"
        className="border-border chrome flex items-center gap-2 border-t px-3 py-2"
      >
        {steps.map((step, index) => (
          <Fragment key={step.key}>
            {index > 0 && (
              <span
                aria-hidden="true"
                className={cn(
                  "h-px min-w-4 flex-1",
                  steps[index - 1]!.state === "done"
                    ? "bg-success"
                    : "bg-border",
                )}
              />
            )}
            <span
              data-testid="job-commit-step"
              data-step={step.key}
              data-state={step.state}
              className="inline-flex shrink-0 items-center gap-1.5"
            >
              {step.state === "done" ? (
                <span className="bg-success text-card flex size-4 items-center justify-center rounded-full">
                  <Check className="size-3" strokeWidth={3} />
                </span>
              ) : step.state === "failed" ? (
                <span className="bg-danger text-card flex size-4 items-center justify-center rounded-full">
                  <X className="size-3" strokeWidth={3} />
                </span>
              ) : (
                <span
                  className={cn(
                    "size-4 rounded-full border-2",
                    step.state === "active"
                      ? "border-primary animate-pulse"
                      : "border-border",
                  )}
                />
              )}
              <span
                className={cn(
                  "font-medium",
                  step.state === "waiting"
                    ? "text-muted-foreground"
                    : step.state === "failed"
                      ? "text-danger-text"
                      : "text-foreground",
                )}
              >
                {step.label}
              </span>
              {step.detail &&
                (step.href ? (
                  <a
                    href={step.href}
                    target="_blank"
                    rel="noreferrer"
                    data-testid="job-commit-failed-run"
                    className="text-danger-text hover:underline"
                  >
                    {step.detail}
                  </a>
                ) : (
                  <span className="text-muted-foreground">{step.detail}</span>
                ))}
            </span>
          </Fragment>
        ))}
      </div>
    </div>
  );
};

export default JobCommitCard;
