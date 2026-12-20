import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import type { QuestController } from "@lore/plan/api";
import { useClient, useQuery, useQueryClient, useStore } from "alepha/react";
import { useEffect, useMemo, useRef } from "react";

import { JobPlan } from "./JobPlan.ts";
import JobPlanCard from "./JobPlanCard.tsx";

/**
 * `JobChildCardRegistry` entry of the Plan card (#E245, #Q5765): one card
 * per job session, under its latest message (`renderAfterItems`), showing
 * the task list as the latest TodoWrite (or the folded Task* calls) left
 * it, updated in place by each rewrite. Earlier rewrites keep only their
 * trace line. When the job works a quest, its objectives' count is read
 * once, and again when an objective tool call lands.
 */
export const useJobPlanCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const [project] = useStore(currentProjectAtom);
  const questApi = useClient<QuestController>();
  const queryClient = useQueryClient();
  const items = useMemo(
    () => JobPlan.latest(context.toolSteps),
    [context.toolSteps],
  );
  const canReadQuests =
    Boolean(project) &&
    project!.id === context.projectId &&
    hasCapability(project!, "plan") &&
    canInProject(project!, "quest:read");
  const questNumber = context.questNumber;
  const enabled = Boolean(items?.length && questNumber && canReadQuests);
  const key = ["job-plan-quest", context.projectId, questNumber];
  const quest = useQuery(
    {
      key,
      enabled,
      handler: () =>
        questApi.getQuestByShortId({
          params: { projectId: context.projectId, shortId: questNumber! },
        }),
      onError: () => {
        // A quest the viewer cannot read leaves the count out.
      },
    },
    [enabled, context.projectId, questNumber],
  );

  // An objective ticked by the job refreshes the count, nothing else does.
  const objectiveCalls = context.toolSteps.filter(
    (step) =>
      step.state === "done" && step.name.endsWith("quest_objective_set"),
  ).length;
  const lastObjectiveCalls = useRef(objectiveCalls);
  useEffect(() => {
    if (objectiveCalls === lastObjectiveCalls.current) return;
    lastObjectiveCalls.current = objectiveCalls;
    if (enabled) queryClient.invalidate(key);
  });

  const objectives = quest.data?.objectives;
  const progress = objectives?.length
    ? {
        completed: objectives.filter((it) => it.completed).length,
        total: objectives.length,
      }
    : undefined;
  return {
    renderForStep: () => null,
    renderFallback: () =>
      items?.length ? (
        <JobPlanCard
          items={items}
          {...(progress?.total
            ? {
                objectives: { done: progress.completed, total: progress.total },
              }
            : {})}
        />
      ) : null,
  };
};
