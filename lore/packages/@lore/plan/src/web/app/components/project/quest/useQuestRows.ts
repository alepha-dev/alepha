import {
  type ElementReference,
  ElementReferenceBatcher,
  type ElementReferenceRow,
  type ElementReferenceRows,
  type ReferenceState,
} from "@lore/core/web";
import { useClient, useInject, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { QUEST_STATUS_LABEL_KEYS } from "./questChips.ts";

type QuestStatus = QuestResource["metadata"]["status"];

/**
 * The quests a card lists, each with its status and its objectives done
 * (#Q5992): one read for all of them, and for the other cards and the links
 * asking at the same time (#Q6433). Apart from `useQuestReferences`, whose
 * links show neither and are cached longer than a status should be.
 */
export const useQuestRows = (
  projectId: number,
  numbers: readonly number[],
): ElementReferenceRows => {
  const { tr } = useI18n();
  const questApi = useClient<QuestController>();
  const batcher = useInject(ElementReferenceBatcher);
  const shortIds = numbers.join(",");
  const { data, loading, error } = useQuery<QuestRefRow[]>(
    {
      key: ["referenceRows:quests", projectId, shortIds],
      enabled: projectId > 0 && shortIds !== "",
      staleTime: [30, "seconds"],
      handler: () =>
        batcher.loadRows<QuestRefRow>(`quest:${projectId}`, numbers, {
          fetcher: async (ids: number[]) =>
            (
              await questApi.listQuestRefs({
                params: { projectId },
                query: { shortIds: ids.join(","), detail: true },
              })
            ).map((quest) => ({
              number: quest.shortId,
              title: quest.title,
              detail: { status: quest.status, objectives: quest.objectives },
            })),
          idOf: (quest) => quest.number,
        }),
      onError: () => {},
    },
    [questApi, batcher, projectId, shortIds],
  );
  return {
    rows: (data ?? []).map((quest): ElementReferenceRow => ({
      number: quest.number,
      title: quest.title,
      progress: quest.detail.objectives,
      state: quest.detail.status && {
        label: tr(QUEST_STATUS_LABEL_KEYS[quest.detail.status]),
        tone: QUEST_ROW_TONE[quest.detail.status],
      },
    })),
    loading,
    failed: error !== undefined,
  };
};

const QUEST_ROW_TONE: Record<QuestStatus, ReferenceState["tone"]> = {
  draft: "idle",
  todo: "idle",
  in_progress: "active",
  on_hold: "alert",
  review: "active",
  landing: "done",
  completed: "done",
  shelved: "idle",
};

/**
 * What a link reads, and what a row shows beside it.
 */
interface QuestRefRow extends ElementReference {
  detail: {
    status?: QuestStatus;
    objectives?: { completed: number; total: number };
  };
}
