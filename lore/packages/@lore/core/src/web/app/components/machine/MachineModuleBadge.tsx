import { Badge, cn, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Bot, Box, ChartLine, Cloud, Lock, Puzzle } from "lucide-react";
import type { ComponentType } from "react";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";

export interface MachineModuleBadgeProps {
  /** A Bay module, or `ingress` with {@link mode}. */
  module: string;
  /** The ingress mode, for `module="ingress"`. */
  mode?: "caddy" | "cloudflare";
  /**
   * The machine's doctor checks, warn and fail only; undefined when its Bay
   * sends no doctor part, which then dims nothing.
   */
  checks?: MachineDoctorCheck[];
  /**
   * Compact icon-only chip for dense table cells (#Q5525): renders only the
   * coloured icon and names the module above its health status in the tooltip.
   */
  compact?: boolean;
}

/**
 * One module of a machine, tinted warning or danger with the doctor's line as
 * its tooltip while a check of that module warns or fails (#Q5674).
 */
const MachineModuleBadge = (props: MachineModuleBadgeProps) => {
  const { module, mode, checks, compact } = props;
  const { tr } = useI18n();
  const key = module === "ingress" ? (mode ?? "caddy") : module;
  const look = LOOKS[key] ?? { icon: Puzzle, tone: "neutral" as const };
  const Icon = look.icon;
  const failing = checks?.filter((it) => it.module === module) ?? [];
  const hasFail = failing.some((it) => it.level === "fail");
  const unhealthyTone = hasFail ? "danger" : "warning";
  const label =
    module === "ingress"
      ? tr("machines.module.ingress", { args: [key] })
      : module;
  const tip = failing.length
    ? failing.map((it) => it.line).join("\n")
    : tr(
        checks === undefined
          ? "machines.module.unchecked"
          : "machines.module.healthy",
      );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge
            variant="tint"
            tone={failing.length ? unhealthyTone : look.tone}
            className={cn(
              compact && "size-6 rounded-md p-0",
              failing.length > 0 &&
                (hasFail ? "text-danger-text" : "text-warning-text"),
            )}
            aria-label={compact ? label : undefined}
            data-testid={`machine-module-${module}`}
            data-health={failing.length ? "unhealthy" : "healthy"}
            data-severity={
              failing.length ? (hasFail ? "fail" : "warn") : undefined
            }
          />
        }
      >
        <Icon className={failing.length ? undefined : "opacity-80"} />
        {!compact && label}
      </TooltipTrigger>
      <TooltipContent className="whitespace-pre-line">
        {compact ? (
          <div className="flex flex-col gap-0.5">
            <span className="font-medium">{label}</span>
            <span className="opacity-80">{tip}</span>
          </div>
        ) : (
          tip
        )}
      </TooltipContent>
    </Tooltip>
  );
};

type Tone = "slate" | "violet" | "blue" | "cyan" | "orange" | "neutral";

/**
 * How each module reads (#Q5274): a colour and an icon, the same on the
 * Machines list, a machine's Overview and Admin Machines. Ingress is a
 * field of its own on the machine, shown with the same chip.
 */
const LOOKS: Record<
  string,
  { icon: ComponentType<{ className?: string }>; tone: Tone }
> = {
  metrics: { icon: ChartLine, tone: "slate" },
  runners: { icon: Bot, tone: "violet" },
  apps: { icon: Box, tone: "blue" },
  caddy: { icon: Lock, tone: "cyan" },
  cloudflare: { icon: Cloud, tone: "orange" },
};

export default MachineModuleBadge;
