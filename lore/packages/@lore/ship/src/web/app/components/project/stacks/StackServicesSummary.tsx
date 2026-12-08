import { cn } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { StackTarget } from "./stackTarget.ts";
import { useStackServices } from "./useStackServices.ts";

export interface StackServicesSummaryProps {
  target: StackTarget;
}

/**
 * The state of the environment's services in one line of its plate
 * (#Q4808): how many run of how many the revision declares, with a dot
 * green when all do, amber when some do not, hollow when none is reported.
 * The same read as the Services tab, so the two never disagree.
 */
const StackServicesSummary = (props: StackServicesSummaryProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { data } = useStackServices(props.target);
  const services = data?.services ?? [];
  if (services.length === 0) {
    return null;
  }
  const running = services.filter((it) => it.running).length;
  const reported = services.some((it) => it.state !== undefined);
  const state = data?.stopped
    ? "stopped"
    : !reported
      ? "none"
      : running === services.length
        ? "running"
        : "degraded";

  return (
    <span
      className="text-muted-foreground inline-flex items-center gap-1.5 text-sm"
      data-testid="stack-environment-services"
      data-state={state}
    >
      <span
        aria-hidden
        className={cn(
          "inline-block size-2 shrink-0 rounded-full",
          state === "running" && "bg-emerald-500",
          state === "degraded" &&
            "bg-amber-500 ring-2 ring-amber-500/30 ring-offset-0",
          (state === "none" || state === "stopped") &&
            "border-muted-foreground/50 border bg-transparent",
        )}
      />
      {state === "stopped"
        ? tr("stacks.environment.stopped")
        : state === "none"
          ? // Nothing reported yet is not "0 running": nobody knows.
            tr("stacks.services.unreported")
          : tr("stacks.environment.services", {
              args: [String(running), String(services.length)],
            })}
    </span>
  );
};

export default StackServicesSummary;
