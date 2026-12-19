import { useClient, useInject, useQuery } from "alepha/react";
import { useMemo } from "react";

import type { PullRequestController } from "../../../../../api/controllers/PullRequestController.ts";
import type { PullRequestRef } from "../../../../../api/schemas/pullRequestRefSchema.ts";
import { formatReference } from "../../../../../schemas/typedReference.ts";
import type { ElementReferenceSet } from "../../../registries/ElementReferenceRegistry.ts";
import type { ElementRef } from "./elementRef.ts";
import { ElementReferenceBatcher } from "./ElementReferenceBatcher.ts";
import { referencedIds } from "./referencedIds.ts";
import type { ElementReference } from "./wikiLinkResolver.ts";

const toElementRef = (pr: PullRequestRef): ElementReference => ({
  number: pr.number,
  title: pr.title,
  status: pr.state,
  ...(pr.codeProvider !== "lore" ? { url: pr.url } : {}),
});

/**
 * The pull requests an element body can reference (`[[#PR42]]`), registered
 * by `PullRequestShell` on `ElementReferenceRegistry` (#Q5696).
 *
 * Uses `ElementReferenceBatcher` to coalesce concurrent viewers into a single
 * `/projects/:projectId/pull-requests/refs?numbers=...` request, and loads
 * the 100 most recently updated PRs once an editor is focused (`picker: true`).
 */
export const usePullRequestReferences = (
  element: ElementRef,
  content: string,
  picker: boolean,
): ElementReferenceSet => {
  const prApi = useClient<PullRequestController>();
  const batcher = useInject(ElementReferenceBatcher);
  const { projectId } = element;

  const namedNumbers = useMemo(
    () => referencedIds(content, "pull_request").join(","),
    [content],
  );

  const { data: recentPrs } = useQuery<PullRequestRef[]>(
    {
      key: ["elementLinks:pull-requests", projectId],
      enabled: picker && projectId > 0,
      staleTime: [5, "minutes"],
      handler: async () => {
        const rows = await prApi.listPullRequestRefs({
          params: { projectId },
          query: {},
        });
        batcher.seed(`pull_request:${projectId}`, rows.map(toElementRef));
        return rows;
      },
      onError: () => {},
    },
    [prApi, batcher, projectId, picker],
  );

  const { data: namedPrs, loading } = useQuery<ElementReference[]>(
    {
      key: ["elementLinks:pull-request-refs", projectId, namedNumbers],
      enabled: namedNumbers !== "" && projectId > 0,
      staleTime: [5, "minutes"],
      keepPreviousData: true,
      handler: async () =>
        batcher.load(
          `pull_request:${projectId}`,
          namedNumbers.split(",").map(Number),
          async (ids) =>
            (
              await prApi.listPullRequestRefs({
                params: { projectId },
                query: { numbers: ids.join(",") },
              })
            ).map(toElementRef),
        ),
      onError: () => {},
    },
    [prApi, batcher, projectId, namedNumbers],
  );

  return useMemo(
    () => ({
      refs: [...(recentPrs ?? []).map(toElementRef), ...(namedPrs ?? [])],
      pending: loading,
      suggestions: (recentPrs ?? []).map((pr) => {
        const token = formatReference("pull_request", pr.number);
        return {
          key: `pull_request:${pr.number}`,
          kind: "pull_request",
          token,
          label: pr.title,
          hint: token,
        };
      }),
    }),
    [recentPrs, namedPrs, loading],
  );
};
