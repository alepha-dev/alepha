import type { JobChildCardContext, JobChildCardRenderer } from "@lore/core/web";

import JobAskCard from "./JobAskCard.tsx";

/**
 * `JobChildCardRegistry` entry of the Ask card (#E245, #Q5764): the
 * question a job's answer waits on, at the `ask` step that asked it.
 */
export const useJobAskCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => ({
  renderForStep: (step) =>
    step.pending?.kind === "ask" && context.roomId ? (
      <JobAskCard
        key={step.pending.id}
        projectId={context.projectId}
        roomId={context.roomId}
        pending={step.pending}
        canAnswer={Boolean(context.canSteer)}
      />
    ) : null,
  renderFallback: () => null,
});
