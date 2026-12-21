import {
  Badge,
  cn,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { AlertTriangle } from "lucide-react";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";
import type { MachineAlertTarget } from "./machineAlertsPrompt.ts";
import { useMachineAlertsFix } from "./useMachineAlertsFix.tsx";

export interface MachineAlertsBadgeProps {
  machine: MachineAlertTarget;
  checks: MachineDoctorCheck[];
}

/**
 * Compact warning/danger badge on a Machines table row (#Q5674) surfacing
 * every active doctor check — including non-module checks such as `backups`,
 * `upgrade` and `core` — in a hover card so an owner knows at a glance why a
 * machine appears under Alerts. Its foot offers the fix actions: "Fix with
 * Lore" starts a new `@lore` session with the active alert lines (#Q5717),
 * Copy puts them on the clipboard, and Run hands them to an agent job on a
 * chosen Agent host and model (#Q5854).
 */
const MachineAlertsBadge = (props: MachineAlertsBadgeProps) => {
  const { tr } = useI18n();
  const { checks } = props;
  const fix = useMachineAlertsFix(props.machine, checks, "machine-alerts");
  if (checks.length === 0) {
    return null;
  }
  const hasFail = checks.some((it) => it.level === "fail");
  const tone = hasFail ? "danger" : "warning";
  const countLabel =
    checks.length === 1
      ? tr("machines.alerts.one")
      : tr("machines.alerts.many", { args: [String(checks.length)] });

  return (
    <>
      <HoverCard>
        <HoverCardTrigger
          render={
            <Badge
              variant="tint"
              tone={tone}
              tabIndex={0}
              className={cn(
                "h-5 cursor-default gap-1 px-1.5 tabular-nums",
                hasFail ? "text-danger-text" : "text-warning-text",
              )}
              aria-label={countLabel}
              data-testid="machine-alerts"
              data-severity={hasFail ? "fail" : "warn"}
            />
          }
        >
          <AlertTriangle className="size-3 shrink-0" aria-hidden />
          {checks.length}
        </HoverCardTrigger>
        <HoverCardContent
          className="w-80"
          data-testid="machine-alerts-popover"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 text-xs font-medium">
              <span>{tr("machines.alerts.title")}</span>
              <span className="text-muted-foreground">{countLabel}</span>
            </div>
            <ul
              className="flex flex-col gap-1.5"
              data-testid="machine-alerts-list"
            >
              {checks.map((check, index) => (
                <li
                  key={`${check.module}/${check.check}/${index}`}
                  className="flex items-start gap-2 text-xs"
                  data-testid="machine-alert-item"
                >
                  <Badge
                    variant="tint"
                    tone={check.level === "fail" ? "danger" : "warning"}
                    className={cn(
                      "shrink-0",
                      check.level === "fail"
                        ? "text-danger-text"
                        : "text-warning-text",
                    )}
                  >
                    {check.module}
                  </Badge>
                  <div className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "me-1.5 font-medium",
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
                    <span className="text-foreground break-words">
                      {check.line}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            <div className="border-border flex justify-end border-t pt-2">
              {fix.actions}
            </div>
          </div>
        </HoverCardContent>
      </HoverCard>
      {/* React bubbles the portalled dialog's clicks and keys up the tree:
          kept from the table row, which would open the machine's page. */}
      {fix.dialog && (
        <span
          role="presentation"
          className="contents"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {fix.dialog}
        </span>
      )}
    </>
  );
};

export default MachineAlertsBadge;
