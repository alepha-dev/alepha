import { useDialog, useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { StackController } from "../../../../../api/controllers/StackController.ts";
import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import { stackLabel } from "./stackLabel.ts";

/**
 * Forgets a stack environment, and the stack with its revisions when that was
 * its last one (#E271): the list's row menu and the Settings tab's Delete, in
 * the same words. The confirm says what goes for good, and that what runs on
 * the machine keeps running.
 *
 * Two calls, in this order: the server refuses to delete a stack while an
 * environment remains. A failure between the two leaves a stack with no
 * environment, which the list still shows and deletes.
 *
 * Runs with no `env` on a stack that has none. Answers whether it was deleted.
 */
export const useDeleteStackEnvironment = (projectId: number | undefined) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toaster = useToast();
  const api = useClient<StackController>();

  return useAction<[stack: StackResource, env?: string], boolean>(
    {
      handler: async (_context, stack, env) => {
        if (projectId === undefined) return false;
        const environment = stack.environments.find((it) => it.env === env);
        const last = stack.environments.every((it) => it === environment);
        const label = stackLabel(stack.name, environment?.env);
        const confirmed = await dialog.confirm({
          title: tr("stacks.delete.confirm", { args: [label] }),
          description: [
            ...(environment ? [tr("stacks.delete.environment")] : []),
            ...(last ? [tr("stacks.delete.revisions")] : []),
            tr("stacks.delete.keepsRunning"),
          ].join(" "),
          confirmLabel: tr("stacks.delete"),
          cancelLabel: tr("stacks.cancel"),
          destructive: true,
        });
        if (!confirmed) return false;

        const params = { projectId, stackId: stack.id };
        if (environment) {
          await api.deleteStackEnvironment({
            params: { ...params, environmentId: environment.id },
          });
        }
        if (last) {
          await api.deleteStack({ params });
        }
        toaster.success(tr("stacks.deleted", { args: [label] }));
        return true;
      },
      invalidates: [["stacks", projectId]],
    },
    [api, dialog, toaster, tr, projectId],
  );
};
