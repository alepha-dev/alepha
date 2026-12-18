import { cn } from "@alepha/ui";

import { personaHueOf } from "../personas/personaHue.ts";

export interface ScenarioActorBadgeProps {
  name: string;
  /**
   * True when the step belongs to the system rather than a named persona.
   */
  isSystem?: boolean;
  className?: string;
}

/**
 * Actor pill used in scenario steps, unfolded cited use cases, and Lanes
 * headers (#Q5270): each persona carries its avatar hue, while System stays
 * neutral with a dashed border, always one text line tall.
 */
const ScenarioActorBadge = (props: ScenarioActorBadgeProps) => (
  <span
    className={cn(
      "self-start truncate rounded px-1.5 text-center text-xs leading-5",
      props.isSystem
        ? "text-muted-foreground border border-dashed"
        : cn("font-medium", personaHueOf(props.name)),
      props.className,
    )}
    title={props.name}
  >
    {props.name}
  </span>
);

export default ScenarioActorBadge;
