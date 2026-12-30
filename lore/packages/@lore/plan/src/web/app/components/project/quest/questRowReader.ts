import type { ElementReference } from "@lore/core/web";
import type { HttpVirtualClient } from "alepha/server/links";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";

/**
 * What a link reads of a quest, and what a row or a card shows beside it.
 */
export interface QuestRef extends ElementReference {
  detail: {
    id?: number;
    status?: QuestResource["metadata"]["status"];
    objectives?: { completed: number; total: number };
    acceptedBy?: string;
    agentBot?: QuestResource["agentBot"];
    area?: string;
    priority?: QuestResource["priority"];
    size?: number;
  };
}

/**
 * Reads the quests of a project by number, for `ElementReferenceBatcher`:
 * one reader for every caller of its bucket, since one of them reads for
 * all.
 */
export const questRowReader = (
  questApi: HttpVirtualClient<QuestController>,
  projectId: number,
) => ({
  fetcher: async (ids: number[]): Promise<QuestRef[]> =>
    (
      await questApi.listQuestRefs({
        params: { projectId },
        query: { shortIds: ids.join(","), detail: true },
      })
    ).map(({ shortId, title, ...detail }) => ({
      number: shortId,
      title,
      detail,
    })),
  idOf: (quest: QuestRef) => quest.number,
});
