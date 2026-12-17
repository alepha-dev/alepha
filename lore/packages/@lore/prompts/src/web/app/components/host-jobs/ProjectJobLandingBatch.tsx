import { Badge, textLinkClassName } from "@alepha/ui";
import type { LandingBatchView } from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ExternalLink } from "lucide-react";

export interface ProjectJobLandingBatchProps {
  batch: LandingBatchView;
}

/**
 * The batch a landing run stacks, on its job page (#Q5103): its status and
 * runs, its landing pull request, and each pull request it took with what
 * came of it, a skip with the landing job's reason and a member's note.
 */
const ProjectJobLandingBatch = (props: ProjectJobLandingBatchProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { batch } = props;
  return (
    <span
      className="flex min-w-0 flex-col gap-2"
      data-testid="job-landing-batch"
    >
      <span className="flex flex-wrap items-center gap-1">
        <Badge
          variant="tint"
          tone={
            batch.status === "merged"
              ? "success"
              : batch.status === "open"
                ? "cyan"
                : "danger"
          }
        >
          {tr(`jobs.landingBatch.status.${batch.status}`)}
        </Badge>
        <span className="text-muted-foreground text-xs">
          {tr("jobs.landingBatch.runs", { args: [String(batch.runs)] })}
        </span>
      </span>
      {batch.landingPullRequest && (
        <a
          href={batch.landingPullRequest.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`${textLinkClassName} flex min-w-0 items-center gap-1 text-sm`}
          data-testid="job-landing-batch-pr"
        >
          <span className="shrink-0">#{batch.landingPullRequest.number}</span>
          <span className="min-w-0 truncate">
            {batch.landingPullRequest.title}
          </span>
          <ExternalLink className="size-3 shrink-0" />
        </a>
      )}
      {batch.reason && (
        <span className="text-muted-foreground text-xs">{batch.reason}</span>
      )}
      <ul className="flex min-w-0 flex-col gap-1.5">
        {batch.sources.map((source) => (
          <li
            key={source.number}
            className="flex min-w-0 flex-col gap-0.5"
            data-testid="job-landing-batch-source"
          >
            <span className="flex min-w-0 items-center gap-1.5 text-sm">
              <Badge
                variant="tint"
                tone={
                  source.outcome === "landed"
                    ? "success"
                    : source.outcome === "skipped"
                      ? "warning"
                      : "neutral"
                }
              >
                {tr(`jobs.landingBatch.outcome.${source.outcome}`)}
              </Badge>
              <a
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
                title={`#${source.number} ${source.title}`}
                className={`${textLinkClassName} min-w-0 truncate`}
              >
                #{source.number} {source.title}
              </a>
            </span>
            {source.reason && (
              <span className="text-muted-foreground text-xs">
                {source.reason}
              </span>
            )}
            {source.note && (
              <span className="text-muted-foreground text-xs italic">
                {source.note}
              </span>
            )}
          </li>
        ))}
      </ul>
    </span>
  );
};

export default ProjectJobLandingBatch;
