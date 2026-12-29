import type { TraceStepCard } from "@lore/core/schemas";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import { useStore } from "alepha/react";

import { JobCardFormat } from "./JobCardFormat.ts";
import { JobRunView } from "./JobRunView.ts";
import JobTestsCard from "./JobTestsCard.tsx";

/**
 * `JobChildCardRegistry` entry of the Test result card (#E245, #Q5768): a
 * Bash step whose `tests` card the server parsed. A test command whose
 * output did not parse kept a `shell` card, the Command card's.
 */
export const useJobTestsCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const [project] = useStore(currentProjectAtom);
  const sameProject = Boolean(project) && project!.id === context.projectId;
  const canReadJobs = sameProject && canInProject(project!, "machine:read");
  const canReadCode =
    sameProject &&
    hasCapability(project!, "build") &&
    canInProject(project!, "code:read");
  const branch = context.branch;

  return {
    renderForStep: (step) => {
      const card = step.card as TraceStepCard | undefined;
      if (card?.type !== "tests") return null;
      if (JobRunView.replaces(card, step.state)) return null;
      const jobId = step.jobId ?? context.hostJobId;
      return (
        <JobTestsCard
          step={step}
          card={card}
          {...(canReadJobs && jobId && step.id && step.state !== "running"
            ? { full: { jobId, stepIds: [step.id] } }
            : {})}
          {...(canReadCode && branch
            ? {
                fileHref: (failure) =>
                  failure.file && !failure.project
                    ? JobCardFormat.codeHref(
                        context.projectSlug,
                        branch,
                        failure.file,
                        failure.line,
                      )
                    : undefined,
              }
            : {})}
        />
      );
    },
    renderFallback: () => null,
  };
};
