import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Ellipsis } from "lucide-react";

import type { RoomListRowAction } from "./RoomListRow.tsx";

export interface RoomListRowMenuProps {
  /**
   * The room, or the person of a direct message, as the row names it.
   */
  name: string;
  actions: RoomListRowAction[];
  selected: boolean;
}

/**
 * The "..." menu at the end of a row of the Chat list, a room's or a direct
 * message's.
 */
const RoomListRowMenu = (props: RoomListRowMenuProps) => {
  const { tr } = useI18n();

  if (props.actions.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="minimal"
            size="icon-xs"
            aria-label={tr("chat.rooms.actions", { args: [props.name] })}
            data-testid="chat-room-actions"
            className={cn(
              "absolute end-1 top-1/2 -translate-y-1/2",
              // Shown on the open room, on hover, on focus and while its
              // menu is open; hidden otherwise, as a sidebar item's.
              !props.selected &&
                "group-hover/room:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 md:opacity-0",
            )}
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {props.actions.map((action) => (
          <DropdownMenuItem
            key={action.key}
            variant={action.destructive ? "destructive" : "default"}
            disabled={action.disabled}
            onClick={action.onSelect}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default RoomListRowMenu;
