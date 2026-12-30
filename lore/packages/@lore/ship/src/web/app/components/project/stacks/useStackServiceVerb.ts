import { useDialog, useToast } from "@alepha/ui";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { StackDeployController } from "../../../../../api/controllers/StackDeployController.ts";
import type { StackTarget } from "./stackTarget.ts";

export type StackServiceVerb = "restart" | "stop" | "start";

/**
 * Restarts, stops or starts one service. Stop asks first: it is durable on
 * the machine, across its reboots.
 */
export const useStackServiceVerb = (target: StackTarget) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toaster = useToast();
  const api = useClient<StackDeployController>();
  return useAction<[service: string, verb: StackServiceVerb], boolean>(
    {
      handler: async (_ctx, service, verb) => {
        if (verb === "stop") {
          const confirmed = await dialog.confirm({
            title: tr("stacks.services.stop.confirm.title", {
              args: [service],
            }),
            description: tr("stacks.services.stop.confirm.description"),
            confirmLabel: tr("stacks.services.stop"),
            destructive: true,
          });
          if (!confirmed) {
            return false;
          }
        }
        await api.stackServiceAction({
          params: { ...target, service, verb },
        });
        toaster.success(
          tr("stacks.services.queued", {
            args: [tr(STACK_VERB_LABELS[verb]), service],
          }),
        );
        return true;
      },
      invalidates: [["stack-services", target.projectId, target.environmentId]],
    },
    [api, dialog, toaster, tr, target],
  );
};

/**
 * The label of each verb, spelled out so every key is one the i18n check can
 * see.
 */
export const STACK_VERB_LABELS = {
  restart: "stacks.services.restart",
  stop: "stacks.services.stop",
  start: "stacks.services.start",
} as const;
