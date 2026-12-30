import { Button, SecretReveal, useDialog, useToast } from "@alepha/ui";
import { SettingsDangerSection, SettingsRow } from "@alepha/ui/settings";
import { useAction, useInject, useQueryClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useState } from "react";

import type { MachineDetail } from "../../../../api/schemas/machineResourceSchema.ts";
import { PublicUrl } from "../../services/PublicUrl.ts";
import { useRank } from "../shared/useRank.ts";
import { MachineUpgradeState } from "./machineUpgradeState.ts";
import { useMachine } from "./useMachine.ts";

export interface MachineDangerSectionProps {
  machine: MachineDetail;
}

/** The script a new enrolment token is run with, as Settings > Machines. */
const INSTALL_URL = "https://alepha.dev/bay/install.sh";

/**
 * What cannot be taken back on a machine (#Q5299), where Settings >
 * Machines offers it too: upgrade its Bay to the one this Lore installs, mint
 * a new enrolment token (the bearer it holds is retired), and delete it.
 * Each asks the home project's rank, through the API's `can`.
 */
const MachineDangerSection = (props: MachineDangerSectionProps) => {
  const publicUrl = useInject(PublicUrl);
  const { tr } = useI18n();
  const { can } = useRank();
  const toaster = useToast();
  const dialog = useDialog();
  const queryClient = useQueryClient();
  const router = useRouter();
  const {
    api,
    project,
    refetch,
    upgrading,
    activeUpgrade,
    trackUpgrade,
    markPendingUpgradeCancelled,
    clearPendingUpgradeCancelled,
  } = useMachine();
  const [install, setInstall] = useState<string | undefined>();

  const upgrade = useAction<[], void>(
    {
      handler: async () => {
        if (!project || upgrading) return;
        const queued = await api.upgradeMachine({
          params: { projectId: project.id, machine: props.machine.id },
          body: {},
        });
        trackUpgrade(props.machine, queued);
        await refetch();
        toaster.success(
          tr(
            queued.pending
              ? "machines.toast.upgradePending"
              : "machines.toast.upgrading",
            {
              args: [props.machine.slug, queued.version ?? ""],
            },
          ),
        );
      },
    },
    [
      api,
      project,
      props.machine,
      refetch,
      toaster,
      tr,
      trackUpgrade,
      upgrading,
    ],
  );

  const cancelUpgrade = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        markPendingUpgradeCancelled(props.machine.id);
        try {
          await api.upgradeMachine({
            params: { projectId: project.id, machine: props.machine.id },
            body: { cancel: true },
          });
        } catch (error) {
          clearPendingUpgradeCancelled(props.machine.id);
          throw error;
        }
        queryClient.invalidate(["project-machines", project.id]);
        await refetch();
        toaster.success(
          tr("machines.toast.upgradeCancelled", {
            args: [props.machine.slug],
          }),
        );
      },
    },
    [
      api,
      clearPendingUpgradeCancelled,
      markPendingUpgradeCancelled,
      project,
      props.machine,
      queryClient,
      refetch,
      toaster,
      tr,
    ],
  );

  const reenrol = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const ok = await dialog.confirm({
          title: tr("machines.reenrol.title", { args: [props.machine.slug] }),
          description: tr("machines.reenrol.description"),
          confirmLabel: tr("machines.reenrol.confirm"),
          destructive: true,
        });
        if (!ok) return;
        const minted = await api.reenrolMachine({
          params: { projectId: project.id, machine: props.machine.id },
        });
        setInstall(
          `curl -sSL ${INSTALL_URL} | sudo LORE_URL=${publicUrl.origin()} LORE_TOKEN=${minted.enrolmentToken} sh`,
        );
        await refetch();
      },
    },
    [api, project, props.machine, dialog, refetch, tr],
  );

  const remove = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const ok = await dialog.confirm({
          title: tr("machines.delete.title", { args: [props.machine.slug] }),
          description: tr("machines.delete.description"),
          confirmLabel: tr("machines.delete.confirm"),
          destructive: true,
        });
        if (!ok) return;
        await api.deleteMachine({
          params: { projectId: project.id, machine: props.machine.id },
        });
        queryClient.invalidate(["project-machines", project.id]);
        toaster.success(tr("machines.toast.deleted"));
        await router.push("projectSettingsMachines", {
          params: { projectSlug: project.slug },
        });
      },
    },
    [api, project, props.machine, dialog, queryClient, router, toaster, tr],
  );

  const detach = useAction<[], void>(
    {
      handler: async () => {
        if (!project) return;
        const ok = await dialog.confirm({
          title: tr("machines.detach.title", { args: [props.machine.slug] }),
          description: tr("machines.detach.description", {
            args: [
              props.machine.homeProjectSlug ??
                `#${props.machine.homeProjectId}`,
            ],
          }),
          confirmLabel: tr("machines.detach.confirm"),
          destructive: true,
        });
        if (!ok) return;
        await api.unlendMachine({
          params: {
            projectId: project.id,
            machine: props.machine.id,
            otherProjectId: project.id,
          },
        });
        queryClient.invalidate(["project-machines", project.id]);
        toaster.success(tr("machines.toast.detached"));
        await router.push("projectSettingsMachines", {
          params: { projectSlug: project.slug },
        });
      },
    },
    [api, project, props.machine, dialog, queryClient, router, toaster, tr],
  );

  const busy =
    upgrade.loading ||
    cancelUpgrade.loading ||
    reenrol.loading ||
    remove.loading ||
    detach.loading;
  return (
    <div className="flex flex-col gap-4">
      {install && (
        <SecretReveal
          secret={install}
          title={tr("machines.install.title")}
          copyLabel={tr("machines.install.copy")}
          doneLabel={tr("machines.install.done")}
          copiedMessage={tr("machines.toast.copied")}
          onDismiss={() => setInstall(undefined)}
        />
      )}
      <SettingsDangerSection id="danger">
        {props.machine.home ? (
          <>
            <SettingsRow
              label={tr("machine.settings.upgrade")}
              description={
                props.machine.pendingUpgradeVersion
                  ? tr(
                      props.machine.pendingUpgradeAuto
                        ? "machines.state.upgradeAutoPendingTooltip"
                        : "machine.settings.upgrade.pending",
                      {
                        args: [props.machine.pendingUpgradeVersion],
                      },
                    )
                  : upgrading
                    ? tr("machine.settings.upgrade.upgrading", {
                        args: [
                          activeUpgrade?.targetVersion ??
                            props.machine.targetVersion ??
                            "?",
                        ],
                      })
                    : props.machine.upgradable
                      ? tr("machine.settings.upgrade.description", {
                          args: [
                            props.machine.version ?? "?",
                            props.machine.targetVersion ?? "?",
                          ],
                        })
                      : tr("machine.settings.upgrade.current")
              }
            >
              <div className="flex flex-wrap justify-end gap-2">
                {props.machine.pendingUpgradeVersion && (
                  <Button
                    type="button"
                    variant="outlined"
                    loading={cancelUpgrade.loading}
                    disabled={!props.machine.can.update || busy}
                    onClick={() => void cancelUpgrade.run()}
                    data-testid="machine-upgrade-cancel"
                  >
                    {tr("machines.action.cancelUpgrade")}
                  </Button>
                )}
                {(!props.machine.pendingUpgradeVersion ||
                  MachineUpgradeState.offered(props.machine)) && (
                  <Button
                    type="button"
                    variant="outlined"
                    loading={upgrade.loading || upgrading}
                    disabled={
                      !props.machine.can.update ||
                      !props.machine.upgradable ||
                      upgrading ||
                      busy
                    }
                    onClick={() => void upgrade.run()}
                    data-testid="machine-upgrade"
                  >
                    {tr("machines.action.upgrade", {
                      args: [props.machine.targetVersion ?? ""],
                    })}
                  </Button>
                )}
              </div>
            </SettingsRow>
            <SettingsRow
              label={tr("machines.action.reenrol")}
              description={tr("machines.reenrol.description")}
            >
              <Button
                type="button"
                intent="danger"
                variant="outlined"
                loading={reenrol.loading}
                disabled={!props.machine.can.update || busy}
                onClick={() => void reenrol.run()}
                data-testid="machine-reenrol"
              >
                {tr("machines.action.reenrol")}
              </Button>
            </SettingsRow>
            <SettingsRow
              label={tr("machine.settings.delete")}
              description={tr("machines.delete.description")}
            >
              <Button
                type="button"
                intent="danger"
                loading={remove.loading}
                disabled={!props.machine.can.delete || busy}
                onClick={() => void remove.run()}
                data-testid="machine-delete"
              >
                {tr("machines.action.delete")}
              </Button>
            </SettingsRow>
          </>
        ) : (
          <SettingsRow
            label={tr("machine.settings.detach")}
            description={tr("machines.detach.description", {
              args: [
                props.machine.homeProjectSlug ??
                  `#${props.machine.homeProjectId}`,
              ],
            })}
          >
            <Button
              type="button"
              intent="danger"
              loading={detach.loading}
              disabled={!can("machine:lend") || busy}
              onClick={() => void detach.run()}
              data-testid="machine-detach"
            >
              {tr("machines.action.detach")}
            </Button>
          </SettingsRow>
        )}
      </SettingsDangerSection>
    </div>
  );
};

export default MachineDangerSection;
