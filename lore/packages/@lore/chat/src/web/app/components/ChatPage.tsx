import { PaneRail, useIsMobile } from "@alepha/ui";
import {
  BotConsent,
  DOCK_STATUS_KEY,
  DOCK_UNREAD_KEY,
  displayName,
  MemberFeedHub,
  mentionHandle,
  useInspectorReference,
  usePageCrumb,
  useProjectUsers,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
} from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { MessagesSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { BotController } from "../../../api/controllers/BotController.ts";
import type { ChatMessageController } from "../../../api/controllers/ChatMessageController.ts";
import type { ChatRoomController } from "../../../api/controllers/ChatRoomController.ts";
import type {
  ChatMessageResource,
  ChatReactionEmoji,
  ChatRoomResource,
  ChatServerFrame,
} from "../../../schemas/index.ts";
import { activeChatRoomAtom } from "../atoms/activeChatRoomAtom.ts";
import { offeredAgents } from "../helpers/offeredAgents.ts";
import { reachesBot } from "../helpers/reachesBot.ts";
import { orderRooms } from "../helpers/roomOrder.ts";
import { useChatInspector } from "../hooks/useChatInspector.ts";
import {
  lastRoomFor,
  rememberLastRoom,
  useChatRooms,
} from "../hooks/useChatRooms.ts";
import { useRoomMessages } from "../hooks/useRoomMessages.ts";
import { ChatFeedHub } from "../services/ChatFeedHub.ts";
import { ChatUnread } from "../services/ChatUnread.ts";
import type {
  ChatMentionCandidate,
  ChatPendingFile,
  ChatReplyDraft,
} from "./ChatComposer.tsx";
import Conversation from "./Conversation.tsx";
import NewDirectMessageDialog from "./NewDirectMessageDialog.tsx";
import NewRoomDialog from "./NewRoomDialog.tsx";
import RoomList from "./RoomList.tsx";
import RoomMembersPanel from "./RoomMembersPanel.tsx";

/**
 * How long "is typing" stays without a new frame, and how often a typing
 * member's page sends one.
 */
const TYPING_FOR_MS = 6000;
const TYPING_EVERY_MS = 3000;

/**
 * The Chat page (#E161, #Q3929, #Q5578): on desktop, the room list lives in
 * the project sidebar (`ChatSidebar`) and the page draws the conversation and
 * its Folio-style inspector pane side by side on the page background. On a
 * phone, `/<project>/chat` keeps the full-screen room list and the
 * conversation as two screens.
 */
const ChatPage = () => {
  const { tr } = useI18n();
  const router = useRouter();
  const state = useRouterState();
  const routeName = state.name ?? "";
  const roomName =
    routeName === "projectChatRoom"
      ? (state.params.room as string | undefined)
      : undefined;
  const auth = useAuth();
  const me = auth.user?.id;
  const isMobile = useIsMobile();
  const users = useProjectUsers();
  const roomsApi = useClient<ChatRoomController>();
  const messagesApi = useClient<ChatMessageController>();
  const agentsApi = useClient<BotController>();
  const queries = useQueryClient();
  const hub = useInject(ChatFeedHub);
  const feed = useInject(MemberFeedHub);
  const unreadBadge = useInject(ChatUnread);
  const dateTime = useInject(DateTimeProvider);
  const consent = useInject(BotConsent);
  const inspector = useChatInspector();
  const [creating, setCreating] = useState(false);
  const [startingDirect, setStartingDirect] = useState(false);
  const [scrollToMessage, setScrollToMessage] = useState<
    { roomId: string; id: string; nonce: number } | undefined
  >(undefined);

  const chat = useChatRooms();
  const {
    projectId,
    projectSlug,
    rooms,
    roomsLoading,
    unread,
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
  } = chat;

  const directCandidatesQuery = useQuery(
    {
      key: ["chat-direct-candidates", projectId],
      staleTime: [1, "minute"],
      enabled: startingDirect && projectId > 0,
      handler: () =>
        roomsApi.listChatDirectCandidates({ params: { projectId } }),
    },
    [roomsApi, projectId, startingDirect],
  );
  const allowedDirectIds = directCandidatesQuery.data?.userIds
    ? new Set(directCandidatesQuery.data.userIds)
    : undefined;
  const directCandidates = allowedDirectIds
    ? users.filter((user) => user.id !== me && allowedDirectIds.has(user.id))
    : [];

  // Keep `room` unset on desktop `/<project>/chat` until the redirect above
  // lands on the remembered or fallback room so `fallbackRoom` never briefly
  // mounts, marks read, or overwrites `rememberLastRoom`.
  const room: ChatRoomResource | undefined = roomName
    ? rooms.find((it) => it.name === roomName)
    : undefined;

  const dockedInspector = !isMobile && !inspector.drawer;
  const referencePanel = useInspectorReference({
    surface: "chat",
    projectId,
    projectSlug,
    enabled: dockedInspector,
    scopeKey: room?.id,
    onOpen: () => inspector.setOpen(true),
  });
  useEffect(() => unreadBadge.hold(), [unreadBadge]);

  // The room on screen, by id, for the chime (#Q5651): a message in it is
  // already being read. Cleared when no room is open or the page goes.
  const alepha = useAlepha();
  useEffect(() => {
    alepha.store.set(
      activeChatRoomAtom,
      room?.id ? { projectId, roomId: room.id } : {},
    );
    return () => {
      alepha.store.set(activeChatRoomAtom, {});
    };
  }, [projectId, room?.id]);

  // On desktop, landing on `/<project>/chat` with no `:room` replaces the URL
  // with the last opened unarchived room for this project, else the first room
  // in list order (#Q5578). On phone, `/<project>/chat` stays the room-list screen.
  const regularOrdered = orderRooms(
    rooms.filter((it) => !it.direct),
    unread,
    { filter: "all" },
  );
  const fallbackRoom = regularOrdered[0] ?? rooms[0];

  // Guard on `routeName === "projectChat"`: `useRouterState` is a global store
  // that updates to the destination route before `NestedView` unmounts the
  // outgoing page, so checking `!roomName` alone bounces any navigation away
  // from `/chat/:room` (such as switching to Project or Agents) right back to
  // Chat (#Q5604).
  useEffect(() => {
    if (
      isMobile ||
      routeName !== "projectChat" ||
      roomName ||
      roomsLoading ||
      !projectSlug ||
      !fallbackRoom
    ) {
      return;
    }
    const rememberedName = lastRoomFor(projectSlug);
    const remembered = rememberedName
      ? rooms.find((it) => it.name === rememberedName && !it.archivedAt)
      : undefined;
    const target = remembered ?? fallbackRoom;
    void router.push("projectChatRoom", {
      params: { projectSlug, room: target.name },
      replace: true,
    });
  }, [
    isMobile,
    routeName,
    roomName,
    roomsLoading,
    projectSlug,
    fallbackRoom,
    rooms,
    router,
  ]);

  useEffect(() => {
    if (
      !isMobile &&
      routeName === "projectChatRoom" &&
      projectSlug &&
      roomName &&
      room
    ) {
      rememberLastRoom(projectSlug, room.name);
    }
  }, [isMobile, routeName, projectSlug, roomName, room?.name]);

  useEffect(() => {
    if (!inspector.drawer || !inspector.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") inspector.setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspector.drawer, inspector.open, inspector.setOpen]);

  const roomCrumb = room
    ? room.direct
      ? displayName(
          users.find((user) => user.id === room.direct!.userId),
          room.direct.handle ?? tr("chat.message.removedMember"),
        )
      : `#${room.name}`
    : undefined;
  // The room's own bar names it (#Q6115).
  usePageCrumb(state.name ?? "", roomCrumb, { onPage: true });

  const { data: memberPage } = useQuery(
    {
      key: ["chat-room-members", room?.id],
      enabled: !!room,
      keepPreviousData: true,
      handler: () =>
        roomsApi.listChatRoomMembers({
          params: { projectId, roomId: room!.id },
        }),
      // A room deleted or left mid-flight answers 404 while the room list
      // catches up: keep it out of the error toaster (#Q5652).
      onError: () => {},
    },
    [roomsApi, projectId, room?.id],
  );

  const conversation = useRoomMessages(projectId, room?.id);

  // Who is typing in the open room, each until a few seconds pass or
  // their message arrives. Never stored.
  const [typing, setTyping] = useState<
    Array<{ userId: string; until: number }>
  >([]);
  useEffect(() => {
    if (typing.length === 0) return;
    const next = Math.min(...typing.map((it) => it.until));
    const timer = setTimeout(
      () => {
        const now = dateTime.nowMillis();
        setTyping((held) => held.filter((it) => it.until > now));
      },
      Math.max(next - dateTime.nowMillis(), 0) + 50,
    );
    return () => clearTimeout(timer);
  }, [typing]);

  // The page's frames come from the one feed at the layout's root.
  const onFrame = useRef<(frame: ChatServerFrame) => void>(() => {});
  onFrame.current = (frame) => {
    if (frame.projectId !== projectId) return;
    if (frame.type === "typing") {
      if (frame.roomId !== room?.id || frame.userId === me) return;
      const until = dateTime.nowMillis() + TYPING_FOR_MS;
      setTyping((held) => [
        ...held.filter((it) => it.userId !== frame.userId),
        { userId: frame.userId, until },
      ]);
      return;
    }
    conversation.apply(frame);
    if (frame.type === "message.created") {
      const author = frame.message.authorId;
      setTyping((held) => held.filter((it) => it.userId !== author));
    }
    if (
      frame.type === "message.deleted" ||
      frame.type === "message.updated" ||
      (frame.type === "message.created" && frame.message.attachments.length > 0)
    ) {
      feed.refresh(["chat-room-files", projectId, frame.roomId]);
    }
    if (
      frame.type === "message.deleted" ||
      frame.type === "message.updated" ||
      (frame.type === "message.created" && frame.message.references.length > 0)
    ) {
      feed.refresh(["chat-room-links", projectId, frame.roomId]);
    }
    refreshLists();
    if (frame.type === "room.changed") {
      feed.refresh(["chat-room-members", frame.roomId]);
    }
  };
  const onResync = useRef<() => void>(() => {});
  onResync.current = () => {
    refreshLists();
    conversation.resync();
    if (room) {
      feed.refresh(["chat-room-files", projectId, room.id]);
      feed.refresh(["chat-room-links", projectId, room.id]);
    }
  };
  useEffect(() => {
    const off = [
      hub.onFrame((frame) => onFrame.current(frame)),
      hub.onResync(() => onResync.current()),
    ];
    return () => {
      for (const unsubscribe of off) unsubscribe();
    };
  }, [hub]);

  // "Is typing", sent at most every few seconds while the member types.
  const lastTyping = useRef(0);
  const onTyping = () => {
    if (!room) return;
    const now = dateTime.nowMillis();
    if (now - lastTyping.current < TYPING_EVERY_MS) return;
    lastTyping.current = now;
    hub.send({ type: "typing", projectId, roomId: room.id });
  };

  // Opening a room, and every message that arrives while it is open and
  // the tab is seen, marks it read.
  const markRead = useAction<[roomId: string, messageId: string], void>(
    {
      handler: async (_context, roomId, messageId) => {
        await messagesApi.markChatRoomRead({
          params: { projectId, roomId },
          body: { messageId },
        });
        queries.invalidate(unreadKey);
        queries.invalidate([DOCK_UNREAD_KEY]);
        queries.invalidate([DOCK_STATUS_KEY]);
      },
      onError: () => {},
    },
    [messagesApi, projectId, queries, unreadKey],
  );
  const newest = conversation.messages.findLast(
    (message) => !conversation.sending.has(message.id),
  )?.id;
  const marked = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!room || !newest || newest === marked.current) return;
    if (
      typeof document !== "undefined" &&
      document.visibilityState !== "visible"
    ) {
      return;
    }
    marked.current = newest;
    void markRead.run(room.id, newest);
  }, [room?.id, newest]);

  const sendMessage = useAction<
    [
      roomId: string,
      body: string,
      attachments: string[],
      key: string,
      reply: ChatReplyDraft | undefined,
    ],
    void
  >(
    {
      handler: async (_context, roomId, body, attachments, key, reply) => {
        const message = await messagesApi.sendChatMessage({
          params: { projectId, roomId },
          body: {
            ...(body ? { body } : {}),
            ...(attachments.length ? { attachments } : {}),
            idempotencyKey: key,
            ...(reply ? { replyTo: reply.message.id, ping: !!reply.ping } : {}),
          },
        });
        conversation.add(message);
        queries.invalidate(["chat-room-files", projectId, roomId]);
        queries.invalidate(["chat-room-links", projectId, roomId]);
        refreshLists();
      },
    },
    [messagesApi, projectId, conversation.add, refreshLists],
  );

  const send = async (
    body: string,
    files: ChatPendingFile[],
    key: string,
    reply?: ChatReplyDraft,
  ): Promise<boolean> => {
    if (!room) return false;
    if (reachesBot(body, agents, reply) && !(await consent.ask())) return false;
    const local = conversation.pend({
      roomId: room.id,
      authorId: me,
      body,
      files,
      idempotencyKey: key,
      replyTo: reply?.message,
    });
    const result = await sendMessage.run(
      room.id,
      body,
      files.map((file) => file.id),
      key,
      reply,
    );
    conversation.settle(local);
    return result.ok;
  };

  const uploadFile = useAction<[file: File], ChatPendingFile>(
    {
      handler: async (_context, file) => {
        const uploaded = await messagesApi.uploadChatAttachment({
          params: { projectId },
          body: { file },
        });
        return {
          id: uploaded.id,
          name: uploaded.name,
          mimeType: uploaded.mimeType,
          size: uploaded.size,
        };
      },
    },
    [messagesApi, projectId],
  );

  const react = useAction<
    [message: ChatMessageResource, emoji: ChatReactionEmoji],
    void
  >(
    {
      handler: async (_context, message, emoji) => {
        const updated = await messagesApi.toggleChatReaction({
          params: { projectId, roomId: message.roomId, messageId: message.id },
          body: { emoji },
        });
        conversation.add(updated);
      },
    },
    [messagesApi, projectId, conversation.add],
  );

  const editMessage = useAction<
    [message: ChatMessageResource, body: string],
    void
  >(
    {
      handler: async (_context, message, body) => {
        const updated = await messagesApi.editChatMessage({
          params: { projectId, roomId: message.roomId, messageId: message.id },
          body: { body },
        });
        conversation.add(updated);
        queries.invalidate(["chat-room-links", projectId, message.roomId]);
      },
    },
    [messagesApi, projectId, conversation.add, queries],
  );

  const deleteMessage = useAction<[message: ChatMessageResource], void>(
    {
      handler: async (_context, message) => {
        await messagesApi.deleteChatMessage({
          params: { projectId, roomId: message.roomId, messageId: message.id },
        });
        conversation.apply({
          type: "message.deleted",
          projectId,
          roomId: message.roomId,
          messageId: message.id,
        });
        queries.invalidate(["chat-room-files", projectId, message.roomId]);
        queries.invalidate(["chat-room-links", projectId, message.roomId]);
        refreshLists();
      },
    },
    [messagesApi, projectId, conversation.apply, refreshLists],
  );

  const { data: agentPage } = useQuery(
    {
      key: ["bots", projectId],
      enabled: projectId > 0,
      handler: () => agentsApi.listBots({ params: { projectId } }),
    },
    [agentsApi, projectId],
  );
  const agents = offeredAgents(agentPage);
  // A job-mode built-in (#E240) is never a room's bot.
  const roomBots = agentPage?.items.filter((bot) => bot.mode !== "job");
  const agentLabels = Object.fromEntries(
    agents.map((agent) => [agent.handle, agent.label]),
  );

  const decide = useAction<
    [message: ChatMessageResource, decision: "approve" | "deny"],
    void
  >(
    {
      handler: async (_context, message, decision) => {
        await messagesApi.decideBotCall({
          params: { projectId, roomId: message.roomId, messageId: message.id },
          body: { decision },
        });
      },
    },
    [messagesApi, projectId],
  );
  const [deciding, setDeciding] = useState<string | undefined>(undefined);

  const notifyLevel = useAction<[level: "mentions" | "muted"], void>(
    {
      handler: async (_context, level) => {
        if (!room) return;
        await messagesApi.setChatRoomNotifyLevel({
          params: { projectId, roomId: room.id },
          body: { level },
        });
        refreshLists();
      },
    },
    [messagesApi, projectId, room?.id, refreshLists],
  );

  const people: ChatMentionCandidate[] = room?.private
    ? (memberPage?.items ?? [])
        .filter((member) => member.userId !== me && member.name)
        .map((member) => ({
          handle: member.name!,
          label: member.label ?? member.name!,
        }))
    : users
        .filter((user) => user.id !== me)
        .map((user) => ({
          handle: mentionHandle(user),
          label: displayName(user),
        }));
  const candidates: ChatMentionCandidate[] = [
    ...(auth.has("ai:chat") ? agents : []),
    ...people,
  ];

  const mainPane = room ? (
    <Conversation
      room={room}
      onNotify={
        room.joined ? (level) => void notifyLevel.run(level) : undefined
      }
      roomActions={actionsFor(room)}
      onUnblock={
        room.direct && blocks.isBlocked(room.direct.userId)
          ? () => unblockDirect(room.direct!)
          : undefined
      }
      unblocking={blocks.busy}
      onOpenInspectorDrawer={
        isMobile ? () => inspector.setOpen(true) : undefined
      }
      projectId={projectId}
      projectSlug={projectSlug}
      me={me}
      users={users}
      members={(memberPage?.items ?? []).map((member) => member.userId)}
      messages={conversation.messages}
      revision={conversation.revision}
      sending={conversation.sending}
      hasMore={conversation.hasMore}
      loading={conversation.loading}
      canWrite={messagesApi.sendChatMessage.can()}
      canManage={canManage}
      candidates={candidates}
      onEdit={async (message, body) =>
        (await editMessage.run(message, body)).ok
      }
      onDelete={async (message) => {
        await deleteMessage.run(message);
      }}
      onLoadOlder={conversation.loadOlder}
      onSend={send}
      onUpload={async (file) => {
        const result = await uploadFile.run(file);
        return result.ok ? result.value : undefined;
      }}
      onReact={(message, emoji) => void react.run(message, emoji)}
      agentLabels={agentLabels}
      bots={roomBots}
      deciding={deciding}
      onDecide={(message, decision) => {
        setDeciding(message.id);
        void decide
          .run(message, decision)
          .finally(() => setDeciding(undefined));
      }}
      onBack={isMobile ? () => openRoom() : undefined}
      typing={typing.map((it) => it.userId)}
      onTyping={onTyping}
      scrollToMessage={
        scrollToMessage?.roomId === room.id ? scrollToMessage : undefined
      }
      onReferenceClick={dockedInspector ? referencePanel.openHref : undefined}
    />
  ) : roomsLoading ? (
    <div className="h-full flex-1" data-testid="chat-pane-loading" />
  ) : (
    <div className="flex h-full flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
      <MessagesSquare className="text-muted-foreground size-8" />
      <p className="text-muted-foreground max-w-md text-sm">
        {roomName ? tr("chat.room.notFound") : tr("chat.page.pick")}
      </p>
    </div>
  );

  const jumpToMessage = (messageId: string) => {
    if (!room) return;
    setScrollToMessage((prev) => ({
      roomId: room.id,
      id: messageId,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
    if (isMobile || inspector.drawer) {
      inspector.setOpen(false);
    }
  };

  const inspectorPanel =
    room && inspector.open ? (
      <RoomMembersPanel
        room={room}
        projectId={projectId}
        projectSlug={projectSlug}
        me={me}
        canManage={canManage}
        users={users}
        members={memberPage?.items ?? []}
        agents={memberPage?.agents ?? []}
        agentLabels={agentLabels}
        bots={roomBots}
        onClose={() => {
          referencePanel.close();
          inspector.setOpen(false);
        }}
        onJumpToMessage={jumpToMessage}
        reference={referencePanel.active}
        onBackReference={referencePanel.close}
        onOpenReference={dockedInspector ? referencePanel.openHref : undefined}
      />
    ) : undefined;

  if (isMobile) {
    return (
      <div
        data-testid="chat-workspace"
        className="bg-background relative h-full min-h-0"
      >
        {inspectorPanel ? (
          <div className="bg-background absolute inset-0 z-20 flex [&>aside]:w-full [&>aside]:border-l-0">
            {inspectorPanel}
          </div>
        ) : room ? (
          mainPane
        ) : (
          <>
            <RoomList
              variant="page"
              onCreate={canCreate ? () => setCreating(true) : undefined}
              canOpenDirect={canOpenDirect}
              onNewDirect={
                canOpenDirect ? () => setStartingDirect(true) : undefined
              }
              rooms={rooms}
              unread={unread}
              users={users}
              selectedId={undefined}
              loading={roomsLoading}
              onOpen={openRoom}
              actionsFor={actionsFor}
              onReorder={
                canManage
                  ? (roomIds) => void reorderRooms.run(roomIds)
                  : undefined
              }
            />
            <NewRoomDialog
              open={creating}
              projectId={projectId}
              onOpenChange={setCreating}
              onCreated={(created) => openRoom(created)}
            />
            <NewDirectMessageDialog
              open={startingDirect}
              onOpenChange={setStartingDirect}
              members={directCandidates}
              busy={openDirect.loading}
              onPick={async (userId) => {
                const result = await openDirect.run(userId);
                if (result.ok) {
                  openRoom(result.value);
                  return true;
                }
                return false;
              }}
            />
          </>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="chat-workspace"
      className="bg-background relative flex h-full min-h-0 flex-1 overflow-hidden"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{mainPane}</div>
      {room && !inspector.open && (
        <PaneRail
          side="right"
          label={tr("chat.room.panel.open")}
          onExpand={inspector.toggle}
          data-testid="chat-inspector-rail"
        />
      )}
      {inspectorPanel && (
        <>
          {inspector.drawer && (
            <div
              aria-hidden="true"
              className="absolute inset-0 z-10 bg-black/20"
              onClick={() => inspector.setOpen(false)}
            />
          )}
          <div
            className={
              inspector.drawer
                ? "bg-background absolute inset-y-0 right-0 z-20 flex shadow-lg"
                : "contents"
            }
          >
            {inspectorPanel}
          </div>
        </>
      )}
    </div>
  );
};

export default ChatPage;
