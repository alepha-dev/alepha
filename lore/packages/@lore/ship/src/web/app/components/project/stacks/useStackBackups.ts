import { useClient, useQuery } from "alepha/react";

import type { BackupController } from "../../../../../api/controllers/BackupController.ts";
import type { StackTarget } from "./stackTarget.ts";

/**
 * A stack environment's service backups, as its machine last reported them:
 * the last dump of each service in the table, and all of it in the panel.
 *
 * Quiet: the table is right without it, and the panel says the read failed.
 */
export const useStackBackups = (target: StackTarget) => {
  const api = useClient<BackupController>();
  return useQuery(
    {
      key: ["stack-backups", target.projectId, target.environmentId],
      keepPreviousData: true,
      handler: async () => await api.getStackBackups({ params: target }),
      onError: () => {},
    },
    [target.projectId, target.stackId, target.environmentId],
  );
};
