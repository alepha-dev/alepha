import { cn } from "@alepha/ui";

import type { HomeOpenLink } from "./HomeOpenLinks.tsx";

export interface HomeOpenCountsProps {
  links: HomeOpenLink[];
  className?: string;
}

/**
 * What is open in a project as plain figures, for a phone: `HomeOpenLinks`
 * without the links, and without the zeros.
 */
export const HomeOpenCounts = (props: HomeOpenCountsProps) => {
  const open = props.links.filter((link) => link.count > 0);
  if (open.length === 0) return null;
  return (
    <span
      className={cn(
        "text-muted-foreground flex items-center gap-3 text-xs tabular-nums",
        props.className,
      )}
    >
      {open.map((link) => {
        const Icon = link.icon;
        return (
          <span key={link.kind} className="flex items-center gap-1">
            <Icon className="size-3.5" aria-hidden />
            <span aria-hidden>{link.count}</span>
            <span className="sr-only">{link.label}</span>
          </span>
        );
      })}
    </span>
  );
};
