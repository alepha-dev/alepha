import { useSidebar } from "@alepha/ui";
import { useRouterState } from "alepha/react/router";
import { useState } from "react";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import { useChatRooms } from "../hooks/useChatRooms.ts";
import NewRoomDialog from "./NewRoomDialog.tsx";
import RoomList from "./RoomList.tsx";

/**
 * The sidebar body registered by Chat mode (#Q5578). Renders the room list on
 * `bg-sidebar`, hides when the desktop sidebar collapses to icons, and closes
 * the mobile sheet explicitly when a room button is clicked.
 */
const ChatSidebar = () => {
  const state = useRouterState();
  const roomName = state.params.room as string | undefined;
  const { setOpenMobile } = useSidebar();
  const [creating, setCreating] = useState(false);

  const chat = useChatRooms();
  const selected = roomName
    ? chat.rooms.find((it) => it.name === roomName)
    : undefined;

  const handleOpen = (room: ChatRoomResource) => {
    setOpenMobile(false);
    chat.openRoom(room);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col group-data-[collapsible=icon]:hidden">
      <RoomList
        variant="sidebar"
        rooms={chat.rooms}
        unread={chat.unread}
        selectedId={selected?.id}
        loading={chat.roomsLoading}
        onOpen={handleOpen}
        onCreate={chat.canCreate ? () => setCreating(true) : undefined}
        actionsFor={chat.actionsFor}
        onReorder={
          chat.canManage
            ? (roomIds) => void chat.reorderRooms.run(roomIds)
            : undefined
        }
      />
      <NewRoomDialog
        open={creating}
        projectId={chat.projectId}
        onOpenChange={setCreating}
        onCreated={(created) => handleOpen(created)}
      />
    </div>
  );
};

export default ChatSidebar;
