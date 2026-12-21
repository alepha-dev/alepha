import { Segmented } from "@alepha/ui";

export interface ReportsSwitchProps<T extends string> {
  /**
   * What it chooses, for a reader who does not see the tile around it.
   */
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}

/**
 * Which of its views a tile shows, at the end of its header. It scrolls in
 * its own strip on a tile too narrow for it.
 */
const ReportsSwitch = <T extends string>(props: ReportsSwitchProps<T>) => {
  return (
    <div className="-me-1.5 min-w-0 [scrollbar-width:none] overflow-x-auto">
      <Segmented
        aria-label={props.label}
        size="xs"
        variant="ghost"
        tone="neutral"
        className="h-6 w-max text-xs"
        options={props.options}
        value={props.value}
        onChange={(value) => props.onChange(value as T)}
      />
    </div>
  );
};

export default ReportsSwitch;
