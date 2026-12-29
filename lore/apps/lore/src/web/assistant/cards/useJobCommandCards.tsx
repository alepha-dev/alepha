import type { TraceStepCard } from "@lore/core/schemas";
import {
  canInProject,
  currentProjectAtom,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import { useStore } from "alepha/react";

import JobCommandCard from "./JobCommandCard.tsx";
import { JobRunView } from "./JobRunView.ts";

/**
 * `JobChildCardRegistry` entry of the Command card (#E245, #Q5767): a Bash
 * step's `shell` card, and a `git` one that failed (one that pushed is the
 * Commit card's, #Q5770). `BashOutput` / `KillShell` carry no card and keep
 * their trace line.
 *
 * Only a command that failed is a card, in its place in the session: a run
 * of thirty `grep`s that succeeded is one folded line, "Ran 30 commands",
 * whose open list is plain lines (#Q5800). A command still running is a
 * line of its run too, so it never jumps out of a card into a run once it
 * ends.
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
      if (JobRunView.replaces(card, step.state)) return null;
      const failed =
        step.state === "failed" ||
        (card.exitCode !== undefined && card.exitCode !== 0);
      if (card.type === "git" && !failed) return null;
      // One that ended well, or still runs, is a line of its run.
      if (folded && !failed) return null;
      const jobId = step.jobId ?? context.hostJobId;
      return (
        <JobCommandCard
          step={step}
          card={card}
          {...(canReadJobs && jobId && step.id && step.state !== "running"
            ? { full: { jobId, stepIds: [step.id] } }
            : {})}
        />
      );
    },
    renderFallback: () => null,
  };
};
