import { useI18n } from "alepha/react/i18n";

import { stackHealth } from "./stackHealth.ts";
import StackStatusDot from "./StackStatusDot.tsx";
import type { StackTarget } from "./stackTarget.ts";
import { useStackServices } from "./useStackServices.ts";

export interface StackServicesSummaryProps {
  target: StackTarget;
}

/**
 * The state of the environment's services in one line of its plate
 * (#Q4808): how many run of how many the revision declares. The same read as
 * the Services tab, so the two never disagree. Nothing before the first
 * deploy, when there is nothing to run.
 */
const StackServicesSummary = (props: StackServicesSummaryProps) => {
  const { tr } = useI18n();
  const { data } = useStackServices(props.target);
  const services = data?.services ?? [];
  if (services.length === 0 || data?.deployed === false) {
    return null;
  }
  const reported = services.some((it) => it.state !== undefined);
  const running = services.filter((it) => it.running).length;
  const health = data?.stopped
    ? "none"
    : stackHealth(
        reported
          ? services.map((it) => ({ running: Boolean(it.running) }))
          : undefined,
      );

  return (
    <span
      className="inline-flex items-center gap-1.5"
      data-testid="stack-environment-services"
      data-state={data?.stopped ? "stopped" : health}
    >
      <StackStatusDot state={health} />
      {data?.stopped
        ? tr("stacks.environment.stopped")
        : !reported
          ? // Nothing reported yet is not "0 running": nobody knows.
            tr("stacks.services.unreported")
          : tr("stacks.environment.services", {
              args: [String(running), String(services.length)],
            })}
    </span>
  );
};

export default StackServicesSummary;
