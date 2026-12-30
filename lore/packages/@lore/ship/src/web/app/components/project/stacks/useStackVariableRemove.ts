import { useDialog, useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { StackVariableController } from "../../../../../api/controllers/StackVariableController.ts";
import type { StackTarget } from "./stackTarget.ts";

/**
 * Removes one variable, once confirmed. True once it is gone.
 */
export const useStackVariableRemove = (target: StackTarget) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toaster = useToast();
  const api = useClient<StackVariableController>();
  return useAction<[name: string], boolean>(
    {
      handler: async (_ctx, name) => {
        const confirmed = await dialog.confirm({
          title: tr("stacks.variables.remove.confirm", { args: [name] }),
          confirmLabel: tr("stacks.variables.remove"),
          destructive: true,
        });
        if (!confirmed) {
          return false;
        }
        await api.removeStackVariable({ params: target, query: { key: name } });
        toaster.success(tr("stacks.variables.removed"));
        return true;
      },
      invalidates: [
        ["stack-variables", target.projectId, target.environmentId],
      ],
    },
    [api, dialog, toaster, tr, target],
  );
};
