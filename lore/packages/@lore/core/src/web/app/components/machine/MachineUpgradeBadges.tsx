import { Badge, cn, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";

import type { MachineResource } from "../../../../api/schemas/machineResourceSchema.ts";
import { MachineUpgradeState } from "./machineUpgradeState.ts";

export interface MachineUpgradeBadgesProps {
  machine: Pick<
    MachineResource,
    | "version"
    | "pendingUpgradeVersion"
    | "pendingUpgradeAuto"
    | "upgradeAuto"
    | "upgradeChannel"
    | "upgradeSkipped"
  >;
  /** The table's size. */
  compact?: boolean;
}

/**
 * What a machine that upgrades itself says beside its version (#Q6581): the
 * `latest` channel, an automatic upgrade waiting for its jobs, told apart from
 * one somebody asked for, and the version it does not take again, with why.
 */
const MachineUpgradeBadges = (props: MachineUpgradeBadgesProps) => {
  const { tr } = useI18n();
  const { machine } = props;
  const className = cn(props.compact && "h-4 px-1.5 text-[10px]");
  const skipped = MachineUpgradeState.skipped(machine);
  return (
    <>
      {machine.upgradeChannel === "latest" && (
        <Badge
          variant="secondary"
          className={className}
          data-testid="machine-channel-latest"
        >
          {tr("machines.upgrade.latest")}
        </Badge>
      )}
      {machine.pendingUpgradeVersion && machine.pendingUpgradeAuto && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge
                variant="tint"
                tone="info"
                className={className}
                data-testid="machine-upgrade-pending-auto"
              />
            }
          >
            {tr("machines.state.upgradeAutoPending")}
          </TooltipTrigger>
          <TooltipContent>
            {tr("machines.state.upgradeAutoPendingTooltip", {
              args: [machine.pendingUpgradeVersion],
            })}
          </TooltipContent>
        </Tooltip>
      )}
      {skipped && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge
                variant="outline"
                className={className}
                data-testid="machine-upgrade-skipped"
              />
            }
          >
            {tr("machines.upgrade.skipped", { args: [skipped.version] })}
          </TooltipTrigger>
          <TooltipContent>
            {tr(`machines.upgrade.skipped.${skipped.reason}`)}
          </TooltipContent>
        </Tooltip>
      )}
    </>
  );
};

export default MachineUpgradeBadges;
