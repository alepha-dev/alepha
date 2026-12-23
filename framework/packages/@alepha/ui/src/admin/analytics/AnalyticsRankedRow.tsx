export interface AnalyticsRankedRowProps {
  label: string;
  /**
   * How long the bar is, from 0 to 1.
   */
  weight: number;
  main: string;
  aside?: string;
  /**
   * Keeps the column of `aside` when a row has none.
   */
  aligned: boolean;
  selected: boolean;
  /**
   * Absent for a value that cannot be kept: the rows that hold none.
   */
  onSelect?: () => void;
}

export const AnalyticsRankedRow = (props: AnalyticsRankedRowProps) => (
  <button
    type="button"
    title={props.label}
    aria-pressed={props.selected}
    disabled={!props.onSelect}
    onClick={props.onSelect}
    className="group/row aria-pressed:ring-primary focus-visible:ring-ring/60 not-disabled:hover:bg-hover-weak relative flex h-[30px] w-full items-center gap-2.5 overflow-hidden rounded-md px-2 text-start text-[13px] outline-none ring-inset not-disabled:cursor-pointer focus-visible:ring-2 aria-pressed:ring-[1.5px]"
  >
    <span
      aria-hidden
      className="bg-primary/15 group-not-disabled/row:group-hover/row:bg-primary/25 absolute inset-y-0 start-0 rounded-md"
      style={{
        width: `${Math.max(0.5, Math.min(100, props.weight * 100))}%`,
      }}
    />
    <span className="relative min-w-0 flex-1 truncate">{props.label}</span>
    <span className="relative font-medium tabular-nums">{props.main}</span>
    {props.aligned ? (
      <span className="text-muted-foreground relative w-11 text-end text-xs tabular-nums">
        {props.aside}
      </span>
    ) : null}
  </button>
);
