import { useDialog, useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { StackDeployController } from "../../../../../api/controllers/StackDeployController.ts";
import type { StackTarget } from "./stackTarget.ts";

/**
 * Deploys an earlier revision again. It asks first: the compose file goes
 * back, the data in the volumes does not.
 */
export const useStackRollback = (target: StackTarget, label: string) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toaster = useToast();
  const api = useClient<StackDeployController>();
  return useAction<[revision: number], boolean>(
    {
      handler: async (_ctx, revision) => {
        const confirmed = await dialog.confirm({
          title: tr("stacks.rollback.confirm.title", {
            args: [label, String(revision)],
          }),
          description: tr("stacks.rollback.confirm.description"),
          confirmLabel: tr("stacks.rollback"),
        });
        if (!confirmed) {
          return false;
        }
        await api.rollbackStackEnvironment({
          params: target,
          body: { revision },
        });
        toaster.success(tr("stacks.deploys.queued"));
        return true;
      },
      invalidates: [
        ["stack-deployments", target.projectId],
        ["stacks", target.projectId],
        ["stack-services", target.projectId],
      ],
    },
    [api, dialog, toaster, tr, target, label],
  );
};
