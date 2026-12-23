import { ChevronDown } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../core/DropdownMenu.tsx";

export interface AnalyticsPickProps {
  /**
   * What is picked: "Metric".
   */
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}

/**
 * One blank of the Explore sentence.
 */
export const AnalyticsPick = (props: AnalyticsPickProps) => {
  const current = props.options.find((it) => it.value === props.value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${props.label}: ${current?.label ?? props.value}`}
        className="bg-card hover:border-primary aria-expanded:border-primary focus-visible:ring-ring/50 text-foreground inline-flex h-8 max-w-full cursor-pointer items-center gap-1.5 rounded-lg border ps-2.5 pe-2 text-sm font-medium outline-none focus-visible:ring-[3px]"
      >
        <span className="truncate">{current?.label ?? props.value}</span>
        <ChevronDown
          aria-hidden
          className="text-muted-foreground size-3.5 flex-none"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuRadioGroup
          value={props.value}
          onValueChange={(value) => props.onChange(String(value))}
        >
          {props.options.map((it) => (
            <DropdownMenuRadioItem key={it.value} value={it.value} closeOnClick>
              {it.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
