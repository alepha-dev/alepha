import {
  type ElementReferenceSet,
  type ElementRef,
  referencedIds,
  formatReference,
} from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useMemo } from "react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import { QUEST_STATUSES_WITH_DRAFTS } from "../../../../../api/schemas/questStatusesWithDrafts.ts";

/**
 * The quests an element body can reference, registered by `WorkShell` on
 * core's `ElementReferenceRegistry` (#E75, #Q2624).
 *
 * The picker's list is a capped page, sized for the picker: the 100 most
 * recently updated quests, fetched unconditionally because the picker has to
 * offer a quest the moment the author types the second bracket, and that is
 * too late to start a round-trip. A reference is resolved by the numbers the
 * body names instead, through the refs endpoint (#Q2355): before that, a
 * `[[#Q2165]]` to a quest outside the recent page rendered as a broken link
 * in a project holding thousands of them.
 */
export const useQuestReferences = (
  element: ElementRef,
  content: string,
): ElementReferenceSet => {
  const questApi = useClient<QuestController>();
  const { projectId } = element;

  const namedQuestIds = useMemo(
    () => referencedIds(content, "quest").join(","),
    [content],
  );

  const { data: quests, loading: recentLoading } = useQuery<QuestRow[]>(
    {
      key: ["elementLinks:quests", projectId],
      enabled: projectId > 0,
      staleTime: [5, "minutes"],
      handler: async () => {
        const page = await questApi.getQuests({
          params: { projectId },
          // Drafts named (#E178): the default list leaves them out, and a
          // link to a draft must still be offered, or the author cannot even
          // create it. A reference the body already names resolves through
          // `listQuestRefs` below, whatever its status.
          query: {
            size: 100,
            sort: "-updatedAt",
            status: QUEST_STATUSES_WITH_DRAFTS,
          },
        });
        return page.content.map((q) => ({
          shortId: q.shortId,
          title: q.title,
        }));
      },
      onError: () => {},
    },
    [questApi, projectId],
  );

  // Every quest the body names, wherever it would fall in the list above.
  // Kept across a key change so a link does not flash broken while the
  // author adds a reference beside it.
  const { data: namedQuests, loading: namedLoading } = useQuery<QuestRow[]>(
    {
      key: ["elementLinks:quest-refs", projectId, namedQuestIds],
      enabled: namedQuestIds !== "" && projectId > 0,
      staleTime: [5, "minutes"],
      keepPreviousData: true,
      handler: async () =>
        await questApi.listQuestRefs({
          params: { projectId },
          query: { shortIds: namedQuestIds },
        }),
      onError: () => {},
    },
    [questApi, projectId, namedQuestIds],
  );

  return useMemo(
    () => ({
      refs: [...(quests ?? []), ...(namedQuests ?? [])].map((q) => ({
        number: q.shortId,
        title: q.title,
      })),
      pending: recentLoading || namedLoading,
      suggestions: (quests ?? []).map((q) => {
        const token = formatReference("quest", q.shortId);
        return {
          key: `quest:${q.shortId}`,
          kind: "quest",
          token,
          label: q.title,
          hint: token,
        };
      }),
    }),
    [quests, namedQuests, recentLoading, namedLoading],
  );
};

interface QuestRow {
  shortId: number;
  title: string;
}
