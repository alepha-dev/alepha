import { useRank } from "@lore/core/web";
import { useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useMemo } from "react";

import type { BackupController } from "../../../../../api/controllers/BackupController.ts";
import BackupPanel, { type BackupSource } from "../../backup/BackupPanel.tsx";
import type { StackTarget } from "./stackTarget.ts";
import { useStackBackups } from "./useStackBackups.ts";

export interface StackServiceBackupsProps {
  target: StackTarget;
  service: string;
}

/**
 * One service's backups (#Q5486), as its machine last reported them: the last
 * dump, its policy, its restore tests, its events, and every verb Bay offers
 * on them.
 */
const StackServiceBackups = (props: StackServiceBackupsProps) => {
  const { tr, l } = useI18n();
  const { can } = useRank();
  const api = useClient<BackupController>();

  const { data, loading, error, refetch } = useStackBackups(props.target);

  const source = useMemo<BackupSource | undefined>(() => {
    if (
      !data?.host ||
      (data.status !== "reported" && data.status !== "not-reported")
    ) {
      return undefined;
    }
    const host = data.host;
    const entry = data.services.find((it) => it.service === props.service);
    if (!entry) {
      return undefined;
    }
    return {
      appLabel: entry.machineApp,
      title: entry.service,
      description: tr("stacks.backups.serviceDescription"),
      kindBadge: entry.hookKind,
      canRestoreDryRun: false,
      backup: entry.instance?.backup,
      notice: entry.instance
        ? undefined
        : data.reportedAt
          ? tr("backup.status.notListed", {
              args: [
                l(data.reportedAt, { date: "fromNow" }),
                data.env ? `${entry.machineApp}/${data.env}` : entry.machineApp,
              ],
            })
          : tr("backup.status.noInventory"),
      events: entry.events,
      online: host.online,
      deployAllowed: host.deployAllowed,
      canManage: can("deploy:manage"),
      canRestoreFrom: false,
      canEditPolicy: false,
      send: (body) =>
        api.sendStackBackupCommand({
          params: { ...props.target, service: entry.service },
          body,
        }),
      poll: (commandId) =>
        api.getStackBackupCommand({
          params: { ...props.target, service: entry.service, commandId },
        }),
      result: async (commandId) => {
        try {
          const file = await api.getStackBackupCommandResult({
            params: { ...props.target, service: entry.service, commandId },
          });
          return JSON.parse(await (file as unknown as Blob).text());
        } catch {
          // 404 until the machine uploads.
          return undefined;
        }
      },
      reload: () => void refetch(),
    };
  }, [
    api,
    can,
    data,
    l,
    props.service,
    props.target.environmentId,
    props.target.projectId,
    props.target.stackId,
    refetch,
    tr,
  ]);

  return (
    <div className="border-t p-4" data-testid="stack-service-backups">
      {source ? (
        <BackupPanel source={source} />
      ) : (
        <p className="text-muted-foreground">
          {loading && !data
            ? tr("backup.loading")
            : error || !data
              ? tr("backup.error")
              : data.status === "reported"
                ? tr("stacks.backups.empty")
                : tr(STATUS_TEXT[data.status])}
        </p>
      )}
    </div>
  );
};

export default StackServiceBackups;

const STATUS_TEXT = {
  "no-host": "backup.status.noHost",
  "not-lent": "backup.status.notLent",
  "not-deployed": "backup.status.notDeployed",
  "not-reported": "backup.status.notReported",
} as const;
