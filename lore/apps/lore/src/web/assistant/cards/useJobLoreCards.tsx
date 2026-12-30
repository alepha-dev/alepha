import {
  canInProject,
  currentProjectAtom,
  type ElementReference,
  ElementReferenceBatcher,
  hasCapability,
  type JobChildCardContext,
  type JobChildCardRenderer,
} from "@lore/core/web";
import { useLiveQuests } from "@lore/plan/web";
import type { FolioController } from "@lore/remember/api";
import { useClient, useInject, useQuery, useStore } from "alepha/react";
import { useMemo } from "react";

import JobLoreCard from "./JobLoreCard.tsx";
import { type JobLoreItem, JobLoreItems } from "./JobLoreItems.ts";
import type { LoreCardContext } from "./lore/LoreCardContext.ts";
import LoreQuestCard from "./lore/LoreQuestCard.tsx";
import LoreQuestsCard from "./lore/LoreQuestsCard.tsx";
import LoreRefusedCard from "./lore/LoreRefusedCard.tsx";
import LoreTextCard from "./lore/LoreTextCard.tsx";
import LoreUpdateCard from "./lore/LoreUpdateCard.tsx";

/**
 * `JobChildCardRegistry` entry of the Lore cards (#E245, #Q5769, #E268): each
 * call of Lore's own write tools drawn as the quest, objective, folio or
 * epic it changes, in a job's session and in a plain conversation alike. The
 * quests are followed as they are now, as the viewer: one the viewer cannot
 * read shows what its call said. One read serves every card of the
 * conversation, and the links' own reads with it (`ElementReferenceBatcher`,
 * #Q6433).
 */
export const useJobLoreCards = (
  context: JobChildCardContext,
): JobChildCardRenderer => {
  const [project] = useStore(currentProjectAtom);
  const folioApi = useClient<FolioController>();
  const batcher = useInject(ElementReferenceBatcher);
  const { projectId, projectSlug, toolSteps } = context;
  const items = useMemo(() => JobLoreItems.map(toolSteps), [toolSteps]);
  const sameProject = Boolean(project) && project!.id === projectId;

  const cards = useMemo(
    () =>
      [...items.values()]
        .flatMap((item) =>
          item.kind === "quests"
            ? item.quests.map((it) => it.card)
            : item.kind === "grouped"
              ? []
              : [item.card],
        )
        .filter(
          (card) => card.project === undefined || card.project === projectId,
        ),
    [items, projectId],
  );
  const canQuests =
    sameProject &&
    hasCapability(project!, "plan") &&
    canInProject(project!, "quest:read");
  const canFolios =
    sameProject &&
    hasCapability(project!, "remember") &&
    canInProject(project!, "folio:read");

  const live = useLiveQuests({
    projectId,
    numbers: canQuests
      ? cards.flatMap((card) =>
          card.entity === "quest" && card.number !== undefined
            ? [card.number]
            : [],
        )
      : [],
    // A step that ended may have moved any of them.
    version: toolSteps.filter(
      (step) => step.card?.type === "lore" && step.state !== "running",
    ).length,
  });

  const folioIds = [
    ...new Set(
      cards.flatMap((card) =>
        card.entity === "folio" && !card.title && card.number !== undefined
          ? [card.number]
          : [],
      ),
    ),
  ]
    .sort((a, b) => a - b)
    .join(",");
  const folioRefs = useQuery<ElementReference[]>(
    {
      key: ["job-lore-folio-refs", projectId, folioIds],
      enabled: canFolios && folioIds.length > 0,
      keepPreviousData: true,
      handler: () =>
        batcher.load(
          `folio:${projectId}`,
          folioIds.split(",").map(Number),
          async (ids) =>
            (
              await folioApi.listFolioRefs({
                params: { projectId },
                query: { shortIds: ids.join(",") },
              })
            ).map((it) => ({
              number: it.shortId,
              title: it.title,
              file: it.file,
            })),
        ),
      onError: () => {
        // Titles are a nicety: the card keeps the number.
      },
    },
    [canFolios, projectId, folioIds],
  );

  const shared: LoreCardContext = {
    projectId,
    projectSlug,
    questOf: (number) =>
      number === undefined ? undefined : live.quests.get(number),
    titleOf: (entity, number) =>
      number === undefined
        ? undefined
        : entity === "quest"
          ? live.quests.get(number)?.title
          : entity === "folio"
            ? folioRefs.data?.find((ref) => ref.number === number)?.title
            : undefined,
    refresh: live.refresh,
  };

  const draw = (item: JobLoreItem) => {
    switch (item.kind) {
      case "quest":
        return (
          <LoreQuestCard
            card={item.card}
            pending={item.pending}
            context={shared}
          />
        );
      case "quests":
        return <LoreQuestsCard quests={item.quests} context={shared} />;
      case "update":
        return (
          <LoreUpdateCard
            card={item.card}
            pending={item.pending}
            context={shared}
          />
        );
      case "text":
        return (
          <LoreTextCard
            card={item.card}
            pending={item.pending}
            context={shared}
          />
        );
      case "refused":
        return <LoreRefusedCard card={item.card} context={shared} />;
      // Its group's first card shows it: a card of its own, empty, rather
      // than a line of the trace.
      case "grouped":
        return <></>;
      default:
        return <JobLoreCard item={item} context={shared} />;
    }
  };

  return {
    renderForStep: (step) => {
      const item = step.id ? items.get(step.id) : undefined;
      return item ? draw(item) : null;
    },
    renderFallback: () => null,
  };
};
