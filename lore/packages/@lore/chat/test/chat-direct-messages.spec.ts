import { ProjectSecurityService } from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { SchemaValidationError } from "alepha";
import { RankService } from "alepha/api/organizations";
import { HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  ChatMessageController,
  ChatRoomController,
  ChatRoomService,
} from "../src/api/index.ts";
import { ChatTestKit } from "./chatTestKit.ts";

describe("direct messages API (#Q5588)", () => {
  let kit: ChatTestKit;
  let rooms: ChatRoomController;
  let messages: ChatMessageController;
  let roomService: ChatRoomService;

  beforeEach(async () => {
    kit = await ChatTestKit.boot();
    rooms = kit.alepha.inject(ChatRoomController);
    messages = kit.alepha.inject(ChatMessageController);
    roomService = kit.alepha.inject(ChatRoomService);
  });

  afterEach(async () => {
    await kit.stop();
  });

  const status = async (call: Promise<unknown>): Promise<number> => {
    try {
      await call;
      return 200;
    } catch (error) {
      if (error instanceof HttpError) return error.status;
      if (error instanceof SchemaValidationError) return 400;
      throw error;
    }
  };

  it("returns one room for the pair regardless of who opens it or under concurrent opens", async ({
    expect,
  }) => {
    const [first, second] = await Promise.all([
      rooms.openDirectChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { userId: kit.member.id },
        },
        { user: kit.owner },
      ),
      rooms.openDirectChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { userId: kit.owner.id },
        },
        { user: kit.member },
      ),
    ]);

    expect(first.data.id).toBe(second.data.id);
    expect(first.data.private).toBe(true);
    expect(first.data.name).toMatch(/^dm-/);
    expect(first.data.direct?.userId).toBe(kit.member.id);
    expect(second.data.direct?.userId).toBe(kit.owner.id);

    const again = await rooms.openDirectChatRoom.fetch(
      {
        params: { projectId: kit.projectId },
        body: { userId: kit.member.id },
      },
      { user: kit.owner },
    );
    expect(again.data.id).toBe(first.data.id);
  });

  it("answers 404 when opening a direct room with self, a stranger, or an unknown user", async ({
    expect,
  }) => {
    const params = { projectId: kit.projectId };
    expect(
      await status(
        rooms.openDirectChatRoom.fetch(
          { params, body: { userId: kit.owner.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);
    expect(
      await status(
        rooms.openDirectChatRoom.fetch(
          { params, body: { userId: kit.stranger.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);
    expect(
      await status(
        rooms.openDirectChatRoom.fetch(
          {
            params,
            body: { userId: "00000000-0000-0000-0000-000000000099" },
          },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);
  });

  it("hides direct rooms from every third member and answers 404 on read and send", async ({
    expect,
  }) => {
    const dm = (
      await rooms.openDirectChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { userId: kit.viewer.id },
        },
        { user: kit.member },
      )
    ).data;

    // Owner is not in the pair: must not list, read or send, despite chat:manage.
    const ownerList = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items;
    expect(ownerList.some((it) => it.id === dm.id)).toBe(false);

    const memberList = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.member },
      )
    ).data.items;
    const listed = memberList.find((it) => it.id === dm.id);
    expect(listed?.direct?.userId).toBe(kit.viewer.id);

    const params = { projectId: kit.projectId, roomId: dm.id };
    expect(
      await status(rooms.getChatRoom.fetch({ params }, { user: kit.owner })),
    ).toBe(404);
    expect(
      await status(
        messages.listChatMessages.fetch({ params }, { user: kit.owner }),
      ),
    ).toBe(404);
    expect(
      await status(
        messages.sendChatMessage.fetch(
          { params, body: { body: "intrusion" } },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);
  });

  it("refuses rename, invite, remove, leave, archive, unarchive and reorder on a direct room", async ({
    expect,
  }) => {
    const dm = (
      await rooms.openDirectChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { userId: kit.member.id },
        },
        { user: kit.owner },
      )
    ).data;
    const params = { projectId: kit.projectId, roomId: dm.id };
    const auth = { user: kit.owner };

    expect(
      await status(
        rooms.renameChatRoom.fetch({ params, body: { name: "pair" } }, auth),
      ),
    ).toBe(400);
    expect(
      await status(
        rooms.inviteChatRoomMember.fetch(
          { params, body: { userId: kit.viewer.id } },
          auth,
        ),
      ),
    ).toBe(400);
    expect(
      await status(
        rooms.removeChatRoomMember.fetch(
          { params: { ...params, userId: kit.member.id } },
          auth,
        ),
      ),
    ).toBe(400);
    expect(await status(rooms.leaveChatRoom.fetch({ params }, auth))).toBe(400);
    expect(await status(rooms.archiveChatRoom.fetch({ params }, auth))).toBe(
      400,
    );
    expect(await status(rooms.unarchiveChatRoom.fetch({ params }, auth))).toBe(
      400,
    );
    expect(
      await status(
        rooms.reorderChatRooms.fetch(
          { params: { projectId: kit.projectId }, body: { roomIds: [dm.id] } },
          auth,
        ),
      ),
    ).toBe(400);
  });

  it("counts direct messages as mentions in unread counts and archives them on leaveProject", async ({
    expect,
  }) => {
    const dm = (
      await rooms.openDirectChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { userId: kit.member.id },
        },
        { user: kit.owner },
      )
    ).data;

    await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: dm.id },
        body: { body: "Hey there, no explicit at-mention" },
      },
      { user: kit.owner },
    );

    const memberUnread = (
      await messages.getChatUnreadCounts.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.member },
      )
    ).data.items;
    const row = memberUnread.find((it) => it.roomId === dm.id);
    expect(row?.unread).toBe(1);
    expect(row?.mentions).toBe(1);
    expect(row?.notifyLevel).toBe("mentions");

    // Member leaves the project: direct room is archived, stays readable for owner, refuses writes.
    await roomService.leaveProject(kit.projectId, kit.member.id);

    const after = (
      await rooms.getChatRoom.fetch(
        { params: { projectId: kit.projectId, roomId: dm.id } },
        { user: kit.owner },
      )
    ).data;
    expect(after.archivedAt).toBeTruthy();
    expect(after.direct?.userId).toBe(kit.member.id);

    const history = (
      await messages.listChatMessages.fetch(
        { params: { projectId: kit.projectId, roomId: dm.id } },
        { user: kit.owner },
      )
    ).data.items;
    expect(history).toHaveLength(1);

    expect(
      await status(
        messages.sendChatMessage.fetch(
          {
            params: { projectId: kit.projectId, roomId: dm.id },
            body: { body: "After leave" },
          },
          { user: kit.owner },
        ),
      ),
    ).toBe(409);
  });

  it("lists direct message candidates holding chat:read and excludes self and members without chat:read (#Q5589)", async ({
    expect,
  }) => {
    const noChat = await kit.user();
    const security = kit.alepha.inject(ProjectSecurityService);
    const ranks = kit.alepha.inject(RankService);
    const organizationId = await security.organizationIdOf(kit.projectId);
    await ranks.save(
      organizationId,
      {
        key: "silent",
        name: "Silent",
        permissions: ["project:read", "quest:read"],
      },
      kit.owner,
    );
    await createTestMemberByProjectId(kit.alepha, kit.projectId, noChat.id, {
      rank: "silent",
    });

    const candidates = (
      await rooms.listChatDirectCandidates.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.userIds;

    expect(candidates).toContain(kit.member.id);
    expect(candidates).toContain(kit.viewer.id);
    expect(candidates).not.toContain(kit.owner.id);
    expect(candidates).not.toContain(noChat.id);
    expect(candidates).not.toContain(kit.stranger.id);
  });
});
