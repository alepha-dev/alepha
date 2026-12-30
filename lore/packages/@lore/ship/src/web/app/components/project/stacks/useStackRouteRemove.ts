import { useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { StackController } from "../../../../../api/controllers/StackController.ts";
import type { StackTarget } from "./stackTarget.ts";

/**
 * Takes a domain added by hand off a stack environment, whichever service it
 * names: one that left the compose file has nowhere else to be removed.
 */
export const useStackRouteRemove = (target: StackTarget) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const api = useClient<StackController>();
  return useAction<[domain: string], boolean>(
    {
      handler: async (_ctx, domain) => {
        await api.removeStackRoute({ params: target, query: { domain } });
        toaster.success(tr("stacks.routes.removed"));
        return true;
      },
      invalidates: [["stacks", target.projectId]],
    },
    [api, toaster, tr, target],
  );
};
