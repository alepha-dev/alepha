import type { ComponentType, SVGProps } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "../core/Tooltip.tsx";
import { cn } from "../core/utils.ts";

export interface DataTablePresetRailButtonProps {
  label: string;
  hint?: string;
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  count?: number;
  tone?: "default" | "danger";
  presetKey: string;
  active: boolean;
  onClick: () => void;
}

/**
 * One preset of the rail: icon above label, a badge in its corner.
 */
export const DataTablePresetRailButton = (
  props: DataTablePresetRailButtonProps,
) => {
  const Icon = props.icon;
  const count = props.count ?? 0;
  const button = (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={props.active}
      data-preset={props.presetKey}
      className={cn(
        "text-muted-foreground hover:bg-hover-weak hover:text-foreground relative flex w-full shrink-0 cursor-pointer flex-col items-center gap-0.5 rounded-lg pt-2 pb-1 text-[11px] leading-none transition-colors",
        props.active && "bg-hover text-foreground",
      )}
    >
      {/* A marker on the rail's edge, as a selected sidebar entry has: out
          of the button by the rail's side padding. */}
      {props.active && (
        <span
          aria-hidden
          className="bg-foreground absolute -start-1 top-2.5 bottom-2.5 w-0.5 rounded-e-full"
        />
      )}
      {Icon && <Icon className="size-[18px]" aria-hidden />}
      {/* The rail's full width, and a second line for a label of several
          words: the tooltip does not repeat it, so a cut one is not readable
          anywhere. `leading-tight`, not the button's `leading-none`:
          `line-clamp-2` clips its overflow, and a line that short cut off a
          descender ("Urgent" lost the tail of its g). */}
      <span className="line-clamp-2 w-full text-center leading-tight wrap-break-word">
        {props.label}
      </span>
      {count > 0 && (
        <span
          data-slot="data-table-preset-count"
          className={cn(
            "absolute end-0.5 top-0.5 min-w-4 rounded-md border px-1 py-px text-center font-mono text-[10px] leading-tight",
            props.tone === "danger"
              ? "border-danger/40 bg-danger/15 text-danger-text"
              : "bg-background text-muted-foreground border-border",
          )}
        >
          {count > 99 ? "99+" : count}
        </span>
      )}
    </button>
  );
  if (!props.hint) return button;
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent side="inline-end">{props.hint}</TooltipContent>
    </Tooltip>
  );
};
