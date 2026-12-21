import type { ComponentType } from "react";

export interface NativeTabProps {
  icon: ComponentType<{ className?: string }>;
  label: string;
  active?: boolean;
  count?: number | string;
  onPress: () => void;
}

/**
 * One tab of the app's bar: an icon, its name and a count.
 */
const NativeTab = (props: NativeTabProps) => {
  return (
    <button
      type="button"
      className="lore-tab"
      aria-current={props.active ? "page" : undefined}
      onClick={props.onPress}
    >
      <props.icon />
      {props.label}
      {props.count ? (
        <span className="lore-tab-count">{props.count}</span>
      ) : null}
    </button>
  );
};

export default NativeTab;
