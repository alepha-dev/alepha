import { useI18n } from "alepha/react/i18n";

import type { HostJobResource } from "../../../../api/schemas/hostJobResourceSchema.ts";
import type { ProjectOverviewResource } from "../../../../api/schemas/projectResourceSchema.ts";
import { HomeJobRow } from "./HomeJobRow.tsx";
import { useHomeJobs } from "./useHomeJobs.ts";

export interface HomeJobsProps {
  projects: ProjectOverviewResource[];
  /**
   * What the server render read, shown until the first read here.
   */
  initial?: HostJobResource[];
}

/**
 * The jobs running now, whatever their project, above the projects. Nothing
 * at all when none runs.
 */
export const HomeJobs = (props: HomeJobsProps) => {
  const { tr } = useI18n();
  const jobs = useHomeJobs(props.initial);
  const projects = new Map(props.projects.map((it) => [it.id, it]));
  const shown = jobs.flatMap((job) => {
    const project = projects.get(job.projectId);
    return project ? [{ job, project }] : [];
  });
  if (shown.length === 0) return null;

  return (
    <section className="mb-5 flex flex-col gap-1" data-testid="home-jobs">
      <h2 className="text-muted-foreground px-3 text-sm">
        {tr("home.jobs.title")}
      </h2>
      <ul>
        {shown.map(({ job, project }) => (
          <HomeJobRow key={job.id} job={job} project={project} />
        ))}
      </ul>
    </section>
  );
};
