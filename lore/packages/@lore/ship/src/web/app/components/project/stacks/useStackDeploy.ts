import { useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { StackDeployController } from "../../../../../api/controllers/StackDeployController.ts";
import type { StackTarget } from "./stackTarget.ts";

/**
 * Queues a deploy of a stack environment, for every surface that offers one:
 * the list's row menu, the page's header and the Deploys tab. Without a
 * revision the server takes the newest.
 */
export const useStackDeploy = (projectId: number | undefined) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const api = useClient<StackDeployController>();

  return useAction<[target: StackTarget, revision?: number], boolean>(
    {
      handler: async (_context, target, revision) => {
        await api.deployStackEnvironment({
          params: target,
          body: revision === undefined ? {} : { revision },
        });
        toaster.success(tr("stacks.deploys.queued"));
        return true;
      },
      invalidates: [
        ["stack-deployments", projectId],
        ["stacks", projectId],
        ["stack-services", projectId],
      ],
    },
    [api, toaster, tr, projectId],
  );
};
