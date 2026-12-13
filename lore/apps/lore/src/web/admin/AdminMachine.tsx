import { Badge, Card, CardContent, TimeAgo } from "@alepha/ui";
import { AdminPage } from "@alepha/ui/admin";
import type { AdminMachineController } from "@lore/core/api";
import { useClient, useQuery } from "alepha/react";
import { useRouterState } from "alepha/react/router";
import type { ReactNode } from "react";

/**
 * One machine on the instance (#Q5091), as `getMachineAdmin` reads it:
 * what it is, where it is homed and lent, its Bay and the configuration
 * revision it runs. Read-only, and never a secret. Literal English, like
 * the rest of the Lore admin.
 */
export const AdminMachine = () => {
  const client = useClient<AdminMachineController>();
  const state = useRouterState();
  const id = String(state.params?.machineId ?? "");
  const query = useQuery(
    {
      enabled: Boolean(id),
      key: ["admin-machine", id],
      handler: () => client.getMachineAdmin({ params: { id } }),
    },
    [client, id],
  );
  const machine = query.data;
  if (!machine) {
    return <AdminPage>{null}</AdminPage>;
  }
  const rows: Array<[string, ReactNode]> = [
    ["Display name", machine.label],
    ["Home project", machine.homeProjectSlug ?? `#${machine.homeProjectId}`],
    [
      "Lent to",
      machine.projectIds
        .filter((it) => it !== machine.homeProjectId)
        .map((it) => `#${it}`)
        .join(", ") || undefined,
    ],
    ["Bay", machine.version],
    ["Installs", machine.targetVersion],
    [
      "Platform",
      machine.platform
        ? `${machine.platform}${machine.arch ? ` / ${machine.arch}` : ""}`
        : undefined,
    ],
    ["Public address", machine.publicIp],
    ["Modules", machine.modules.join(", ") || undefined],
    ["Ingress", machine.ingress],
    [
      "Configuration",
      machine.configRevision === undefined
        ? undefined
        : `revision ${machine.configRevision}, applied ${machine.configAckRevision ?? 0}`,
    ],
    ["Configuration error", machine.configError],
    [
      "Last seen",
      machine.lastSeenAt ? <TimeAgo value={machine.lastSeenAt} /> : undefined,
    ],
    ["Created", <TimeAgo key="created" value={machine.createdAt} />],
  ];
  return (
    <AdminPage>
      <div className="flex max-w-3xl flex-col gap-4">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold">{machine.slug}</h1>
          <Badge variant={machine.online ? "default" : "outline"}>
            {machine.online ? "Online" : "Offline"}
          </Badge>
        </div>
        <Card>
          <CardContent>
            <dl
              className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm"
              data-testid="admin-machine"
            >
              {rows
                .filter(([, value]) => value !== undefined && value !== "")
                .map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="min-w-0 break-words">{value}</dd>
                  </div>
                ))}
            </dl>
          </CardContent>
        </Card>
      </div>
    </AdminPage>
  );
};

export default AdminMachine;
