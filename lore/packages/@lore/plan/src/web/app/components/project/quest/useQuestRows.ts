import type {
  ElementReferenceRow,
  ElementReferenceRows,
  ReferenceState,
} from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { QUEST_STATUS_LABEL_KEYS } from "./questChips.ts";

type QuestStatus = QuestResource["metadata"]["status"];

/**
 * The quests a card lists, each with its status and its objectives done
 * (#Q5992): one read for all of them. Apart from `useQuestReferences`, whose
 * links show neither and are cached longer than a status should be.
 */
export const useQuestRows = (
  projectId: number,
  numbers: readonly number[],
): ElementReferenceRows => {
  const { tr } = useI18n();
  const questApi = useClient<QuestController>();
  const shortIds = numbers.join(",");
  const { data, loading, error } = useQuery<QuestRefRow[]>(
    {
      key: ["referenceRows:quests", projectId, shortIds],
      enabled: projectId > 0 && shortIds !== "",
      staleTime: [30, "seconds"],
      handler: () =>
        questApi.listQuestRefs({
          params: { projectId },
          query: { shortIds, detail: true },
        }),
      onError: () => {},
    },
    [questApi, projectId, shortIds],
  );
  return {
    rows: (data ?? []).map((quest): ElementReferenceRow => ({
      number: quest.shortId,
      title: quest.title,
      progress: quest.objectives,
      state: quest.status && {
        label: tr(QUEST_STATUS_LABEL_KEYS[quest.status]),
        tone: QUEST_ROW_TONE[quest.status],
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

interface QuestRefRow {
  shortId: number;
  title: string;
  status?: QuestStatus;
  objectives?: { completed: number; total: number };
}
