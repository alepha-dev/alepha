import { Check, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "../../core/Badge.tsx";

export interface AnalyticsAlertBadgeProps {
  firing: boolean;
  children: ReactNode;
}

export const AnalyticsAlertBadge = (props: AnalyticsAlertBadgeProps) => (
  <Badge
    variant="tint"
    tone={props.firing ? "danger" : "success"}
    className="h-[18px] px-1.5 text-[11px] tabular-nums"
  >
    {props.firing ? (
      <TriangleAlert aria-hidden className="text-danger-text" />
    ) : (
      <Check aria-hidden className="text-success-text" />
    )}
    <span className="inline-block first-letter:uppercase">
      {props.children}
    </span>
  </Badge>
);
