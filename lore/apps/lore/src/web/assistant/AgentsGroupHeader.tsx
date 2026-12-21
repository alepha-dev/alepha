import { Button, cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { ChevronDown, ChevronRight } from "lucide-react";

import type { SessionGroupDot } from "./groupAgentSessions.ts";

export interface AgentsGroupHeaderProps {
  /**
   * The group's key, as its test ids name it (`pinned`, `today`, ...).
   */
  groupKey: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  /**
   * A session of the group runs or waits: a dot while the group is closed.
   */
  dot?: SessionGroupDot;
}

/**
 * The header of a group of the Agents sidebar (#Q5802), Pinned and every
 * date group alike: a full-width rounded button with a hover fill and a
 * focus ring, as a desktop agent app draws them, its label then its
 * chevron, and the running or waiting dot of a closed group at its end.
 *
 * It is `@alepha/ui`'s `Button` (#Q5845), so it presses like every other
 * button (the `translate-y-px` nudge), and an open group's header keeps a
 * small gap above its first session. An open group's header keeps
 * `aria-expanded` and is filled only on hover, like a closed one (#Q5861).
 */
const AgentsGroupHeader = (props: AgentsGroupHeaderProps) => {
  const { tr } = useI18n();
  const Chevron = props.open ? ChevronDown : ChevronRight;
  return (
    <Button
      type="button"
      variant="minimal"
      size="sm"
      aria-expanded={props.open}
      data-testid={`agents-group-toggle-${props.groupKey}`}
      onClick={props.onToggle}
      className={cn(
        "text-foreground/70 hover:text-foreground hover:bg-hover h-7 w-full justify-start gap-1 rounded-md px-2 text-xs font-medium",
        // An open group's header is filled only on hover (#Q5861): the
        // minimal Button fills an `aria-expanded` one, as menus want.
        "aria-expanded:text-foreground/70 aria-expanded:hover:text-foreground aria-expanded:hover:bg-hover aria-expanded:bg-transparent",
        props.open && "mb-1",
      )}
    >
      <span className="truncate">{props.label}</span>
      <Chevron className="size-3 shrink-0" aria-hidden="true" />
      <span className="flex-1" />
      {!props.open && props.dot && (
        <span
          aria-label={tr(
            props.dot === "waiting"
              ? "assistant.group.dot.waiting"
              : "assistant.group.dot.running",
          )}
          data-testid={`agents-group-dot-${props.groupKey}`}
          data-dot={props.dot}
          className={cn(
            "inline-block size-2 shrink-0 rounded-full",
            props.dot === "waiting"
              ? "bg-warning-text"
              : "bg-primary animate-pulse",
          )}
        />
      )}
    </Button>
  );
};

export default AgentsGroupHeader;
