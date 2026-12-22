import { cn, TimeAgo } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";

import type { HostJobResource } from "../../../../api/schemas/hostJobResourceSchema.ts";
import { jobHref } from "../../../../api/schemas/jobHref.ts";
import type { ProjectOverviewResource } from "../../../../api/schemas/projectResourceSchema.ts";
import AgentJobStepper from "../shared/AgentJobStepper.tsx";
import JobReferenceRow from "../shared/element/JobReferenceRow.tsx";
import { ProjectIcon } from "../shared/ProjectIcon.tsx";
import { HOME_ROW_CLASS } from "./homeRowClass.ts";

export interface HomeJobRowProps {
  job: HostJobResource;
  project: ProjectOverviewResource;
}

/**
 * One running job: what it works on, in which project, since when and how
 * far. The quest in hand names it once there is one, else its prompt.
 */
export const HomeJobRow = (props: HomeJobRowProps) => {
  const { tr } = useI18n();
  const { job, project } = props;
  const quest = job.steps?.quests.find(
    (it) => it.shortId === job.steps?.current,
  );
  const title = quest
    ? `#${quest.shortId} ${quest.title}`
    : (job.input.about?.title ?? JobReferenceRow.titleOf(job));

  return (
    <li
      data-testid="home-job-row"
      className={cn(
        HOME_ROW_CLASS,
        "flex min-h-14 items-center gap-3 px-3 py-2",
      )}
    >
      <span className="relative shrink-0">
        <ProjectIcon
          fileId={project.icon}
          title={project.title}
          seed={project.slug}
          className="size-8 rounded-md"
          alt={project.title}
        />
        <span
          aria-hidden
          className={cn(
            "ring-background absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2",
            job.waiting
              ? "bg-warning"
              : "bg-success animate-pulse motion-reduce:animate-none",
          )}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <Link
          href={jobHref(project.slug, job)}
          className="truncate font-medium after:absolute after:inset-0"
        >
          {title}
        </Link>
        <span className="text-muted-foreground flex min-w-0 gap-2 text-xs">
          <span className="truncate">{project.title}</span>
          {job.waiting ? (
            <span className="text-warning-text shrink-0">
              {tr("home.jobs.waiting")}
            </span>
          ) : (
            <TimeAgo
              className="shrink-0"
              value={job.startedAt ?? job.queuedAt}
              compact
              live
            />
          )}
        </span>
      </span>
      {job.steps && (
        <AgentJobStepper
          compact
          running
          steps={job.steps}
          pace={job.pace}
          overrun={job.overrun}
          className="w-20 shrink-0 sm:w-28"
        />
      )}
    </li>
  );
};
