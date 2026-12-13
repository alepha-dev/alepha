import { Badge } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { DataTable } from "@alepha/ui/table";
import { useQuery } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { MachineCommandResource } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's Commands tab (#Q5091): what was asked of it (deploys,
 * backups, upgrades, jobs), newest first, and what became of each, as the
 * machine acknowledged it.
 */
const MachineCommands = () => {
  const { tr, l } = useI18n<I18n, "en">();
  const { api, project, slug } = useMachine();
  const query = useQuery(
    {
      enabled: Boolean(project && slug),
      key: ["project-machine-commands", project?.id, slug],
      keepPreviousData: true,
      handler: async () =>
        project
          ? await api.listMachineCommands({
              params: { projectId: project.id, machine: slug },
              query: { limit: 200 },
            })
          : undefined,
    },
    [api, project?.id, slug],
  );
  return (
    <AccountPage variant="table">
      <DataTable<MachineCommandResource>
        className="min-h-0 flex-1"
        data={query.data?.items ?? []}
        query={{ data: query.data, loading: query.loading }}
        emptyState={{
          title: tr("machine.commands.empty"),
          description: tr("machine.commands.empty.description"),
        }}
        columns={{
          createdAt: {
            label: tr("machine.commands.col.when"),
            sortable: true,
            cell: (command) => (
              <span className="text-muted-foreground text-xs whitespace-nowrap">
                {l(command.createdAt, { date: "lll" })}
              </span>
            ),
          },
          kind: {
            label: tr("machine.commands.col.kind"),
            sortable: true,
            cell: (command) => (
              <span className="text-sm font-medium">{command.kind}</span>
            ),
          },
          status: {
            label: tr("machine.commands.col.status"),
            cell: (command) => (
              <span className="flex items-center gap-1.5">
                <Badge
                  variant={
                    command.status === "failed"
                      ? "destructive"
                      : command.status === "done"
                        ? "secondary"
                        : "outline"
                  }
                >
                  {command.status}
                </Badge>
                {command.step && (
                  <span className="text-muted-foreground text-xs">
                    {command.step}
                  </span>
                )}
              </span>
            ),
          },
          error: {
            label: tr("machine.commands.col.reason"),
            cell: (command) =>
              command.error ? (
                <span className="text-muted-foreground font-mono text-xs">
                  {command.error}
                </span>
              ) : null,
          },
        }}
      />
    </AccountPage>
  );
};

export default MachineCommands;
