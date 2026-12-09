import {
  currentProjectAtom,
  type ElementReferenceSet,
  type ElementRef,
  formatReference,
  type ElementReference,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";
import { useMemo } from "react";

import type { EpicController } from "../../../../../api/controllers/EpicController.ts";
import { currentEpicsAtom } from "../../../atoms/currentEpicsAtom.ts";

/**
 * The epics an element body can reference, registered by `WorkShell` on
 * core's `ElementReferenceRegistry` (#E75, #Q2624). A project has few of
 * them, so the whole list is both the picker's and what resolves.
 *
 * Inside the project's own pages the list is `currentEpicsAtom`, which the
 * project loader already fills from `getEpicRefs`: reading it again under
 * a key of its own was a second copy of the same call (#Q4817). The fetch
 * is the fallback for a body of another project, or a page that loads none.
 */
export const useEpicReferences = (
  element: ElementRef,
  // Unread: every epic is fetched, whatever the body names.
  _content: string,
  _picker: boolean,
): ElementReferenceSet => {
  const epicApi = useClient<EpicController>();
  const { projectId } = element;
  const [project] = useStore(currentProjectAtom);
  const [loaded] = useStore(currentEpicsAtom);
  const held = project?.id === projectId ? loaded : undefined;

  const { data: fetched, loading } = useQuery<ElementReference[]>(
    {
      key: ["elementLinks:epics", projectId],
      enabled: held === undefined && projectId > 0,
      staleTime: [5, "minutes"],
      handler: async () => {
        // The refs, not `getEpics`: a reference names an epic by its number
        // and title, and never reads its description (#Q3713).
        const rows = await epicApi.getEpicRefs({ params: { projectId } });
        return rows.map((e) => ({ number: e.number, title: e.title }));
      },
      onError: () => {},
    },
    [epicApi, projectId, held === undefined],
  );
  const epics = useMemo(
    () =>
      held ? held.map((e) => ({ number: e.number, title: e.title })) : fetched,
    [held, fetched],
  );

  return useMemo(
    () => ({
      refs: epics ?? [],
      pending: loading,
      suggestions: (epics ?? []).map((e) => {
        const token = formatReference("epic", e.number);
        return {
          key: `epic:${e.number}`,
          kind: "epic",
          token,
          label: e.title,
          hint: token,
        };
      }),
    }),
    [epics, loading],
  );
};
