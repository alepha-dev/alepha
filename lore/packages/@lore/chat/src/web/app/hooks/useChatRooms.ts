import { useDialog } from "@alepha/ui";
import {
  canInProject,
  currentProjectAtom,
  DOCK_STATUS_KEY,
  DOCK_UNREAD_KEY,
  displayName,
  MemberFeedHub,
  useBlockedUsers,
  useProjectUsers,
} from "@lore/core/web";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { useCallback, useEffect, useMemo, useRef } from "react";

import type { ChatMessageController } from "../../../api/controllers/ChatMessageController.ts";
import type { ChatRoomController } from "../../../api/controllers/ChatRoomController.ts";
import type { ChatRoomResource } from "../../../schemas/index.ts";
import type { RoomListRowAction } from "../components/RoomListRow.tsx";
import { roomRenameFormSchema } from "../schemas/roomRenameFormSchema.ts";
import { ChatUnread } from "../services/ChatUnread.ts";

const LAST_ROOM_MEMORY = new Map<string, string>();
const LAST_ROOM_PREFIX = "lore:chat:last-room:";

export const rememberLastRoom = (
  projectSlug: string,
  roomName: string,
): void => {
  if (!projectSlug || !roomName) return;
  const key = `${LAST_ROOM_PREFIX}${projectSlug}`;
  LAST_ROOM_MEMORY.set(key, roomName);
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(key, roomName);
    }
  } catch {
    // Fall back to in-memory storage.
  }
};

export const lastRoomFor = (projectSlug: string): string | undefined => {
  if (!projectSlug) return undefined;
  const key = `${LAST_ROOM_PREFIX}${projectSlug}`;
  try {
    if (typeof sessionStorage !== "undefined") {
      const stored = sessionStorage.getItem(key);
      if (stored) {
        LAST_ROOM_MEMORY.set(key, stored);
        return stored;
      }
    }
  } catch {
    // Fall back to in-memory storage.
  }
  return LAST_ROOM_MEMORY.get(key);
};

export const clearLastRoomHistory = (): void => {
  LAST_ROOM_MEMORY.clear();
  try {
    if (typeof sessionStorage !== "undefined") {
      const keys: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key?.startsWith(LAST_ROOM_PREFIX)) keys.push(key);
      }
      for (const key of keys) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage errors.
  }
};

/**
 * Shared room list queries, unread counts, and room mutations shared between
 * `ChatSidebar` and `ChatPage` (#Q5578). Both share the `["chat-rooms", projectId]`
 * and `["chat-unread", projectId]` query keys.
 */
export const useChatRooms = (currentRoomId?: string) => {
  const { tr } = useI18n();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id ?? 0;
  const projectSlug = project?.slug ?? "";
  const router = useRouter();
  const routerState = useRouterState();
  const currentRoomName = routerState.params.room as string | undefined;
  const auth = useAuth();
  const me = auth.user?.id;
  const dialogs = useDialog();
  const blocks = useBlockedUsers();
  const users = useProjectUsers();
  const roomsApi = useClient<ChatRoomController>();
  const messagesApi = useClient<ChatMessageController>();
  const queries = useQueryClient();
  const feed = useInject(MemberFeedHub);
  const unreadBadge = useInject(ChatUnread);

  const roomsKey = useMemo(() => ["chat-rooms", projectId], [projectId]);
  const unreadKey = useMemo(() => ["chat-unread", projectId], [projectId]);

  const { data: roomPage, error: roomsError } = useQuery(
    {
      key: roomsKey,
      enabled: projectId > 0,
      keepPreviousData: true,
      staleTime: [5, "seconds"],
      handler: () => roomsApi.listChatRooms({ params: { projectId } }),
    },
    [roomsApi, projectId],
  );

  const { data: unreadPage } = useQuery(
    {
      key: unreadKey,
      enabled: projectId > 0,
      keepPreviousData: true,
      staleTime: [5, "seconds"],
      handler: () => messagesApi.getChatUnreadCounts({ params: { projectId } }),
    },
    [messagesApi, projectId],
  );

  useEffect(() => {
    if (unreadPage && projectId > 0) {
      unreadBadge.setFromItems(projectId, unreadPage.items);
    }
  }, [unreadBadge, projectId, unreadPage]);

  const rooms = roomPage?.items ?? [];
  const roomsLoading = projectId > 0 && !roomPage && !roomsError;
  const unread = useMemo(
    () =>
      new Map(
        (unreadPage?.items ?? []).map((row) => [
          row.roomId,
          { unread: row.unread, mentions: row.mentions },
        ]),
      ),
    [unreadPage],
  );

  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const refreshLists = useCallback(() => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      feed.refresh(roomsKey);
      feed.refresh(unreadKey);
    }, 500);
  }, [feed, roomsKey, unreadKey]);

  useEffect(() => () => clearTimeout(refreshTimer.current), []);

  const canManage = !!project && canInProject(project, "chat:manage");
  const canCreate = roomsApi.createChatRoom.can();
  const canOpenDirect = roomsApi.openDirectChatRoom.can();

  const openRoom = useCallback(
    (target?: ChatRoomResource) => {
      if (target) {
        rememberLastRoom(projectSlug, target.name);
      }
      void router.push(target ? "projectChatRoom" : "projectChat", {
        params: {
          projectSlug,
          ...(target ? { room: target.name } : {}),
        },
      });
    },
    [projectSlug, router],
  );

  type RoomVerb = "join" | "archive" | "unarchive" | "leave";
  const roomVerb = useAction<[target: ChatRoomResource, verb: RoomVerb], void>(
    {
      handler: async (_context, target, verb) => {
        const params = { projectId, roomId: target.id };
        if (verb === "join") await roomsApi.joinChatRoom({ params });
        else if (verb === "leave") await roomsApi.leaveChatRoom({ params });
        else if (verb === "archive") await roomsApi.archiveChatRoom({ params });
        else await roomsApi.unarchiveChatRoom({ params });
        queries.invalidate(["chat-room-members", target.id]);
        refreshLists();
      },
    },
    [roomsApi, projectId, queries, refreshLists],
  );

  const renameRoom = useAction<[target: ChatRoomResource, name: string], void>(
    {
      handler: async (_context, target, name) => {
        const renamed = await roomsApi.renameChatRoom({
          params: { projectId, roomId: target.id },
          body: { name },
        });
        refreshLists();
        if (
          target.id === currentRoomId ||
          (currentRoomName && target.name === currentRoomName)
        ) {
          openRoom(renamed);
        }
      },
    },
    [
      roomsApi,
      projectId,
      refreshLists,
      currentRoomId,
      currentRoomName,
      openRoom,
    ],
  );

  const askRename = async (target: ChatRoomResource) => {
    const name = await dialogs.prompt({
      title: tr("chat.room.rename.title"),
      label: tr("chat.room.rename"),
      defaultValue: target.name,
      confirmLabel: tr("chat.room.rename.submit"),
      validate: (value) =>
        roomRenameFormSchema.safeParse({ name: value }).success
          ? null
          : tr("chat.room.new.nameHelp"),
    });
    if (name && name !== target.name) void renameRoom.run(target, name);
  };

  const deleteRoom = useAction<[target: ChatRoomResource], void>(
    {
      handler: async (_context, target) => {
        await roomsApi.deleteChatRoom({
          params: { projectId, roomId: target.id },
        });
        const remaining = rooms.filter((it) => it.id !== target.id);
        if (
          target.id === currentRoomId ||
          (currentRoomName && target.name === currentRoomName)
        ) {
          const nextRoom =
            remaining.find((it) => !it.direct && !it.archivedAt) ??
            remaining.find((it) => !it.direct) ??
            remaining[0];
          openRoom(nextRoom);
        }
        queries.invalidate(roomsKey);
        queries.invalidate(unreadKey);
        queries.invalidate([DOCK_UNREAD_KEY]);
        queries.invalidate([DOCK_STATUS_KEY]);
      },
    },
    [
      roomsApi,
      projectId,
      rooms,
      queries,
      roomsKey,
      unreadKey,
      currentRoomId,
      currentRoomName,
      openRoom,
    ],
  );

  const askDelete = async (target: ChatRoomResource) => {
    const confirmed = await dialogs.confirm({
      title: tr("chat.room.delete.title", { args: [target.name] }),
      description: tr("chat.room.delete.description"),
      confirmLabel: tr("chat.room.delete.confirm"),
      destructive: true,
    });
    if (confirmed) void deleteRoom.run(target);
  };

  const reorderRooms = useAction<[roomIds: string[]], void>(
    {
      handler: async (_context, roomIds) => {
        await roomsApi.reorderChatRooms({
          params: { projectId },
          body: { roomIds },
        });
        refreshLists();
      },
    },
    [roomsApi, projectId, refreshLists],
  );

  const openDirect = useAction<[userId: string], ChatRoomResource>(
    {
      handler: async (_context, userId) => {
        const room = await roomsApi.openDirectChatRoom({
          params: { projectId },
          body: { userId },
        });
        queries.invalidate(roomsKey);
        return room;
      },
    },
    [roomsApi, projectId, queries, roomsKey],
  );

  const nameOfDirect = (direct: NonNullable<ChatRoomResource["direct"]>) =>
    displayName(
      users.find((it) => it.id === direct.userId),
      direct.handle ?? tr("chat.message.removedMember"),
    );

  const unblockDirect = (direct: NonNullable<ChatRoomResource["direct"]>) =>
    void blocks.unblock(direct.userId, nameOfDirect(direct));

  const blockActionsFor = (
    target: ChatRoomResource,
    direct: NonNullable<ChatRoomResource["direct"]>,
  ): RoomListRowAction[] => {
    if (!blocks.items) return [];
    const blocked = blocks.isBlocked(direct.userId);
    // Archived once the other person left the project: they can write nothing
    // here any more, and may share no project to be blocked from.
    if (target.archivedAt && !blocked) return [];
    return [
      blocked
        ? {
            key: "unblock",
            label: tr("block.undo"),
            disabled: blocks.busy,
            onSelect: () => unblockDirect(direct),
          }
        : {
            key: "block",
            label: tr("block.action"),
            destructive: true,
            disabled: blocks.busy,
            onSelect: () =>
              void blocks.block(direct.userId, nameOfDirect(direct)),
          },
    ];
  };

  const actionsFor = (target: ChatRoomResource): RoomListRowAction[] => {
    // Direct rooms refuse rename, archive, leave and invite (#Q5588): what is
    // left is to block the other person (#Q6166).
    if (target.direct) return blockActionsFor(target, target.direct);
    // `#general`, the project's room, refuses rename, archive, leave and
    // delete (#Q5757): nothing is left to offer.
    if (target.isDefault) return [];
    const actions: RoomListRowAction[] = [];
    const busy = roomVerb.loading || renameRoom.loading || deleteRoom.loading;
    const manages = canManage || (!!me && target.createdBy === me);
    if (
      !target.private &&
      !target.joined &&
      !target.archivedAt &&
      roomsApi.joinChatRoom.can()
    ) {
      actions.push({
        key: "join",
        label: tr("chat.room.join"),
        disabled: busy,
        onSelect: () => void roomVerb.run(target, "join"),
      });
    }
    if (manages && !target.archivedAt) {
      actions.push({
        key: "rename",
        label: tr("chat.room.rename.action"),
        disabled: busy,
        onSelect: () => void askRename(target),
      });
    }
    if (manages) {
      actions.push(
        target.archivedAt
          ? {
              key: "unarchive",
              label: tr("chat.room.unarchive"),
              disabled: busy,
              onSelect: () => void roomVerb.run(target, "unarchive"),
            }
          : {
              key: "archive",
              label: tr("chat.room.archive"),
              disabled: busy,
              onSelect: () => void roomVerb.run(target, "archive"),
            },
      );
    }
    if (target.joined) {
      actions.push({
        key: "leave",
        label: tr("chat.room.leave"),
        destructive: true,
        disabled: busy,
        onSelect: () => void roomVerb.run(target, "leave"),
      });
    }
    if (manages && roomsApi.deleteChatRoom.can()) {
      actions.push({
        key: "delete",
        label: tr("chat.room.delete"),
        destructive: true,
        disabled: busy,
        onSelect: () => void askDelete(target),
      });
    }
    return actions;
  };

  return {
    project,
    projectId,
    projectSlug,
    rooms,
    roomsLoading,
    unread,
    roomsKey,
    unreadKey,
    refreshLists,
    canManage,
    canCreate,
    canOpenDirect,
    openRoom,
    openDirect,
    actionsFor,
    blocks,
    unblockDirect,
    reorderRooms,
  };
};
