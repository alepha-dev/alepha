import { useClient, useQuery } from "alepha/react";
import { useEffect, useState } from "react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestStatus } from "../../../../../api/schemas/questResourceSchema.ts";

/**
 * A quest as a picker lists it: its number, title, global id and status.
 */
export interface QuestRef {
  id: number;
  shortId: number;
  title: string;
  status: QuestStatus;
}

export interface UseQuestRefSearchOptions {
  /**
   * One read per entry, each a comma-separated status list, concatenated in
   * order: the epic picker reads the open quests and the closed ones apart,
   * so old completed quests never push the open ones out of the page.
   */
  statuses: string[];
  /**
   * Off until the picker opens, when it only needs its list then.
   */
  enabled?: boolean;
}

/**
 * The quests a picker offers (#Q4817), through `listQuestRefs`: four
 * columns per quest instead of `getQuests`' whole rows, the 100 most
 * recently updated of each status list, and searched by the server as the
 * person types, so a quest outside that page is still found. The search
 * waits for typing to pause.
 *
 * Its key sits under `["quests", projectId]`, so a quest write refreshes it.
 */
export const useQuestRefSearch = (
  projectId: number,
  options: UseQuestRefSearchOptions,
) => {
  const questApi = useClient<QuestController>();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = globalThis.setTimeout(
      () => setSearch(query.trim()),
      useQuestRefSearch.DEBOUNCE_MS,
    );
    return () => globalThis.clearTimeout(timer);
  }, [query]);

  const statuses = options.statuses.join("|");
  const list = useQuery<QuestRef[]>(
    {
      key: ["quests", projectId, "refs", { statuses, search }],
      enabled: options.enabled ?? true,
      keepPreviousData: true,
      handler: async () => {
        const pages = await Promise.all(
          options.statuses.map((status) =>
            questApi.listQuestRefs({
              params: { projectId },
              query: { status, ...(search ? { search } : {}) },
            }),
          ),
        );
        // A page that answered nothing adds nothing, never a hole.
        return pages.flatMap((page) => page ?? []) as QuestRef[];
      },
      // Quiet on failure (#E59): a picker with no suggestions still clears
      // or closes.
      onError: () => {},
    },
    [questApi, projectId, statuses, search, options.enabled],
  );

  return { items: list.data ?? [], query, setQuery };
};

/**
 * How long typing pauses before the search reads the server.
 */
useQuestRefSearch.DEBOUNCE_MS = 200;
