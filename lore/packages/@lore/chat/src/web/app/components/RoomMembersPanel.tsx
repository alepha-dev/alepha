import { Button, PaneTabs, PaneTabsPanel, UserAvatar } from "@alepha/ui";
import {
  displayName,
  type InspectorReference,
  InspectorReferencePane,
  InspectorSection,
  ProjectUserCard,
  type ProjectUser,
} from "@lore/core/web";
import { useAction, useClient } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { PanelRightClose, Plus } from "lucide-react";
import { useState } from "react";

import type { ChatRoomController } from "../../../api/controllers/ChatRoomController.ts";
import type {
  BotResource,
  ChatRoomBotResource,
  ChatRoomResource,
} from "../../../schemas/index.ts";
import BotAvatar from "./BotAvatar.tsx";
import BotCard from "./BotCard.tsx";
import BotMark from "./BotMark.tsx";
import RoomFilesTab from "./RoomFilesTab.tsx";
import RoomInviteDialog from "./RoomInviteDialog.tsx";
import RoomLinksTab from "./RoomLinksTab.tsx";

export interface RoomMembersPanelProps {
  room: ChatRoomResource;
  projectId: number;
  projectSlug: string;
  me?: string;
  /**
   * `chat:manage`: removes anyone from a private room.
   */
  canManage: boolean;
  users: ProjectUser[];
  members: Array<{ userId: string }>;
  /**
   * The agents that have answered in the room (#Q4268), listed after the
   * people with the badge their messages carry.
   */
  agents?: ChatRoomBotResource[];
  /**
   * The page's names for the agents it offers, by handle: `@lore`'s own.
   */
  agentLabels?: Record<string, string>;
  /**
   * Project bots (`["bots", projectId]`), used to populate
   * metadata on clickable bot profile cards (#Q5616).
   */
  bots?: BotResource[];
  onClose: () => void;
  /**
   * Scrolls the conversation to the message that shared a file (#Q5602).
   */
  onJumpToMessage?: (messageId: string) => void;
  /**
   * Active `#Q`, `#F` or `#E` read view occupying the inspector pane (#Q5583).
   */
  reference?: InspectorReference;
  onBackReference?: () => void;
  onOpenReference?: (href: string) => boolean;
}

/** The panes in the order their segments are drawn: the slide's direction. */
const ROOM_PANES = ["members", "files", "links"] as const;

/**
 * The right column of the Chat page (#E161, #Q3955): who is in the room,
 * with invite (a full-width `+` opening a dialog, #Q4267) and remove on a
 * private one. Nothing else: join, leave,
 * rename and archive are the room row's "..." menu, the notify level the
 * bell in the room's header.
 */
const RoomMembersPanel = (props: RoomMembersPanelProps) => {
  const { tr } = useI18n();
  const rooms = useClient<ChatRoomController>();
  const { room, projectId } = props;
  const params = { projectId, roomId: room.id };
  const invalidates = [
    ["chat-rooms", projectId],
    ["chat-room-members", room.id],
  ];
  const userById = new Map(props.users.map((user) => [user.id, user]));
  const memberIds = new Set(props.members.map((member) => member.userId));
  const manages =
    props.canManage || (!!props.me && room.createdBy === props.me);
  const writable = !room.archivedAt;
  const [inviting, setInviting] = useState(false);

  const invite = useAction<[userId: string], void>(
    {
      handler: async (_context, userId) =>
        void (await rooms.inviteChatRoomMember({ params, body: { userId } })),
      invalidates,
    },
    [rooms, room.id],
  );
  const remove = useAction<[userId: string], void>(
    {
      handler: async (_context, userId) =>
        void (await rooms.removeChatRoomMember({
          params: { ...params, userId },
        })),
      invalidates,
    },
    [rooms, room.id],
  );

  const invitable = props.users.filter((user) => !memberIds.has(user.id));
  const busy = invite.loading || remove.loading;
  // The member whose removal runs: their button spins, the others wait.
  const [removingId, setRemovingId] = useState<string>();
  const [activeTab, setActiveTab] = useState<"members" | "files" | "links">(
    "members",
  );
  const agents = props.agents ?? [];
  const canInvite =
    room.private &&
    !room.direct &&
    room.joined &&
    writable &&
    invitable.length > 0;

  return (
    <aside
      aria-label={tr("chat.room.panel")}
      data-testid="chat-room-panel"
      className="border-border flex h-full min-h-0 w-[320px] flex-none flex-col overflow-hidden border-l"
    >
      {props.reference ? (
        <InspectorReferencePane
          reference={props.reference}
          onBack={props.onBackReference ?? (() => {})}
          onOpenReference={props.onOpenReference}
          onClose={props.onClose}
          closeLabel={tr("chat.room.panel.close")}
        />
      ) : (
        <>
          <PaneTabs
            aria-label={tr("chat.room.panel")}
            value={activeTab}
            onChange={setActiveTab}
            tabs={[
              { id: "members", label: tr("chat.room.members") },
              { id: "files", label: tr("chat.room.files") },
              { id: "links", label: tr("chat.room.links") },
            ]}
            trailing={
              <Button
                type="button"
                variant="minimal"
                size="icon-sm"
                aria-label={tr("chat.room.panel.close")}
                title={tr("chat.room.panel.close")}
                data-testid="chat-inspector-collapse"
                onClick={props.onClose}
              >
                <PanelRightClose className="size-3.5" />
              </Button>
            }
          />

          <PaneTabsPanel
            tabs={ROOM_PANES}
            value={activeTab}
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-3.5"
          >
            {activeTab === "files" ? (
              <RoomFilesTab
                projectId={projectId}
                roomId={room.id}
                users={props.users}
                agentLabels={props.agentLabels}
                onJumpToMessage={props.onJumpToMessage}
              />
            ) : activeTab === "links" ? (
              <RoomLinksTab
                projectId={projectId}
                projectSlug={props.projectSlug}
                roomId={room.id}
                onOpenReference={props.onOpenReference}
              />
            ) : (
              <>
                <InspectorSection
                  title={tr("chat.room.people")}
                  action={
                    canInvite ? (
                      <Button
                        variant="minimal"
                        size="icon-xs"
                        aria-label={tr("chat.room.invite")}
                        title={tr("chat.room.invite")}
                        data-testid="chat-room-invite"
                        disabled={busy}
                        onClick={() => setInviting(true)}
                      >
                        <Plus className="size-3.5" />
                      </Button>
                    ) : undefined
                  }
                >
                  <ul className="flex flex-col" data-testid="chat-room-members">
                    {props.members.map((member) => {
                      const user = userById.get(member.userId);
                      const memberName = displayName(
                        user,
                        tr("chat.message.removedMember"),
                      );
                      return (
                        <li
                          key={member.userId}
                          className="flex min-h-[30px] items-center gap-2.5 text-[13px]"
                        >
                          <ProjectUserCard
                            user={user}
                            side="left"
                            align="start"
                            triggerClassName="flex min-w-0 flex-1 items-center gap-2.5 hover:underline"
                            fallback={
                              <span className="flex min-w-0 flex-1 items-center gap-2.5">
                                <UserAvatar
                                  public
                                  user={user}
                                  alt=""
                                  className="size-6"
                                />
                                <span className="min-w-0 flex-1 truncate">
                                  {memberName}
                                </span>
                              </span>
                            }
                          >
                            <UserAvatar
                              public
                              user={user}
                              alt=""
                              className="size-6"
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {memberName}
                            </span>
                          </ProjectUserCard>
                          {room.private &&
                            !room.direct &&
                            manages &&
                            member.userId !== props.me &&
                            writable && (
                              <Button
                                variant="minimal"
                                size="xs"
                                disabled={busy}
                                loading={
                                  remove.loading && removingId === member.userId
                                }
                                onClick={() => {
                                  setRemovingId(member.userId);
                                  void remove
                                    .run(member.userId)
                                    .finally(() => setRemovingId(undefined));
                                }}
                              >
                                {tr("chat.room.remove")}
                              </Button>
                            )}
                        </li>
                      );
                    })}
                  </ul>
                </InspectorSection>

                {agents.length > 0 && (
                  <InspectorSection title={tr("chat.room.bots")} separator>
                    <ul className="flex flex-col" data-testid="chat-room-bots">
                      {agents.map((agent) => {
                        const name =
                          agent.name ??
                          props.agentLabels?.[agent.handle] ??
                          agent.handle;
                        const matchedAgent = props.bots?.find((candidate) =>
                          agent.agentId
                            ? candidate.id === agent.agentId
                            : candidate.builtin ||
                              candidate.handle === agent.handle,
                        );
                        return (
                          <li
                            key={agent.agentId ?? agent.handle}
                            data-testid="chat-room-agent"
                            className="flex min-h-[30px] items-center gap-2.5 text-[13px]"
                          >
                            <BotCard
                              name={name}
                              handle={agent.handle}
                              sprite={agent.sprite}
                              builtin={!agent.agentId}
                              agent={matchedAgent}
                              side="left"
                              align="start"
                              triggerClassName="flex min-w-0 items-center gap-2.5 hover:underline"
                            >
                              <BotAvatar
                                name={name}
                                sprite={agent.sprite}
                                builtin={
                                  agent.agentId ? undefined : agent.handle
                                }
                                className="size-6 rounded-md"
                              />
                              <span className="min-w-0 truncate">{name}</span>
                            </BotCard>
                            <BotMark />
                            <span className="flex-1" />
                          </li>
                        );
                      })}
                    </ul>
                  </InspectorSection>
                )}

                {canInvite && (
                  <RoomInviteDialog
                    open={inviting}
                    onOpenChange={setInviting}
                    invitable={invitable}
                    busy={busy}
                    onInvite={async (userId) => (await invite.run(userId)).ok}
                  />
                )}
              </>
            )}
          </PaneTabsPanel>
        </>
      )}
    </aside>
  );
};

export default RoomMembersPanel;
