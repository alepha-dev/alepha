import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useEffect, useMemo, useRef } from "react";

import type { CiRunController } from "../../../../../../api/controllers/CiRunController.ts";
import JobChildCiCard from "./JobChildCiCard.tsx";
import {
  isCiRunToolStep,
  jobChildStepKey,
  matchChildCiRuns,
} from "./matchChildCiRuns.ts";

/**
 * `JobChildCardRegistry` hook contributed by `@lore/build` (#E236, #Q5599):
 * fetches child `kind: "ci"` runs spawned by the `Job` Agent Session's parent
 * host job(s) and renders expandable `JobChildCiCard` items anchored beneath
 * matching `ci_run` tool steps (with timestamp-ordered fallback).
 */
export const useJobChildCiCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const [project] = useStore(currentProjectAtom);
  const runApi = useClient<CiRunController>();
  const queryClient = useQueryClient();

  const canReadCi =
    Boolean(project) &&
    project!.id === context.projectId &&
    hasCapability(project!, "build") &&
    canInProject(project!, "code:read");

  const parentJobIdsParam = useMemo(() => {
    const unique = [...new Set(context.hostJobIds.filter(Boolean))];
    return unique.slice(0, 25).join(",");
  }, [context.hostJobIds]);

  const queryKey = ["job-child-ci-runs", context.projectId, parentJobIdsParam];

  const runsQuery = useQuery(
    {
      key: queryKey,
      enabled: canReadCi && parentJobIdsParam.length > 0,
      handler: () =>
        runApi.listChildCiRuns({
          params: { projectId: context.projectId },
          query: { parentJobIds: parentJobIdsParam },
        }),
    },
    [canReadCi, context.projectId, parentJobIdsParam],
  );

  const runs = runsQuery.data?.runs ?? [];
  const hasMovingRun = runs.some(
    (run) => run.status === "queued" || run.status === "running",
  );
  const hasCiStep = context.toolSteps.some((step) =>
    isCiRunToolStep(step.name),
  );
  const shouldPoll =
    canReadCi && (hasMovingRun || (context.running && hasCiStep));

  // Refresh reactively when new tool steps appear (e.g. CLI `lore ci run`
  // inside a shell step) without blind-polling idle sessions.
  const toolStepCount = context.toolSteps.length;
  const lastStepCountRef = useRef(toolStepCount);
  useEffect(() => {
    if (!canReadCi || !parentJobIdsParam || !context.running) {
      lastStepCountRef.current = toolStepCount;
      return;
    }
    if (toolStepCount !== lastStepCountRef.current) {
      lastStepCountRef.current = toolStepCount;
      queryClient.invalidate([
        "job-child-ci-runs",
        context.projectId,
        parentJobIdsParam,
      ]);
    }
  }, [
    canReadCi,
    context.projectId,
    context.running,
    parentJobIdsParam,
    queryClient,
    toolStepCount,
  ]);

  useAction(
    {
      runEvery: shouldPoll ? [2, "seconds"] : undefined,
      handler: async () => {
        if (!canReadCi || !parentJobIdsParam) return;
        queryClient.invalidate(queryKey);
      },
    },
    [shouldPoll, canReadCi, context.projectId, parentJobIdsParam],
  );

  const matched = useMemo(
    () => matchChildCiRuns(runs, context.toolSteps),
    [runs, context.toolSteps],
  );

  return {
    renderForStep: (step) => {
      const anchored = matched.byStepKey.get(jobChildStepKey(step));
      if (!anchored || anchored.length === 0) return null;
      return (
        <div className="flex flex-col gap-1.5">
          {anchored.map((run) => (
            <JobChildCiCard
              key={run.id}
              projectId={context.projectId}
              projectSlug={context.projectSlug}
              run={run}
            />
          ))}
        </div>
      );
    },
    renderFallback: () => {
      if (matched.fallback.length === 0) return null;
      return (
        <div
          data-testid="job-child-ci-fallback"
          className="flex flex-col gap-1.5"
        >
          {matched.fallback.map((run) => (
            <JobChildCiCard
              key={run.id}
              projectId={context.projectId}
              projectSlug={context.projectSlug}
              run={run}
            />
          ))}
        </div>
      );
    },
  };
};
