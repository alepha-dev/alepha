import {
  Button,
  cn,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  Skeleton,
} from "@alepha/ui";
import { DndContext, useSortableList } from "@alepha/ui/sortable";
import type { ProjectUser } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Plus } from "lucide-react";
import { type ReactNode, useId } from "react";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import { type ChatRoomUnread, orderRooms } from "../helpers/roomOrder.ts";
import DirectMessageRow from "./DirectMessageRow.tsx";
import RoomListRow, { type RoomListRowAction } from "./RoomListRow.tsx";

export interface RoomListProps {
  rooms: ChatRoomResource[];
  unread: ReadonlyMap<string, ChatRoomUnread>;
  selectedId?: string;
  onOpen: (room: ChatRoomResource) => void;
  /**
   * `"sidebar"` (default) renders transparently inside `AppShell`'s sidebar
   * with a compact 28 px group header; `"page"` renders as the phone's
   * full-screen room picker.
   */
  variant?: "sidebar" | "page";
  /**
   * The `+` above the list, when the reader may create a room.
   */
  onCreate?: () => void;
  /**
   * A row's "..." menu: what the reader may do to that room from the list.
   */
  actionsFor?: (room: ChatRoomResource) => RoomListRowAction[];
  /**
   * Given to whoever may order the list for everyone (chat:manage): the
   * rooms are dragged, or moved from the keyboard, and the new order is
   * saved with this.
   */
  onReorder?: (roomIds: string[]) => void;
  /**
   * The rooms are not read yet (#Q4912): skeleton rows in place of the
   * list, never "No rooms yet.", which is said only once they came back
   * empty.
   */
  loading?: boolean;
  /**
   * Project members, used to resolve avatar and display name on direct
   * message rows (#Q5589).
   */
  users?: ProjectUser[];
  /**
   * Whether the reader may open a new direct message (`chat:write`). When
   * true, the Direct messages group shows even with no rows so its `+` is
   * always reachable.
   */
  canOpenDirect?: boolean;
  /**
   * The `+` above the Direct messages group, when the reader may start one.
   */
  onNewDirect?: () => void;
  /**
   * Optional extra content rendered under the list.
   */
  children?: ReactNode;
}

/**
 * The room list of Chat mode (#E161, #Q3929, #Q4940, #Q5578): one flat list in
 * the order a manager set, rendered inside the project sidebar on desktop or
 * full-screen on a phone.
 *
 * Reordered the way the project dock is (`ProjectRail`): drag a room onto
 * another, or Space to pick it up, the arrows to move it, Space or Enter to
 * drop it and Escape to put it back. Drawn at once, saved on the drop.
 */
const RoomList = (props: RoomListProps) => {
  const { tr } = useI18n();
  const hintId = useId();
  const variant = props.variant ?? "sidebar";
  const regularRooms = props.rooms.filter((room) => !room.direct);
  const directRooms = props.rooms
    .filter((room) => !!room.direct)
    .toSorted((a, b) => {
      const timeA = a.lastMessage?.createdAt ?? a.createdAt;
      const timeB = b.lastMessage?.createdAt ?? b.createdAt;
      if (timeA !== timeB) return timeB.localeCompare(timeA);
      return b.id.localeCompare(a.id);
    });
  const userById = new Map((props.users ?? []).map((user) => [user.id, user]));
  const showDirectGroup =
    Boolean(props.canOpenDirect) || directRooms.length > 0;
  const ordered = orderRooms(regularRooms, props.unread, {
    filter: "all",
  });
  const sortable = !!props.onReorder;
  const byId = new Map(ordered.map((room) => [room.id, room]));
  const list = useSortableList<string>({
    ids: ordered.map((room) => room.id),
    labelOf: (id) => byId.get(id)?.name ?? "",
    onReorder: (next) => props.onReorder?.(next),
    announcements: {
      picked: (name) => tr("dock.reorder.picked", { args: [name] }),
      moved: (name, at, total) =>
        tr("dock.reorder.moved", { args: [name, String(at), String(total)] }),
      dropped: (name) => tr("dock.reorder.dropped", { args: [name] }),
      cancelled: (name) => tr("dock.reorder.cancelled", { args: [name] }),
    },
  });
  const shown = list.order
    .map((id) => byId.get(id))
    .filter((room) => room !== undefined);

  const items = (
    <DndContext {...list.contextProps}>
      <SidebarMenu>
        {shown.map((room) => (
          <RoomListRow
            key={room.id}
            room={room}
            unread={props.unread.get(room.id)}
            selected={room.id === props.selectedId}
            onOpen={props.onOpen}
            actions={props.actionsFor?.(room)}
            sortable={sortable}
            picked={list.picked === room.id}
            onReorderKey={list.onKeyDown(room.id)}
            describedBy={hintId}
          />
        ))}
        {props.loading &&
          SKELETON_WIDTHS.map((width) => (
            <li
              key={width}
              className="flex h-8 items-center gap-2 px-2"
              aria-hidden="true"
              data-testid="chat-room-skeleton"
            >
              <Skeleton className="bg-hover size-3.5 shrink-0 rounded" />
              <Skeleton
                className="bg-hover h-3.5"
                style={{ width: `${width}%` }}
              />
            </li>
          ))}
        {!props.loading && ordered.length === 0 && (
          <li className="text-muted-foreground px-2 py-2.5 text-sm">
            {tr("chat.rooms.none.all")}
          </li>
        )}
      </SidebarMenu>
    </DndContext>
  );

  const directItems = (
    <SidebarMenu>
      {directRooms.map((room) => (
        <DirectMessageRow
          key={room.id}
          room={room}
          user={room.direct ? userById.get(room.direct.userId) : undefined}
          unread={props.unread.get(room.id)}
          selected={room.id === props.selectedId}
          onOpen={props.onOpen}
        />
      ))}
    </SidebarMenu>
  );

  return (
    <nav
      aria-label={tr("chat.rooms.label")}
      className={cn(
        "flex h-full min-h-0 flex-col",
        variant === "page" && "bg-background",
      )}
      data-testid="chat-room-list"
    >
      {sortable && (
        <>
          <span id={hintId} className="sr-only">
            {tr("chat.rooms.reorder.hint")}
          </span>
          <span aria-live="assertive" className="sr-only">
            {list.announcement}
          </span>
        </>
      )}
      {variant === "page" ? (
        <>
          <div className="border-border flex h-11 shrink-0 items-center gap-1.5 border-b px-3">
            <h2 className="flex-1 text-sm font-semibold">
              {tr("chat.rooms.label")}
            </h2>
            {props.onCreate && (
              <Button
                variant="minimal"
                size="icon-sm"
                aria-label={tr("chat.room.new.title")}
                data-testid="chat-new-room"
                onClick={props.onCreate}
              >
                <Plus className="size-3.5" />
              </Button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {items}
            {showDirectGroup && (
              <div
                className="mt-4 flex flex-col gap-1"
                data-testid="chat-direct-group"
              >
                <div className="flex h-7 items-center justify-between px-2">
                  <span className="text-muted-foreground text-xs font-medium">
                    {tr("chat.direct.label")}
                  </span>
                  {props.onNewDirect && (
                    <Button
                      variant="minimal"
                      size="icon-sm"
                      aria-label={tr("chat.direct.new.title")}
                      data-testid="chat-new-direct"
                      onClick={props.onNewDirect}
                    >
                      <Plus className="size-3.5" />
                    </Button>
                  )}
                </div>
                {directItems}
              </div>
            )}
            {props.children}
          </div>
        </>
      ) : (
        <>
          {/* A gap under each header, so its + never touches the first row's
              fill (#Q5911). */}
          <SidebarGroup>
            <div className="mb-1 flex h-7 items-center justify-between px-2">
              <span className="text-muted-foreground text-xs font-medium">
                {tr("chat.rooms.label")}
              </span>
              {props.onCreate && (
                <Button
                  variant="minimal"
                  size="icon-sm"
                  aria-label={tr("chat.room.new.title")}
                  data-testid="chat-new-room"
                  onClick={props.onCreate}
                >
                  <Plus className="size-3.5" />
                </Button>
              )}
            </div>
            <SidebarGroupContent>{items}</SidebarGroupContent>
          </SidebarGroup>
          {showDirectGroup && (
            <SidebarGroup data-testid="chat-direct-group">
              <div className="mb-1 flex h-7 items-center justify-between px-2">
                <span className="text-muted-foreground text-xs font-medium">
                  {tr("chat.direct.label")}
                </span>
                {props.onNewDirect && (
                  <Button
                    variant="minimal"
                    size="icon-sm"
                    aria-label={tr("chat.direct.new.title")}
                    data-testid="chat-new-direct"
                    onClick={props.onNewDirect}
                  >
                    <Plus className="size-3.5" />
                  </Button>
                )}
              </div>
              <SidebarGroupContent>{directItems}</SidebarGroupContent>
            </SidebarGroup>
          )}
          {props.children}
        </>
      )}
    </nav>
  );
};

/**
 * The name widths of the skeleton rows, in percent: a list, not a block.
 */
const SKELETON_WIDTHS = [46, 62, 38, 54];

export default RoomList;
