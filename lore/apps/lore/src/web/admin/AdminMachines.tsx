import { Badge, cn, textLinkUnderlineClassName, TimeAgo } from "@alepha/ui";
import { AdminPage } from "@alepha/ui/admin";
import {
  DataTable,
  type DataTableFilterFields,
  type DataTableFilterValues,
} from "@alepha/ui/table";
import type { AdminMachineController } from "@lore/core/api";
import type { MachineResource } from "@lore/core/schemas";
import { MachineModuleBadge } from "@lore/core/web";
import { useClient } from "alepha/react";
import { Link } from "alepha/react/router";
import { useCallback } from "react";

/**
 * Every machine on the instance (#Q5091), the TypeScript Bay, mounted into
 * the shared admin shell by `LoreAdminRouter` beside Hosts: its home
 * project, whether it is connected, which Bay it runs and the projects it
 * is lent to. Read-only: a machine is managed from its home project.
 * Literal English, like the rest of the Lore admin.
 */
export const AdminMachines = () => {
  const client = useClient<AdminMachineController>();
  const filterFields = {
    search: {
      preset: "search",
      placeholder: "Search machines…",
      control: {
        inputProps: { "aria-label": "Search machines by slug or name" },
      },
    },
  } satisfies DataTableFilterFields;
  const fetcher = useCallback(
    async (params: {
      page: number;
      size: number;
      sort?: string;
      filters?: DataTableFilterValues<typeof filterFields>;
    }) =>
      client.findMachines({
        query: {
          page: params.page,
          size: params.size,
          sort: params.sort,
          search: params.filters?.search || undefined,
        },
      }),
    [client],
  );
  return (
    <AdminPage>
      <DataTable<MachineResource, typeof filterFields>
        className="min-h-0 flex-1"
        persistenceKey="lore.admin.machines"
        fetch={fetcher}
        filters={{ fields: filterFields }}
        emptyState={{
          title: "No machine yet",
          description:
            "A project enrols one from Settings > Machines, with the install command it shows once.",
        }}
        columns={{
          slug: {
            label: "Machine",
            sortable: true,
            mobile: "title",
            cell: (machine) => (
              <span className="flex items-center gap-2">
                <Link
                  href={`/admin/machines/${machine.id}`}
                  className={cn(
                    textLinkUnderlineClassName,
                    "hover:text-foreground font-medium",
                  )}
                >
                  {machine.slug}
                </Link>
                {/* Its Display name, beside the slug (#Q5269). */}
                {machine.label && (
                  <span
                    className="text-muted-foreground truncate text-sm"
                    data-testid="machine-label"
                  >
                    {machine.label}
                  </span>
                )}
              </span>
            ),
          },
          homeProjectSlug: {
            label: "Home project",
            cell: (machine) => (
              <span className="text-sm">
                {machine.homeProjectSlug ?? `#${machine.homeProjectId}`}
              </span>
            ),
          },
          online: {
            label: "State",
            mobile: "badge",
            cell: (machine) => (
              <Badge variant={machine.online ? "default" : "outline"}>
                {machine.online
                  ? "Online"
                  : machine.enrolled
                    ? "Offline"
                    : "Waiting for enrolment"}
              </Badge>
            ),
          },
          version: {
            label: "Bay",
            cell: (machine) => (
              <span className="text-muted-foreground font-mono text-xs">
                {machine.version ?? "–"}
              </span>
            ),
          },
          modules: {
            label: "Modules",
            mobile: "badge",
            cell: (machine) => (
              <span className="flex flex-wrap gap-1">
                {machine.modules.map((module) => (
                  <MachineModuleBadge key={module} module={module} />
                ))}
                {machine.ingress && machine.ingress !== "none" && (
                  <MachineModuleBadge module="ingress" mode={machine.ingress} />
                )}
              </span>
            ),
          },
          projectIds: {
            label: "Lent to",
            cell: (machine) => (
              <span className="text-muted-foreground text-xs">
                {machine.projectIds.filter((id) => id !== machine.homeProjectId)
                  .length || "–"}
              </span>
            ),
          },
          lastSeenAt: {
            label: "Last seen",
            sortable: true,
            cell: (machine) =>
              machine.lastSeenAt ? (
                <TimeAgo
                  value={machine.lastSeenAt}
                  className="text-muted-foreground text-xs"
                />
              ) : null,
          },
        }}
      />
    </AdminPage>
  );
};

export default AdminMachines;
