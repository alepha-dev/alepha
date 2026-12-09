import {
  type ElementReferenceSet,
  type ElementRef,
  referencedIds,
  formatReference,
} from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useMemo } from "react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";

/**
 * The quests an element body can reference, registered by `WorkShell` on
 * core's `ElementReferenceRegistry` (#E75, #Q2624).
 *
 * The picker's list is a capped page, sized for the picker: the 100 most
 * recently updated quests, fetched when an editor is first focused, since
 * the picker has to offer a quest the moment the author types the second
 * bracket and that is too late to start a round-trip (#Q4817). A reference is resolved by the numbers the
 * body names instead, through the refs endpoint (#Q2355): before that, a
 * `[[#Q2165]]` to a quest outside the recent page rendered as a broken link
 * in a project holding thousands of them.
 */
export const useQuestReferences = (
  element: ElementRef,
  content: string,
  picker: boolean,
): ElementReferenceSet => {
  const questApi = useClient<QuestController>();
  const { projectId } = element;

  const namedQuestIds = useMemo(
    () => referencedIds(content, "quest").join(","),
    [content],
  );

  const { data: quests } = useQuery<QuestRow[]>(
    {
      key: ["elementLinks:quests", projectId],
      // Only once an editor is focused (#Q4817): a viewer reads the quests
      // its body names, below, and nothing else.
      enabled: picker && projectId > 0,
      staleTime: [5, "minutes"],
      // `listQuestRefs` without numbers: the 100 most recently updated,
      // drafts included (#E178), two columns each. `getQuests` answered
      // the same page with whole rows, 400 KB on a real project.
      handler: async () =>
        await questApi.listQuestRefs({ params: { projectId }, query: {} }),
      onError: () => {},
    },
    [questApi, projectId, picker],
  );

  // Every quest the body names, wherever it would fall in the list above.
  // Kept across a key change so a link does not flash broken while the
  // author adds a reference beside it.
  const { data: namedQuests, loading } = useQuery<QuestRow[]>(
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
      pending: loading,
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
    [quests, namedQuests, loading],
  );
};

interface QuestRow {
  shortId: number;
  title: string;
}
