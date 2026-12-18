import { useSidebar } from "@alepha/ui";
import { useProjectUsers } from "@lore/core/web";
import { useClient, useQuery } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useRouterState } from "alepha/react/router";
import { useState } from "react";

import type { ChatRoomController } from "../../../api/controllers/ChatRoomController.ts";
import type { ChatRoomResource } from "../../../schemas/index.ts";
import { useChatRooms } from "../hooks/useChatRooms.ts";
import NewDirectMessageDialog from "./NewDirectMessageDialog.tsx";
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
  const auth = useAuth();
  const me = auth.user?.id;
  const users = useProjectUsers();
  const [creating, setCreating] = useState(false);
  const [startingDirect, setStartingDirect] = useState(false);

  const chat = useChatRooms();
  const roomsApi = useClient<ChatRoomController>();
  const selected = roomName
    ? chat.rooms.find((it) => it.name === roomName)
    : undefined;
  const directCandidatesQuery = useQuery(
    {
      key: ["chat-direct-candidates", chat.projectId],
      staleTime: [1, "minute"],
      enabled: startingDirect && chat.projectId > 0,
      handler: () =>
        roomsApi.listChatDirectCandidates({
          params: { projectId: chat.projectId },
        }),
    },
    [roomsApi, chat.projectId, startingDirect],
  );
  const allowedDirectIds = directCandidatesQuery.data?.userIds
    ? new Set(directCandidatesQuery.data.userIds)
    : undefined;
  const directCandidates = allowedDirectIds
    ? users.filter((user) => user.id !== me && allowedDirectIds.has(user.id))
    : [];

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
        users={users}
        selectedId={selected?.id}
        loading={chat.roomsLoading}
        onOpen={handleOpen}
        onCreate={chat.canCreate ? () => setCreating(true) : undefined}
        canOpenDirect={chat.canOpenDirect}
        onNewDirect={
          chat.canOpenDirect ? () => setStartingDirect(true) : undefined
        }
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
      <NewDirectMessageDialog
        open={startingDirect}
        onOpenChange={setStartingDirect}
        members={directCandidates}
        busy={chat.openDirect.loading}
        onPick={async (userId) => {
          const result = await chat.openDirect.run(userId);
          if (result.ok) {
            handleOpen(result.value);
            return true;
          }
          return false;
        }}
      />
    </div>
  );
};

export default ChatSidebar;
