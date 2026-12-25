import {
  ElementReferenceBatcher,
  type ElementReference,
  type ElementReferenceSet,
  type ElementRef,
  formatReference,
  referencedIds,
} from "@lore/core/web";
import { useClient, useInject, useQuery } from "alepha/react";
import { useMemo } from "react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";

/**
 * The quests an element body can reference, registered by `WorkShell` on
 * core's `ElementReferenceRegistry` (#E75, #Q2624).
 *
 * The picker's list is a capped page, sized for the picker: the 100 most
 * recently updated quests, fetched when an editor is first focused, since
 * the picker has to offer a quest the moment the author types the second
 * bracket and that is too late to start a round-trip (#Q4817). A reference
 * is resolved by the numbers the body names instead, through the refs
 * endpoint (#Q2355) and coalesced per `projectId` by `ElementReferenceBatcher`
 * (#Q5625) so multi-message surfaces such as Chat never trigger N+1 ref
 * lookups.
 */
export const useQuestReferences = (
  element: ElementRef,
  content: string,
  picker: boolean,
): ElementReferenceSet => {
  const questApi = useClient<QuestController>();
  const batcher = useInject(ElementReferenceBatcher);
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
      handler: async () => {
        const rows = await questApi.listQuestRefs({
          params: { projectId },
          query: {},
        });
        batcher.seed(
          `quest:${projectId}`,
          rows.map((q) => ({ number: q.shortId, title: q.title })),
        );
        return rows;
      },
      onError: () => {},
    },
    [questApi, batcher, projectId, picker],
  );

  // Every quest the body names, wherever it would fall in the list above,
  // coalesced across concurrently mounted viewers via `ElementReferenceBatcher`
  // (#Q5625). Kept across a key change so a link does not flash broken while
  // the author adds a reference beside it.
  const { data: namedQuests, loading } = useQuery<ElementReference[]>(
    {
      key: ["elementLinks:quest-refs", projectId, namedQuestIds],
      enabled: namedQuestIds !== "" && projectId > 0,
      staleTime: [5, "minutes"],
      keepPreviousData: true,
      handler: async () =>
        batcher.load(
          `quest:${projectId}`,
          namedQuestIds.split(",").map(Number),
          async (ids) =>
            (
              await questApi.listQuestRefs({
                params: { projectId },
                query: { shortIds: ids.join(",") },
              })
            ).map((q) => ({ number: q.shortId, title: q.title })),
        ),
      onError: () => {},
    },
    [questApi, batcher, projectId, namedQuestIds],
  );

  return useMemo(
    () => ({
      refs: [
        ...(quests ?? []).map((q) => ({ number: q.shortId, title: q.title })),
        ...(namedQuests ?? []),
        // While the list above is asked for again with one more number, the
        // titles that came back since (#Q6356).
        ...(loading
          ? batcher.resolved(
              `quest:${projectId}`,
              namedQuestIds.split(",").map(Number),
            )
          : []),
      ],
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
    [quests, namedQuests, loading, batcher, projectId, namedQuestIds],
  );
};

interface QuestRow {
  shortId: number;
  title: string;
}
