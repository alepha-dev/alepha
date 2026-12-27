import { useDialog, useToast } from "@alepha/ui";
import { settleBulk } from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { DeployController } from "../../../../../api/controllers/DeployController.ts";
import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";

export interface UseUpgradeAppsOptions {
  /**
   * Whether a copy is eligible to be upgraded to `latest`.
   */
  isEligible: (row: AppInstanceResource) => boolean;
  /**
   * Called after upgrades have been queued so the table can refresh its
   * non-brief details (behind counts and eligibility).
   */
  onDone?: () => Promise<unknown> | void;
}

/**
 * Upgrade one or more deployed copies to their latest stored archive from the
 * Apps table (#Q5568), following the eligible-per-action bulk pattern used on
 * the Machines table (#Q5276) and `useDeleteApps`.
 *
 * The confirm lists every eligible copy (`app/env`) that will be deployed to
 * `latest` and names any selected copies skipped because they cannot be
 * upgraded. Every eligible copy is queued via `startDeploy({ tag: "latest" })`
 * through `settleBulk`; on partial or total failure, every server refusal
 * message is surfaced in an alert dialog rather than swallowed.
 */
export const useUpgradeApps = (options: UseUpgradeAppsOptions) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const toaster = useToast();
  const deployApi = useClient<DeployController>();

  const labelOf = (row: AppInstanceResource) => `${row.app}/${row.env}`;

  const upgradeAction = useAction<[selected: AppInstanceResource[]], boolean>(
    {
      handler: async (_context, selected) => {
        const fit = selected.filter((row) => options.isEligible(row));
        if (fit.length === 0) return false;
        const left = selected.filter((row) => !options.isEligible(row));

        const descriptionParts = [
          fit.length === 1
            ? tr("apps.upgrade.confirm.one", { args: [labelOf(fit[0])] })
            : tr("apps.upgrade.confirm.many", {
                args: [fit.map(labelOf).join(", ")],
              }),
          ...(left.length > 0
            ? [
                tr("apps.upgrade.confirm.leftOut", {
                  args: [left.map(labelOf).join(", ")],
                }),
              ]
            : []),
        ];

        const ok = await dialog.confirm({
          title:
            fit.length === 1
              ? tr("apps.upgrade.confirmTitle.one", {
                  args: [labelOf(fit[0])],
                })
              : tr("apps.upgrade.confirmTitle.many", {
                  args: [String(fit.length)],
                }),
          description: descriptionParts.join(" "),
          confirmLabel:
            fit.length === 1
              ? tr("apps.upgrade.confirmAction.one")
              : tr("apps.upgrade.confirmAction.many", {
                  args: [String(fit.length)],
                }),
          cancelLabel: tr("common.cancel"),
        });
        if (!ok) return false;

        const outcome = await settleBulk(
          fit.map((row) => row.id),
          (instanceId, options) => {
            const row = fit.find((it) => it.id === instanceId)!;
            return deployApi.startDeploy(
              {
                params: { projectId: row.projectId, instanceId: row.id },
                body: { tag: "latest" },
              },
              options,
            );
          },
        );

        await options.onDone?.();

        if (outcome.failed.length === 0) {
          toaster.success(
            outcome.done.length === 1
              ? tr("apps.upgrade.done.one", { args: [labelOf(fit[0])] })
              : tr("apps.upgrade.done.many", {
                  args: [String(outcome.done.length)],
                }),
          );
          return true;
        }

        const failureLines = outcome.failed.map((failure) => {
          const row = fit.find((it) => it.id === failure.id);
          const name = row ? labelOf(row) : failure.id;
          const reason =
            failure.error instanceof Error
              ? failure.error.message
              : String(failure.error);
          return `${name}: ${reason}`;
        });

        await dialog.alert({
          title:
            outcome.done.length > 0
              ? outcome.done.length === 1
                ? tr("apps.upgrade.partialTitle.one", {
                    args: [String(fit.length)],
                  })
                : tr("apps.upgrade.partialTitle.many", {
                    args: [String(outcome.done.length), String(fit.length)],
                  })
              : outcome.failed.length === 1
                ? tr("apps.upgrade.failedTitle.one")
                : tr("apps.upgrade.failedTitle.many", {
                    args: [String(outcome.failed.length)],
                  }),
          description: failureLines.join(" · "),
        });
        return true;
      },
    },
    [deployApi, dialog, toaster, tr, options.isEligible, options.onDone],
  );

  return {
    can: deployApi.startDeploy.can(),
    busy: upgradeAction.loading,
    upgrade: upgradeAction.run,
  };
};
