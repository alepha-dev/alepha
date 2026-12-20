import type { TraceStepCard } from "@lore/core/schemas";
import {
  canInProject,
  currentProjectAtom,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import { useStore } from "alepha/react";

import { JobCardFormat } from "./JobCardFormat.ts";
import JobCommandCard from "./JobCommandCard.tsx";

/**
 * `JobChildCardRegistry` entry of the Command card (#E245, #Q5767): a Bash
 * step's `shell` card, and a `git` one that failed (one that pushed is the
 * Commit card's, #Q5770). `BashOutput` / `KillShell` carry no card and keep
 * their trace line.
 */
export const useJobCommandCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const [project] = useStore(currentProjectAtom);
  const canReadJobs =
    Boolean(project) &&
    project!.id === context.projectId &&
    canInProject(project!, "machine:read");

  return {
    renderForStep: (step) => {
      const card = step.card as TraceStepCard | undefined;
      if (!card) return null;
      const failedGit =
        card.type === "git" &&
        (step.state === "failed" ||
          (card.exitCode !== undefined && card.exitCode !== 0));
      if (card.type !== "shell" && !failedGit) return null;
      const jobId = step.jobId ?? context.hostJobId;
      return (
        <JobCommandCard
          step={step}
          card={card}
          {...(canReadJobs && jobId
            ? { jobHref: JobCardFormat.jobHref(context.projectSlug, jobId) }
            : {})}
        />
      );
    },
    renderFallback: () => null,
  };
};
