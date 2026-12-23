import type { ReactNode } from "react";

export interface AnalyticsMeterProps {
  /**
   * From 0 to 1.
   */
  value: number;
  children: ReactNode;
}

/**
 * A percentage of something that fills up, a disk or a memory.
 */
export const AnalyticsMeter = (props: AnalyticsMeterProps) => (
  <span className="inline-flex items-center gap-2.5">
    <span
      aria-hidden
      className="bg-muted h-1.5 w-[88px] overflow-hidden rounded-full"
    >
      <span
        className="bg-primary block h-full rounded-full"
        style={{ width: `${Math.max(0, Math.min(1, props.value)) * 100}%` }}
      />
    </span>
    <span className="min-w-11">{props.children}</span>
  </span>
);
