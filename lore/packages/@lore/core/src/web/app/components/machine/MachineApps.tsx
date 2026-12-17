import { Badge } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { DataTable, type RowActionEntry } from "@alepha/ui/table";
import { useI18n } from "alepha/react/i18n";
import { Layers } from "lucide-react";

import type { I18n } from "../../services/I18n.ts";
import ReplicaBadges, { type ReplicaHealth } from "./ReplicaBadges.tsx";
import { inventoryPart, useMachine } from "./useMachine.ts";
import { useMachineAppScale } from "./useMachineAppScale.ts";

/**
 * One app or stack service, as the machine's `apps` inventory lists it.
 */
export interface MachineAppRow {
  key: string;
  name: string;
  env: string;
  stack?: string;
  service?: string;
  state?: string;
  release?: string;
  runtime?: string;
  domains?: string[];
  /** Each replica of an app running several, serving or not. */
  replicas?: ReplicaHealth[];
  /**
   * How many replicas it runs: absent on what has none to scale, a static
   * site or a service Compose runs.
   */
  replicaCount?: number;
}

/** An inventory row's replicas, or none from a Bay that reports none. */
const replicasOf = (value: unknown): ReplicaHealth[] | undefined =>
  Array.isArray(value)
    ? value
        .filter((r) => typeof r?.index === "number")
        .map((r) => ({
          index: r.index,
          healthy: r.healthy === true,
          restarts: typeof r.restarts === "number" ? r.restarts : 0,
        }))
    : undefined;

/**
 * A machine's Apps tab (#Q5091): every app and stack service it runs, as
 * its last inventory reported them, whichever project deployed them.
 */
const MachineApps = () => {
  const { tr } = useI18n<I18n, "en">();
  const { machine, loading } = useMachine();
  const { scale, scaling } = useMachineAppScale();
  const canScale = machine?.can.update === true;
  // Scale, on what has replicas to change (not a static site, nor a service
  // Compose runs), for a member who may change the machine.
  const rowActions = (app: MachineAppRow): RowActionEntry<MachineAppRow>[] =>
    canScale && app.replicaCount !== undefined
      ? [
          {
            icon: Layers,
            label: tr("machine.apps.scale"),
            disabled: () => scale.loading || scaling,
            onClick: () => void scale.run(app),
          },
        ]
      : [];
  const list = inventoryPart(machine, "apps")?.list;
  const items: MachineAppRow[] = Array.isArray(list)
    ? list.map((it: Record<string, any>) => ({
        key: String(it.key ?? `${it.name}/${it.env}`),
        name: String(it.name ?? ""),
        env: String(it.env ?? ""),
        ...(it.stack ? { stack: String(it.stack) } : {}),
        ...(it.service ? { service: String(it.service) } : {}),
        ...(typeof it.state === "string" ? { state: it.state } : {}),
        ...(typeof it.release === "string" ? { release: it.release } : {}),
        ...(typeof it.runtime === "string" ? { runtime: it.runtime } : {}),
        ...(Array.isArray(it.domains) ? { domains: it.domains } : {}),
        ...(typeof it.replicaCount === "number"
          ? { replicaCount: it.replicaCount }
          : {}),
        ...(replicasOf(it.replicas)
          ? { replicas: replicasOf(it.replicas) }
          : {}),
      }))
    : [];
  return (
    <AccountPage variant="table">
      <DataTable<MachineAppRow>
        className="min-h-0 flex-1"
        data={items}
        query={{ data: machine, loading }}
        rowActions={rowActions}
        rowActionsDisplay="inline"
        emptyState={{
          title: tr("machine.apps.empty"),
          description: tr("machine.apps.empty.description"),
        }}
        columns={{
          name: {
            label: tr("machine.apps.col.app"),
            mobile: "title",
            cell: (app) => (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium">
                  {app.stack ? `${app.stack}.${app.service}` : app.name}
                </span>
                <span className="text-muted-foreground text-xs">{app.env}</span>
              </span>
            ),
          },
          state: {
            label: tr("machine.apps.col.state"),
            mobile: "badge",
            cell: (app) => (
              <span className="flex flex-col items-start gap-1">
                <Badge
                  variant={
                    app.state === "running" || app.state === "serving"
                      ? "secondary"
                      : "outline"
                  }
                >
                  {app.state ?? "-"}
                </Badge>
                <ReplicaBadges replicas={app.replicas} />
              </span>
            ),
          },
          release: {
            label: tr("machine.apps.col.release"),
            cell: (app) => (
              <span className="text-muted-foreground font-mono text-xs">
                {[app.runtime, app.release?.slice(0, 12)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            ),
          },
          domains: {
            label: tr("machine.apps.col.domains"),
            cell: (app) => (
              <span className="text-muted-foreground truncate text-xs">
                {(app.domains ?? []).join(", ")}
              </span>
            ),
          },
        }}
      />
    </AccountPage>
  );
};

export default MachineApps;
