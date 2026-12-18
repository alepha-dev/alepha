import { Switch } from "@alepha/ui";
import { SettingsRow } from "@alepha/ui/settings";
import { useI18n } from "alepha/react/i18n";

import type { CapabilityKey } from "../../../../../api/schemas/capabilityKeySchema.ts";
import { useCapabilityOption } from "./useCapability.ts";

export interface CapabilityOptionRowProps {
  capability: CapabilityKey;
  option: string;
  label: string;
  description: string;
  disabled: boolean;
  soon: boolean;
  className?: string;
  /**
   * The option this one depends on: disabled while it is off.
   */
  requires?: string;
}

/**
 * One option's row. Its own component because `useCapabilityOption` is a hook
 * and a `.map` cannot call one.
 */
const CapabilityOptionRow = (props: CapabilityOptionRowProps) => {
  const { tr } = useI18n();
  const option = useCapabilityOption(props.capability, props.option);
  // Always called, on itself when there is no dependency: a hook's order
  // cannot depend on a prop.
  const parent = useCapabilityOption(
    props.capability,
    props.requires ?? props.option,
  );
  const parentOff = props.requires !== undefined && !parent.enabled;

  return (
    <SettingsRow
      className={props.className}
      label={
        props.soon
          ? `${props.label} · ${tr("project.create.soon")}`
          : props.label
      }
      description={props.description}
    >
      <Switch
        checked={option.enabled}
        disabled={
          props.disabled || parentOff || !option.canToggle || option.busy
        }
        onCheckedChange={(value) => {
          void option.toggle(value);
        }}
        aria-label={props.label}
      />
    </SettingsRow>
  );
};

export default CapabilityOptionRow;
