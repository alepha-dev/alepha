import { ElementReferenceBatcher } from "@lore/core/web";
import { useClient, useInject, useQuery } from "alepha/react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import { type QuestRef, questRowReader } from "./questRowReader.ts";

export type LiveQuest = Pick<QuestRef, "number" | "title"> & QuestRef["detail"];

export interface UseLiveQuestsOptions {
  projectId: number;
  numbers: readonly number[];
  /**
   * Read again when it changes: what the reader just saw move may have
   * moved a quest.
   */
  version?: string | number;
}

/**
 * The quests a conversation's cards follow (#Q6591), as they are now: one
 * read for all of them, again every half minute while the page is seen, when
 * it is seen again, and on `refresh`.
 */
export const useLiveQuests = (
  options: UseLiveQuestsOptions,
): { quests: ReadonlyMap<number, LiveQuest>; refresh: () => void } => {
  const questApi = useClient<QuestController>();
  const batcher = useInject(ElementReferenceBatcher);
  const { projectId, version } = options;
  const numbers = [...new Set(options.numbers)].sort((a, b) => a - b);
  const shortIds = numbers.join(",");
  const query = useQuery<QuestRef[]>(
    {
      key: ["live-quests", projectId, shortIds, version ?? 0],
      enabled: projectId > 0 && shortIds !== "",
      staleTime: [20, "seconds"],
      runEvery: [30, "seconds"],
      refetchOnFocus: true,
      keepPreviousData: true,
      handler: () =>
        batcher.loadRows<QuestRef>(
          `quest:${projectId}`,
          numbers,
          questRowReader(questApi, projectId),
        ),
      // The card keeps what its call said.
      onError: () => {},
    },
    [questApi, batcher, projectId, shortIds, version],
  );
  return {
    quests: new Map(
      (query.data ?? []).map(({ number, title, detail }) => [
        number,
        { number, title, ...detail },
      ]),
    ),
    refresh: () => void query.refetch(),
  };
};
