import { Badge, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Bot, Box, ChartLine, Cloud, Lock, Puzzle } from "lucide-react";
import type { ComponentType } from "react";

import type { MachineDoctorCheck } from "../../../../api/schemas/machineResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";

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
}

/**
 * One module of a machine, dimmed to an outline with the doctor's line as
 * its tooltip while a check of that module warns or fails.
 */
const MachineModuleBadge = (props: MachineModuleBadgeProps) => {
  const { module, mode, checks } = props;
  const { tr } = useI18n<I18n, "en">();
  const key = module === "ingress" ? (mode ?? "caddy") : module;
  const look = LOOKS[key] ?? { icon: Puzzle, tone: "neutral" as const };
  const Icon = look.icon;
  const failing = checks?.filter((it) => it.module === module) ?? [];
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
            variant={failing.length ? "outline" : "tint"}
            tone={failing.length ? undefined : look.tone}
            className={failing.length ? "text-muted-foreground" : undefined}
            data-testid={`machine-module-${module}`}
            data-health={failing.length ? "unhealthy" : "healthy"}
          />
        }
      >
        <Icon className={failing.length ? undefined : "opacity-80"} />
        {label}
      </TooltipTrigger>
      <TooltipContent className="whitespace-pre-line">{tip}</TooltipContent>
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
