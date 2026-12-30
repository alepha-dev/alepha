import { useClient, useQuery } from "alepha/react";

import type { StackController } from "../../../../../api/controllers/StackController.ts";
import type { StackTarget } from "./stackTarget.ts";

/**
 * A stack's revisions, newest first, with their compose files.
 */
export const useStackRevisions = (target: StackTarget) => {
  const api = useClient<StackController>();
  const { data, loading } = useQuery(
    {
      key: ["stack-revisions", target.projectId, target.stackId],
      keepPreviousData: true,
      handler: async () =>
        await api.listStackRevisions({
          params: { projectId: target.projectId, stackId: target.stackId },
        }),
    },
    [target.projectId, target.stackId],
  );
  return { revisions: data?.items ?? [], loading: loading && !data };
};
