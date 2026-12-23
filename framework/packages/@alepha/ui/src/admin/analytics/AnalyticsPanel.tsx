import type { ReactNode } from "react";

import { cn } from "../../core/utils.ts";

export interface AnalyticsPanelProps {
  title: string;
  /**
   * Beside the title.
   */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}

export const AnalyticsPanel = (props: AnalyticsPanelProps) => (
  <section
    aria-label={props.title}
    className={cn("bg-card min-w-0 rounded-xl border p-3.5", props.className)}
  >
    <div className="mb-2.5 flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] font-semibold">
      <h2 className="min-w-0 truncate">{props.title}</h2>
      <span className="flex-1" />
      {props.aside}
    </div>
    {props.children}
  </section>
);
