import { ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "../core/Badge.tsx";

export interface DataTableMobileGroupHeaderProps {
  groupKey: string;
  label: ReactNode;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
}

/**
 * Folding group header inside the mobile Semantic Feed List, matching
 * {@link DataTableGroupRow} on desktop.
 */
export const DataTableMobileGroupHeader = (
  props: DataTableMobileGroupHeaderProps,
) => {
  const Chevron = props.collapsed ? ChevronRight : ChevronDown;
  return (
    <button
      type="button"
      data-group={props.groupKey}
      aria-expanded={!props.collapsed}
      onClick={props.onToggle}
      className="chrome hover:bg-hover-weak flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-start text-xs font-medium transition-colors"
    >
      <Chevron
        className="text-muted-foreground size-3.5 shrink-0 rtl:-scale-x-100"
        aria-hidden
      />
      <span className="text-foreground min-w-0 truncate">{props.label}</span>
      <Badge
        variant="secondary"
        className="ms-auto h-5 min-w-5 justify-center px-1.5 text-[10px] tabular-nums"
      >
        {props.count}
      </Badge>
    </button>
  );
};
