import { Card, CardContent } from "@alepha/ui";
import { useRank } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useMemo } from "react";

import type { BackupController } from "../../../../../api/controllers/BackupController.ts";
import BackupPanel, { type BackupSource } from "../../backup/BackupPanel.tsx";
import type { StackTarget } from "./stackTarget.ts";

export interface StackBackupsTabProps {
  target: StackTarget;
}

/**
 * A stack environment's Compose service backups (#Q5486), as its Bay machine
 * last reported them: one {@link BackupPanel} per service with a backup hook,
 * showing the last dump, age, policy, restore test (`lastVerify`), events, and
 * backup verbs.
 */
const StackBackupsTab = (props: StackBackupsTabProps) => {
  const { tr, l } = useI18n();
  const { can } = useRank();
  const api = useClient<BackupController>();

  const { data, loading, error, refetch } = useQuery(
    {
      key: [
        "stack-backups",
        props.target.projectId,
        props.target.stackId,
        props.target.environmentId,
      ],
      keepPreviousData: true,
      handler: async () => await api.getStackBackups({ params: props.target }),
      onError: () => {},
    },
    [props.target.projectId, props.target.stackId, props.target.environmentId],
  );

  const sources = useMemo<
    Array<{ service: string; source: BackupSource }>
  >(() => {
    if (
      !data?.host ||
      (data.status !== "reported" && data.status !== "not-reported")
    ) {
      return [];
    }
    const host = data.host;
    return data.services.map((entry) => ({
      service: entry.service,
      source: {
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
                  data.env
                    ? `${entry.machineApp}/${data.env}`
                    : entry.machineApp,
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
      },
    }));
  }, [
    api,
    can,
    data,
    l,
    props.target.environmentId,
    props.target.projectId,
    props.target.stackId,
    refetch,
    tr,
  ]);

  if (loading && !data) {
    return (
      <div data-testid="stack-backups">
        <Card>
          <CardContent className="text-muted-foreground text-sm">
            {tr("backup.loading")}
          </CardContent>
        </Card>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div data-testid="stack-backups">
        <Card>
          <CardContent className="text-muted-foreground text-sm">
            {tr("backup.error")}
          </CardContent>
        </Card>
      </div>
    );
  }

  if (
    !data.host ||
    (data.status !== "reported" && data.status !== "not-reported")
  ) {
    return (
      <div data-testid="stack-backups">
        <Card>
          <CardContent className="text-muted-foreground text-sm">
            {tr(STATUS_TEXT[data.status])}
          </CardContent>
        </Card>
      </div>
    );
  }

  if (sources.length === 0) {
    return (
      <div data-testid="stack-backups">
        <Card>
          <CardContent className="text-muted-foreground text-sm">
            {tr(
              data.status === "not-reported"
                ? STATUS_TEXT["not-reported"]
                : "stacks.backups.empty",
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="stack-backups">
      {sources.map(({ service, source }) => (
        <div key={service} data-testid={`stack-backup-service-${service}`}>
          <BackupPanel source={source} />
        </div>
      ))}
    </div>
  );
};

export default StackBackupsTab;

const STATUS_TEXT = {
  "no-host": "backup.status.noHost",
  "not-lent": "backup.status.notLent",
  "not-deployed": "backup.status.notDeployed",
  "not-reported": "backup.status.notReported",
  reported: "backup.status.notReported",
} as const;
