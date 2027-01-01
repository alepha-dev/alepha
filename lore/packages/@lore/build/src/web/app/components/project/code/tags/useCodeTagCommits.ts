import { useClient, useQuery } from "alepha/react";
import { useState } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";

export interface UseCodeTagCommitsOptions {
  projectId?: number;
  enabled: boolean;
  /**
   * What tells this read from the others of the page, for its key.
   */
  part: string;
  /**
   * The latest tag asked about; the latest of all without one.
   */
  from?: string;
  limit: number;
}

/**
 * What a few tags brought (#Q6707), read again while the commit index has not
 * reached one of them (#Q6833): a push is indexed after it is answered, and
 * the page may be opened in between. The poll stops with the first answer
 * that waits for nothing, and `runEvery` skips its ticks in a hidden tab.
 */
export const useCodeTagCommits = (options: UseCodeTagCommitsOptions) => {
  const api = useClient<CodeBrowserController>();
  const [indexing, setIndexing] = useState(false);
  const { projectId, from, limit } = options;
  return useQuery(
    {
      enabled: options.enabled,
      key: ["code-tag-commits", projectId, options.part],
      runEvery: indexing ? [3, "seconds"] : undefined,
      handler: async () => {
        const { tags } = await api.listCodeTagCommits({
          params: { projectId: projectId ?? 0 },
          query: { from, limit },
        });
        setIndexing(tags.some((it) => it.indexing));
        return tags;
      },
      onError: () => {},
    },
    // `runEvery` is read on each render, so `indexing` stays out of the deps.
    [projectId, options.enabled, from],
  );
};
