import {
  Badge,
  Button,
  cn,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@alepha/ui";
import { useAlepha, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { AlertTriangle, Sparkles } from "lucide-react";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";
import { assistantAskAtom } from "../../atoms/assistantAskAtom.ts";
import {
  formatMachineAlertsPrompt,
  type MachineAlertTarget,
} from "./machineAlertsPrompt.ts";

export interface MachineAlertsBadgeProps {
  machine: MachineAlertTarget;
  checks: MachineDoctorCheck[];
}

/**
 * Compact warning/danger badge on a Machines table row (#Q5674) surfacing
 * every active doctor check — including non-module checks such as `backups`,
 * `upgrade` and `core` — in a hover card so an owner knows at a glance why a
 * machine appears under Alerts. When Agents are enabled, offers "Fix with Lore"
 * to start a new `@lore` session with the active alert lines (#Q5717).
 */
const MachineAlertsBadge = (props: MachineAlertsBadgeProps) => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const [ask] = useStore(assistantAskAtom);
  const { checks } = props;
  if (checks.length === 0) {
    return null;
  }
  const hasFail = checks.some((it) => it.level === "fail");
  const tone = hasFail ? "danger" : "warning";
  const countLabel =
    checks.length === 1
      ? tr("machines.alerts.one")
      : tr("machines.alerts.many", { args: [String(checks.length)] });

  const fixWithLore = () => {
    const current = alepha.store.get(assistantAskAtom);
    alepha.store.set(assistantAskAtom, {
      ...current,
      request: {
        id: crypto.randomUUID(),
        message: formatMachineAlertsPrompt(props.machine, checks, tr),
      },
    });
  };

  return (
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
          {ask.available && (
            <div className="border-border flex justify-end border-t pt-2">
              <Button
                type="button"
                size="sm"
                variant="outlined"
                title={tr("machines.alerts.fixWithLore.hint")}
                disabled={ask.busy === true}
                data-testid="machine-alerts-fix-with-lore"
                onClick={(event) => {
                  event.stopPropagation();
                  fixWithLore();
                }}
              >
                <Sparkles className="size-3.5" aria-hidden />
                {tr("machines.alerts.fixWithLore")}
              </Button>
            </div>
          )}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
};

export default MachineAlertsBadge;
