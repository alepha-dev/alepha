import type {
  ElementReferenceRow,
  ElementReferenceRows,
  ReferenceState,
} from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { EpicController } from "../../../../../api/controllers/EpicController.ts";
import type { EpicRefResource } from "../../../../../api/schemas/epicRefResourceSchema.ts";
import { type EpicStatus, STATUS_LABEL_KEYS } from "./epicStatus.ts";

/**
 * The epics a card lists, each with its status and its quests done (#Q5992):
 * one read for all of them. The project's own list (`currentEpicsAtom`)
 * carries no count, so it is not what a row reads.
 */
export const useEpicRows = (
  projectId: number,
  numbers: readonly number[],
): ElementReferenceRows => {
  const { tr } = useI18n();
  const epicApi = useClient<EpicController>();
  const named = numbers.join(",");
  const { data, loading, error } = useQuery<EpicRefResource[]>(
    {
      key: ["referenceRows:epics", projectId, named],
      enabled: projectId > 0 && named !== "",
      staleTime: [30, "seconds"],
      handler: () =>
        epicApi.getEpicRefs({
          params: { projectId },
          query: { numbers: named },
        }),
      onError: () => {},
    },
    [epicApi, projectId, named],
  );
  return {
    rows: (data ?? []).map((epic): ElementReferenceRow => ({
      number: epic.number,
      title: epic.title,
      progress: epic.progress,
      state: {
        label: tr(STATUS_LABEL_KEYS[epic.status]),
        tone: EPIC_ROW_TONE[epic.status],
      },
    })),
    loading,
    failed: error !== undefined,
  };
};

const EPIC_ROW_TONE: Record<EpicStatus, ReferenceState["tone"]> = {
  draft: "idle",
  ready: "idle",
  in_progress: "active",
  review: "active",
  landing: "done",
  completed: "done",
  shelved: "idle",
};
