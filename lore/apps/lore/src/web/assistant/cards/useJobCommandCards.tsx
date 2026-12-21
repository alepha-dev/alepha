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
 *
 * Under a folded trace only a command that failed, or one still running,
 * keeps its card: a run of
 * thirty `grep`s that succeeded is the trace's one line, "Ran 30 commands",
 * and each card shows beside its step once the trace is opened (#Q5800).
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
    renderForStep: (step, { folded }) => {
      const card = step.card as TraceStepCard | undefined;
      if (!card) return null;
      if (card.type !== "shell" && card.type !== "git") return null;
      const failed =
        step.state === "failed" ||
        (card.exitCode !== undefined && card.exitCode !== 0);
      if (card.type === "git" && !failed) return null;
      // A command still running keeps its live card; one that ended well
      // is the folded line's count.
      if (folded && !failed && step.state !== "running") return null;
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
