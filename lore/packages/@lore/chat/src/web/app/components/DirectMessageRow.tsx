import { cn, SidebarMenuButton, SidebarMenuItem, UserAvatar } from "@alepha/ui";
import { displayName, type ProjectUser } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import type { ChatRoomUnread } from "../helpers/roomOrder.ts";
import type { RoomListRowAction } from "./RoomListRow.tsx";
import RoomListRowMenu from "./RoomListRowMenu.tsx";

export interface DirectMessageRowProps {
  room: ChatRoomResource;
  user?: ProjectUser;
  unread?: ChatRoomUnread;
  selected: boolean;
  onOpen: (room: ChatRoomResource) => void;
  /**
   * Block or unblock the person (#Q6166). No menu when empty.
   */
  actions?: RoomListRowAction[];
}

/**
 * One direct message row under Chat mode's Direct messages group (#Q5589):
 * the same 32 px `SidebarMenuButton` box as a room row so selection inherits
 * the Project nav's active surface and 1 px inset border by construction, with
 * the other member's 18 px `UserAvatar` in the `#` slot, their display name,
 * and unread counts always in the red mention tint.
 */
const DirectMessageRow = (props: DirectMessageRowProps) => {
  const { tr } = useI18n();
  const { room } = props;
  const unread = props.unread?.unread ?? 0;
  const actions = props.actions ?? [];
  const label = displayName(
    props.user,
    room.direct?.handle ?? tr("chat.message.removedMember"),
  );

  return (
    <SidebarMenuItem className="group/room rounded-md">
      <SidebarMenuButton
        type="button"
        isActive={props.selected}
        data-testid="chat-direct-row"
        data-room={room.name}
        data-user={room.direct?.userId}
        aria-current={props.selected ? "page" : undefined}
        onClick={() => props.onOpen(room)}
        className={cn(
          "h-8 w-full gap-2 px-2 text-left max-md:h-11 max-md:gap-3",
          // Room for the "..." at the end, so the name never runs under it.
          actions.length > 0 && "pe-8",
          !props.selected && "hover:bg-hover-weak",
        )}
      >
        <span className="flex w-3.5 shrink-0 items-center justify-center max-md:w-4.5">
          <UserAvatar
            public
            user={props.user}
            alt=""
            className="size-[18px] shrink-0 max-md:size-6"
          />
        </span>
        <span
          className={cn(
            "min-w-0 truncate text-sm max-md:text-base",
            unread > 0 && "font-semibold",
            room.archivedAt && "text-muted-foreground",
          )}
        >
          {label}
        </span>
        <span className="flex-1" />
        {unread > 0 && (
          <span
            data-testid="chat-unread-count"
            data-tone="danger"
            aria-label={tr("chat.rooms.unread", { args: [String(unread)] })}
            className="text-danger-text shrink-0 text-xs font-semibold tabular-nums"
          >
            {unread}
          </span>
        )}
      </SidebarMenuButton>
      <RoomListRowMenu
        name={label}
        actions={actions}
        selected={props.selected}
      />
    </SidebarMenuItem>
  );
};

export default DirectMessageRow;
