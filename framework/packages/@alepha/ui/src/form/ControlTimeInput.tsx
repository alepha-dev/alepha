import * as React from "react";

void React;

import { Clock } from "lucide-react";
import type { ComponentProps } from "react";

import { Input } from "../core/Input.tsx";
import { cn } from "../core/utils.ts";

export type ControlTimeInputProps = Omit<ComponentProps<typeof Input>, "type">;

/**
 * The kit's time box: the native input, with the clock on the left instead of
 * the browser's own indicator, which is drawn black on a dark background.
 *
 * Every `type="time"` of the kit is this component, the time field and the
 * date-time popover alike.
 */
export const ControlTimeInput = (props: ControlTimeInputProps) => (
  <div className="relative">
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      disabled={props.disabled}
      className="text-muted-foreground enabled:hover:text-foreground absolute start-3 top-1/2 z-10 flex -translate-y-1/2 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
      onClick={(e) => {
        const input = e.currentTarget.parentElement?.querySelector("input");
        input?.focus();
        try {
          input?.showPicker?.();
        } catch {
          // Not allowed here (no user gesture): typing still works.
        }
      }}
    >
      <Clock className="size-4" />
    </button>
    <Input
      {...props}
      type="time"
      className={cn(
        props.className,
        "ps-9 [&::-webkit-calendar-picker-indicator]:hidden",
      )}
    />
  </div>
);
