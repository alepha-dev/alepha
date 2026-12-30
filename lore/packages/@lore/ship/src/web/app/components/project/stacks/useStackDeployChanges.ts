import { useI18n } from "alepha/react/i18n";

import { stackDeployPlan } from "./stackDeployPlan.ts";
import type { StackDeployRow } from "./stackDeployRow.ts";

/**
 * What a deploy changed, in words: "web, api changed, redis created".
 */
export const useStackDeployChanges = () => {
  const { tr } = useI18n();
  return (row: StackDeployRow): string | undefined => {
    const plan = stackDeployPlan(row.deploy);
    if (!plan) {
      return undefined;
    }
    const parts = [
      plan.created.length > 0
        ? tr("stacks.deploys.created", { args: [plan.created.join(", ")] })
        : undefined,
      plan.changed.length > 0
        ? tr("stacks.deploys.changed", { args: [plan.changed.join(", ")] })
        : undefined,
      plan.removed.length > 0
        ? tr("stacks.deploys.removed", { args: [plan.removed.join(", ")] })
        : undefined,
    ].filter((it) => it !== undefined);
    return parts.length > 0 ? parts.join(", ") : tr("stacks.deploys.unchanged");
  };
};
