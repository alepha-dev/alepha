import { Card, CardContent, TimeAgo } from "@alepha/ui";
import { AccountPage } from "@alepha/ui/account";
import { useI18n } from "alepha/react/i18n";
import type { ReactNode } from "react";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import MachineModuleBadge from "./MachineModuleBadge.tsx";
import { useMachine } from "./useMachine.ts";

/**
 * A machine's Overview tab (#Q5091): what it is (Bay, platform, address,
 * modules), what it last reported of its system, its last gauges, and
 * whether it runs the configuration Lore holds for it.
 */
const MachineOverview = () => {
  const { tr } = useI18n<I18n, "en">();
  const { machine } = useMachine();
  if (!machine) {
    return null;
  }
  // Bay merges its host's own facts into the top level of the inventory.
  const host = machine.inventory as Record<string, any> | undefined;
  const last = machine.stats.at(-1);
  // Bay's doctor part (#Q5280); absent from an older Bay, which dims nothing.
  const checks = Array.isArray(host?.doctor?.checks)
    ? (host.doctor.checks as MachineDoctorCheck[])
    : undefined;
  const gauge = (key: string, unit = "%") => {
    const value = last?.gauges[key];
    return typeof value === "number"
      ? `${Math.round(value * 10) / 10}${unit}`
      : undefined;
  };
  const rows: Array<[string, ReactNode]> = [
    [tr("machine.overview.version"), machine.version],
    [
      tr("machine.overview.platform"),
      machine.platform
        ? `${machine.platform}${machine.arch ? ` / ${machine.arch}` : ""}`
        : undefined,
    ],
    [tr("machine.overview.address"), machine.publicIp],
    [
      tr("machine.overview.lastSeen"),
      machine.lastSeenAt ? <TimeAgo value={machine.lastSeenAt} /> : undefined,
    ],
    [
      tr("machine.overview.modules"),
      machine.modules.length ? (
        <span className="flex flex-wrap gap-1">
          {machine.modules.map((module) => (
            <MachineModuleBadge key={module} module={module} checks={checks} />
          ))}
          {machine.ingress && machine.ingress !== "none" && (
            <MachineModuleBadge
              module="ingress"
              mode={machine.ingress}
              checks={checks}
            />
          )}
        </span>
      ) : undefined,
    ],
    [tr("machine.overview.hostname"), host?.hostname],
    [tr("machine.overview.os"), host?.os],
    [
      tr("machine.overview.cpus"),
      typeof host?.cpus === "number" ? String(host.cpus) : undefined,
    ],
    [
      tr("machine.overview.config"),
      machine.configRevision === undefined
        ? undefined
        : machine.configAckRevision === machine.configRevision
          ? tr("machine.overview.config.applied", {
              args: [String(machine.configRevision)],
            })
          : tr("machine.overview.config.pending", {
              args: [
                String(machine.configRevision),
                String(machine.configAckRevision ?? 0),
              ],
            }),
    ],
  ];
  return (
    <AccountPage variant="form" className="max-w-5xl gap-4">
      {machine.configError && (
        <Card>
          <CardContent className="text-danger-text text-sm">
            {tr("machine.overview.configError", {
              args: [machine.configError],
            })}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardContent>
          <dl
            className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm"
            data-testid="machine-overview"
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
      <Card>
        <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {(
            [
              ["cpu", gauge("cpu.percent")],
              ["memory", gauge("memory.percent")],
              ["disk", gauge("disk.percent")],
              ["load", gauge("load.1", "")],
            ] as const
          ).map(([key, value]) => (
            <div key={key} className="flex flex-col gap-1">
              <span className="text-muted-foreground text-xs">
                {tr(`machine.chart.title.${key}`)}
              </span>
              <span className="text-lg font-semibold">{value ?? "–"}</span>
            </div>
          ))}
        </CardContent>
      </Card>
    </AccountPage>
  );
};

export default MachineOverview;
