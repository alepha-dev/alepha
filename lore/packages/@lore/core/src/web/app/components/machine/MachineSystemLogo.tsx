import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";

import { MachineSystem, type MachineSystemFacts } from "./MachineSystem.ts";
import { machineSystemLogos } from "./machineSystemLogos.ts";

export interface MachineSystemLogoProps extends MachineSystemFacts {
  /**
   * The system's name is written beside it: no tooltip, and nothing said
   * twice to a screen reader.
   */
  decorative?: boolean;
  className?: string;
}

/**
 * The logo of the system a machine runs (#Q6745), in the text's colour so it
 * reads in light and dark. Nothing when the system is unknown.
 */
const MachineSystemLogo = (props: MachineSystemLogoProps) => {
  const system = MachineSystem.of(props);
  if (!system) return null;
  const mark = (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={cn("size-3.5 shrink-0", props.className)}
      data-testid="machine-system-logo"
      data-system={system.id}
    >
      <path d={machineSystemLogos[system.id]} />
    </svg>
  );
  if (props.decorative) return mark;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={system.name}
            className="inline-flex shrink-0"
          />
        }
      >
        {mark}
      </TooltipTrigger>
      <TooltipContent>{system.name}</TooltipContent>
    </Tooltip>
  );
};

export default MachineSystemLogo;
