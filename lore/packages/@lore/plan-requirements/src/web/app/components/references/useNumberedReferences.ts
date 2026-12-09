import {
  type ElementReference,
  type ElementReferenceSet,
  type ElementRef,
  formatReference,
  type ReferenceKind,
  referencedIds,
} from "@lore/core/web";
import { useQuery } from "alepha/react";
import { useMemo } from "react";

/**
 * One requirements kind's references for an element body (#Q4817): the rows
 * the body names, read by number, and the `[[` picker's whole list only once
 * an editor asks for it. Both through the kind's refs action, two columns a
 * row: the full lists these hooks used to read weighed up to 600 KB.
 */
export const useNumberedReferences = (input: {
  kind: ReferenceKind;
  element: ElementRef;
  content: string;
  picker: boolean;
  /**
   * The kind's refs action: the named numbers (comma-separated), or every
   * row without them.
   */
  fetch: (projectId: number, numbers?: string) => Promise<ElementReference[]>;
}): ElementReferenceSet => {
  const { kind, element, content, picker, fetch } = input;
  const { projectId } = element;

  const named = useMemo(
    () => referencedIds(content, kind).join(","),
    [content, kind],
  );

  const { data: all } = useQuery<ElementReference[]>(
    {
      key: [`elementLinks:${kind}`, projectId],
      enabled: picker && projectId > 0,
      staleTime: [5, "minutes"],
      handler: () => fetch(projectId),
      onError: () => {},
    },
    [projectId, picker, kind],
  );

  // Kept across a key change so a link does not flash loading while the
  // author adds a reference beside it.
  const { data: namedRows, loading } = useQuery<ElementReference[]>(
    {
      key: [`elementLinks:${kind}-refs`, projectId, named],
      enabled: named !== "" && projectId > 0,
      staleTime: [5, "minutes"],
      keepPreviousData: true,
      handler: () => fetch(projectId, named),
      onError: () => {},
    },
    [projectId, named, kind],
  );

  return useMemo(
    () => ({
      refs: [...(all ?? []), ...(namedRows ?? [])],
      pending: loading,
      suggestions: (all ?? []).map((row) => {
        const token = formatReference(kind, row.number);
        return {
          key: `${kind}:${row.number}`,
          kind,
          token,
          label: row.title,
          hint: token,
        };
      }),
    }),
    [all, namedRows, loading, kind],
  );
};
