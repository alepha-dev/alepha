import { useClient, useQuery } from "alepha/react";
import { useRef } from "react";

import type { CodeBrowserController } from "../../../../../../api/controllers/CodeBrowserController.ts";
import type { CodeCommitStat } from "../../../../../../api/schemas/codeCommitStatSchema.ts";

/**
 * What each of `shas` changed, by sha, read after the list is drawn: it costs
 * a diff each, and a row reads well without it. A longer list asks only for
 * what it does not have.
 */
export const useCommitStats = (
  projectId: number | undefined,
  shas: string[],
): ReadonlyMap<string, CodeCommitStat> => {
  const api = useClient<CodeBrowserController>();
  const known = useRef<ReadonlyMap<string, CodeCommitStat>>(new Map());
  const { data } = useQuery(
    {
      enabled: projectId !== undefined && shas.length > 0,
      keepPreviousData: true,
      key: ["code-commit-stats", projectId, shas.length, shas[0], shas.at(-1)],
      handler: async () => {
        const next = new Map(known.current);
        const missing = shas.filter((it) => !next.has(it));
        for (let at = 0; at < missing.length; at += STATS_MAX) {
          const { stats } = await api.getCodeCommitStats({
            params: { projectId: projectId! },
            body: { shas: missing.slice(at, at + STATS_MAX) },
          });
          for (const it of stats) next.set(it.sha, it);
        }
        known.current = next;
        return next;
      },
      onError: () => {},
    },
    [projectId, shas.length, shas[0], shas.at(-1)],
  );
  return data ?? NONE;
};

const STATS_MAX = 50;
const NONE: ReadonlyMap<string, CodeCommitStat> = new Map();
