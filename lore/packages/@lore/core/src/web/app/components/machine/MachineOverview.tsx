import { Badge, Card, CardContent, cn, TimeAgo } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";
import MachineModuleBadge from "./MachineModuleBadge.tsx";
import MachineSystemLogo from "./MachineSystemLogo.tsx";
import { useMachine } from "./useMachine.ts";
import { useMachineAlertsFix } from "./useMachineAlertsFix.tsx";

/**
 * A machine's Overview tab (#Q5091): what it is (Bay, platform, address,
 * modules), what it last reported of its system, its last gauges, and
 * whether it runs the configuration Lore holds for it.
 */
const MachineOverview = () => {
  const { tr } = useI18n();
  const { machine } = useMachine();
  // Bay merges its host's own facts into the top level of the inventory.
  const host = machine?.inventory as Record<string, any> | undefined;
  // Bay's doctor part (#Q5280); absent from an older Bay, which dims nothing.
  const checks = Array.isArray(host?.doctor?.checks)
    ? (host.doctor.checks as MachineDoctorCheck[])
    : undefined;
  // Fix with Lore, Copy and Run (#Q5717, #Q5854), in the card's menu (#Q6847).
  const fix = useMachineAlertsFix(
    { slug: machine?.slug ?? "", label: machine?.label },
    checks ?? [],
    "machine-overview",
  );
  if (!machine) {
    return null;
  }
  const last = machine.stats.at(-1);
  const gauge = (key: string, unit = "%") => {
    const value = last?.gauges[key];
    return typeof value === "number"
      ? `${Math.round(value * 10) / 10}${unit}`
      : undefined;
  };
  const os = typeof host?.os === "string" ? host.os.trim() : "";
  // Beside the system's name, or the platform's until an inventory names it.
  const withLogo = (text: string) => (
    <span className="inline-flex items-center gap-1.5">
      <MachineSystemLogo os={os} platform={machine.platform} decorative />
      {text}
    </span>
  );
  const platform = machine.platform
    ? `${machine.platform}${machine.arch ? ` / ${machine.arch}` : ""}`
    : undefined;
  const rows: Array<[string, ReactNode]> = [
    [tr("machine.overview.version"), machine.version],
    [
      tr("machine.overview.platform"),
      platform && !os ? withLogo(platform) : platform,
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
    [tr("machine.overview.os"), os ? withLogo(os) : undefined],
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
  const hasFailCheck = Boolean(checks?.some((it) => it.level === "fail"));
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 md:p-6">
      {machine.configError && (
        <Card>
          <CardContent className="text-danger-text text-sm">
            {tr("machine.overview.configError", {
              args: [machine.configError],
            })}
          </CardContent>
        </Card>
      )}
      {checks && checks.length > 0 && (
        <Card
          className={cn(
            hasFailCheck ? "border-danger/40" : "border-warning/40",
          )}
          data-testid="machine-overview-alerts"
        >
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
                <AlertTriangle
                  className={cn(
                    "size-4 shrink-0",
                    hasFailCheck ? "text-danger-text" : "text-warning-text",
                  )}
                  aria-hidden
                />
                <span>{tr("machines.alerts.title")}</span>
                <Badge
                  variant="tint"
                  tone={hasFailCheck ? "danger" : "warning"}
                  className={cn(
                    "tabular-nums",
                    hasFailCheck ? "text-danger-text" : "text-warning-text",
                  )}
                >
                  {checks.length}
                </Badge>
              </div>
              {fix.menu}
            </div>
            {/* One grid for the whole list, each row a subgrid: the module, the
                level and the message line up from one alert to the next. */}
            <ul
              className="grid grid-cols-[max-content_max-content_minmax(0,1fr)] gap-x-2 gap-y-2 text-sm"
              data-testid="machine-overview-alerts-list"
            >
              {checks.map((check, index) => (
                <li
                  key={`${check.module}/${check.check}/${index}`}
                  className="col-span-full grid grid-cols-subgrid items-baseline"
                  data-testid="machine-overview-alert"
                >
                  <Badge
                    variant="tint"
                    tone={check.level === "fail" ? "danger" : "warning"}
                    className={cn(
                      "justify-self-start",
                      check.level === "fail"
                        ? "text-danger-text"
                        : "text-warning-text",
                    )}
                  >
                    {check.module}
                  </Badge>
                  <span
                    className={cn(
                      "text-xs font-medium",
                      check.level === "fail"
                        ? "text-danger-text"
                        : "text-warning-text",
                    )}
                  >
                    {tr(
                      check.level === "fail"
                        ? "machines.alerts.level.fail"
                        : "machines.alerts.level.warn",
                    )}
                  </span>
                  <span className="min-w-0 break-words">{check.line}</span>
                </li>
              ))}
            </ul>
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
      {fix.dialog}
    </div>
  );
};

export default MachineOverview;
