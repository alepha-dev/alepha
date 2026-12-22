import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SidebarMenuButton,
  SidebarMenuItem,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { useSortableItem } from "@alepha/ui/sortable";
import { useI18n } from "alepha/react/i18n";
import { Ellipsis, Hash, Lock } from "lucide-react";
import type { KeyboardEvent } from "react";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import type { ChatRoomUnread } from "../helpers/roomOrder.ts";

/**
 * One entry of a row's "..." menu, worked by the page that owns the API.
 */
export interface RoomListRowAction {
  key: string;
  label: string;
  onSelect: () => void;
  destructive?: boolean;
  disabled?: boolean;
}

export interface RoomListRowProps {
  room: ChatRoomResource;
  unread?: ChatRoomUnread;
  selected: boolean;
  onOpen: (room: ChatRoomResource) => void;
  /**
   * What the reader may do to the room from the list: archive, leave. No
   * menu when empty.
   */
  actions?: RoomListRowAction[];
  /**
   * A drag handle and a drop target, for whoever may order the list
   * (chat:manage), as a project icon on the dock is.
   */
  sortable?: boolean;
  /**
   * Held by the keyboard move: drawn as where a drop lands.
   */
  picked?: boolean;
  /**
   * The keyboard move: Space picks the room up, the arrows move it, Space or
   * Enter drops it, Escape puts it back.
   */
  onReorderKey?: (event: KeyboardEvent<HTMLElement>) => void;
  /**
   * The id of the hint that explains the keyboard move.
   */
  describedBy?: string;
}

/**
 * One room of the Chat page's list (#E161, #Q3929), on one line: lock or
 * `#`, the name, the unread count (`@n` when some of it mentions the
 * reader), and a "..." menu shown on hover and on the open room, as a
 * sidebar menu item's action. The newest message's line and time are not
 * repeated here: the conversation beside it shows them.
 */
const RoomListRow = (props: RoomListRowProps) => {
  const { tr } = useI18n();
  const { room } = props;
  const unread = props.unread?.unread ?? 0;
  const mentions = props.unread?.mentions ?? 0;
  const actions = props.actions ?? [];
  const sortable = !!props.sortable;
  const item = useSortableItem(room.id, { disabled: !sortable });
  const { isDragging, isOver } = item;

  return (
    <SidebarMenuItem
      // The dock's pattern (`ProjectRailItem`): the row carries dnd-kit's
      // refs and only its pointer listener, in the capture phase so the
      // menu trigger inside cannot swallow the press. The keyboard move is
      // the list's own, on the button.
      ref={item.ref}
      onPointerDownCapture={item.onPointerDown}
      style={item.style}
      className={cn(
        "group/room rounded-md",
        sortable && "touch-none",
        // Where a drop lands, and what the keyboard holds.
        (isOver || props.picked) && "ring-primary ring-2",
        // Opaque while dragged: the row it passes over must not show through.
        isDragging && "bg-card cursor-grabbing shadow-lg",
      )}
    >
      <SidebarMenuButton
        type="button"
        isActive={props.selected}
        data-testid="chat-room-row"
        data-room={room.name}
        aria-current={props.selected ? "page" : undefined}
        aria-describedby={sortable ? props.describedBy : undefined}
        onClick={() => props.onOpen(room)}
        onKeyDown={sortable ? props.onReorderKey : undefined}
        className={cn(
          "h-8 w-full gap-2 px-2 text-left max-md:h-11 max-md:gap-3",
          // Room for the "..." at the end, so the name never runs under it.
          actions.length > 0 && "pe-8",
          !props.selected && "hover:bg-hover-weak",
        )}
      >
        {/* Every room is a `#`; a private one adds a small lock after its
            name, explained on hover. */}
        <Hash className="text-muted-foreground size-3.5 shrink-0 max-md:size-4.5" />
        <span
          className={cn(
            "min-w-0 truncate text-sm max-md:text-base",
            unread > 0 && "font-semibold",
            room.archivedAt && "text-muted-foreground",
          )}
        >
          {room.name}
        </span>
        {room.private && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  className="text-muted-foreground flex shrink-0"
                  aria-label={tr("chat.room.private")}
                  data-testid="chat-room-private"
                />
              }
            >
              <Lock className="size-3" />
            </TooltipTrigger>
            <TooltipContent>{tr("chat.room.private")}</TooltipContent>
          </Tooltip>
        )}
        <span className="flex-1" />
        {unread > 0 && (
          <span
            data-testid="chat-unread-count"
            data-tone={mentions > 0 ? "danger" : "primary"}
            aria-label={tr("chat.rooms.unread", { args: [String(unread)] })}
            className={cn(
              "shrink-0 text-xs font-semibold tabular-nums",
              mentions > 0 ? "text-danger-text" : "text-primary-text",
            )}
          >
            {mentions > 0 ? `@${mentions}` : unread}
          </span>
        )}
      </SidebarMenuButton>
      {actions.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="minimal"
                size="icon-xs"
                aria-label={tr("chat.rooms.actions", { args: [room.name] })}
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
            {actions.map((action) => (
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
      )}
    </SidebarMenuItem>
  );
};

export default RoomListRow;
