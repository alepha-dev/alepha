import type { TraceRunFailure, TraceStepCard } from "@lore/core/schemas";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import { useStore } from "alepha/react";

import { SessionLive } from "../live/SessionLive.ts";
import { JobCardFormat } from "./JobCardFormat.ts";
import JobCheckCard from "./JobCheckCard.tsx";
import JobRunTestsCard from "./JobRunTestsCard.tsx";
import { JobRunView } from "./JobRunView.ts";

/**
 * `JobChildCardRegistry` entry of a command that says how far it is (#E265,
 * #Q6543): its checks step by step, and the tests it runs outside them. It
 * stays once the command ended, in place of the cards read from its output.
 */
export const useJobRunCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const [project] = useStore(currentProjectAtom);
  const canReadCode =
    Boolean(project) &&
    project!.id === context.projectId &&
    hasCapability(project!, "build") &&
    canInProject(project!, "code:read");
  const branch = context.branch;
  const fileHref =
    canReadCode && branch
      ? (failure: TraceRunFailure) =>
          JobCardFormat.codeHref(
            context.projectSlug,
            branch,
            failure.file,
            failure.line,
          )
      : undefined;

  return {
    renderForStep: (step) => {
      const card = step.card as TraceStepCard | undefined;
      const run = JobRunView.runOf(card);
      if (!card || !("command" in card) || !run) return null;
      const label = SessionLive.commandLabel(card.command);
      const checks = run.checks ?? [];
      return (
        <>
          {checks.map((check) => (
            <JobCheckCard
              key={check.run}
              check={check}
              label={
                checks.length > 1 ? (check.folder ?? check.command) : label
              }
              fileHref={fileHref}
            />
          ))}
          {run.tests && run.tests.shards.length > 0 && (
            <JobRunTestsCard
              tests={run.tests}
              label={label}
              fileHref={fileHref}
            />
          )}
        </>
      );
    },
    renderFallback: () => null,
  };
};
