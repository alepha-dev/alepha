import type { ReactNode } from "react";

import { cn } from "../../core/utils.ts";

export interface AnalyticsMessageProps {
  children: ReactNode;
  className?: string;
}

/**
 * What stands where figures would, when there are none.
 */
export const AnalyticsMessage = (props: AnalyticsMessageProps) => (
  <div
    className={cn(
      "text-muted-foreground flex min-h-28 items-center justify-center p-4 text-center text-[13px]",
      props.className,
    )}
  >
    {props.children}
  </div>
);
