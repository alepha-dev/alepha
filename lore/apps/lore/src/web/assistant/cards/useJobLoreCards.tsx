import {
  canInProject,
  currentProjectAtom,
  hasCapability,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import type { QuestController } from "@lore/plan/api";
import type { FolioController } from "@lore/remember/api";
import { useClient, useQuery, useStore } from "alepha/react";
import { useMemo } from "react";

import JobLoreCard from "./JobLoreCard.tsx";
import { JobLoreItems } from "./JobLoreItems.ts";

/**
 * `JobChildCardRegistry` entry of the Lore item card (#E245, #Q5769): each
 * call of Lore's own write tools drawn as the quest, objective or folio it
 * changed, under its step. A title the result did not carry is read once
 * per session from the project, as the viewer: an item the viewer cannot
 * read shows its number only.
 */
export const useJobLoreCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const [project] = useStore(currentProjectAtom);
  const questApi = useClient<QuestController>();
  const folioApi = useClient<FolioController>();
  const items = useMemo(
    () => JobLoreItems.map(context.toolSteps),
    [context.toolSteps],
  );
  const sameProject = Boolean(project) && project!.id === context.projectId;

  const missing = (entity: "quest" | "folio") =>
    [
      ...new Set(
        [...items.values()]
          .filter(
            (item) =>
              item.card.entity === entity &&
              !item.card.title &&
              item.kind !== "objective" &&
              item.card.number !== undefined,
          )
          .map((item) => item.card.number!),
      ),
    ]
      .sort((a, b) => a - b)
      .join(",");
  const questIds = missing("quest");
  const folioIds = missing("folio");
  const canQuests =
    sameProject &&
    hasCapability(project!, "plan") &&
    canInProject(project!, "quest:read");
  const canFolios =
    sameProject &&
    hasCapability(project!, "remember") &&
    canInProject(project!, "folio:read");

  const questRefs = useQuery(
    {
      key: ["job-lore-quest-refs", context.projectId, questIds],
      enabled: canQuests && questIds.length > 0,
      handler: () =>
        questApi.listQuestRefs({
          params: { projectId: context.projectId },
          query: { shortIds: questIds },
        }),
      onError: () => {
        // Titles are a nicety: the card keeps the number.
      },
    },
    [canQuests, context.projectId, questIds],
  );
  const folioRefs = useQuery(
    {
      key: ["job-lore-folio-refs", context.projectId, folioIds],
      enabled: canFolios && folioIds.length > 0,
      handler: () =>
        folioApi.listFolioRefs({
          params: { projectId: context.projectId },
          query: { shortIds: folioIds },
        }),
      onError: () => {
        // Titles are a nicety: the card keeps the number.
      },
    },
    [canFolios, context.projectId, folioIds],
  );

  const titleOf = (entity: string, number: number | undefined) => {
    if (number === undefined) return undefined;
    const refs = entity === "folio" ? folioRefs.data : questRefs.data;
    return refs?.find((ref) => ref.shortId === number)?.title;
  };

  return {
    renderForStep: (step) => {
      const item = step.id ? items.get(step.id) : undefined;
      if (!item) return null;
      const title = item.card.title
        ? undefined
        : titleOf(item.card.entity, item.card.number);
      return (
        <JobLoreCard
          item={item}
          projectId={context.projectId}
          projectSlug={context.projectSlug}
          {...(title ? { title } : {})}
        />
      );
    },
    renderFallback: () => null,
  };
};
