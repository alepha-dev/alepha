import { ResourceRegistry } from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { SchemaValidationError } from "alepha";
import { FileService } from "alepha/api/files";
import { HttpError } from "alepha/server";
import { FileSystemProvider } from "alepha/system";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  ChatBuckets,
  ChatMessageController,
  ChatRoomController,
} from "../src/api/index.ts";
import { ChatRows, ChatTestKit, RecordingChatLive } from "./chatTestKit.ts";

/**
 * The room model of Chat (#E161, #Q3925): `general` once, open rooms for
 * every reader, private rooms for their members only, a 404 for anyone else
 * on every action, and the ranks: Viewer reads, Member writes, the creator
 * or `chat:manage` manages.
 */
describe("chat rooms", () => {
  let kit: ChatTestKit;
  let rooms: ChatRoomController;

  beforeEach(async () => {
    kit = await ChatTestKit.boot();
    rooms = kit.alepha.inject(ChatRoomController);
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
      // A body the schema refuses is a 400 over HTTP; `fetch` throws it
      // before the request is sent.
      if (error instanceof SchemaValidationError) return 400;
      throw error;
    }
  };

  const list = async (user: { id: string; roles: string[] }) =>
    (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user },
      )
    ).data.items.map((it) => it.name);

  const create = async (
    user: { id: string; roles: string[] },
    name: string,
    isPrivate = false,
  ) =>
    (
      await rooms.createChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { name, private: isPrivate },
        },
        { user },
      )
    ).data;

  it("gives a project with chat one general room, never a second", async ({
    expect,
  }) => {
    expect(await list(kit.owner)).toEqual(["general"]);

    for (const enabled of [false, true]) {
      await kit.capabilities.setCapability.fetch(
        {
          params: { projectId: kit.projectId, key: "chat" },
          body: { enabled },
        },
        { user: kit.owner },
      );
    }

    expect(await list(kit.owner)).toEqual(["general"]);
  });

  it("lists an open room to every reader and a private one to its members only", async ({
    expect,
  }) => {
    await create(kit.member, "design");
    await create(kit.member, "secret", true);

    expect(await list(kit.member)).toEqual(["design", "general", "secret"]);
    expect(await list(kit.viewer)).toEqual(["design", "general"]);
    expect(await list(kit.owner)).toEqual(["design", "general"]);
    expect(await status(list(kit.stranger))).toBe(403);
  });

  it("answers 404 on every action for a private room the caller is not in", async ({
    expect,
  }) => {
    const secret = await create(kit.member, "secret", true);
    const params = { projectId: kit.projectId, roomId: secret.id };
    const user = { user: kit.owner };

    const calls = [
      () => rooms.getChatRoom.fetch({ params }, user),
      () =>
        rooms.renameChatRoom.fetch({ params, body: { name: "renamed" } }, user),
      () => rooms.archiveChatRoom.fetch({ params }, user),
      () => rooms.unarchiveChatRoom.fetch({ params }, user),
      () => rooms.deleteChatRoom.fetch({ params }, user),
      () => rooms.joinChatRoom.fetch({ params }, user),
      () => rooms.leaveChatRoom.fetch({ params }, user),
      () => rooms.listChatRoomMembers.fetch({ params }, user),
      () =>
        rooms.inviteChatRoomMember.fetch(
          { params, body: { userId: kit.owner.id } },
          user,
        ),
      () =>
        rooms.removeChatRoomMember.fetch(
          { params: { ...params, userId: kit.member.id } },
          user,
        ),
    ];
    for (const call of calls) {
      expect(await status(call())).toBe(404);
    }
    // The same answer as a room that does not exist at all.
    expect(
      await status(
        rooms.getChatRoom.fetch(
          { params: { ...params, roomId: crypto.randomUUID() } },
          user,
        ),
      ),
    ).toBe(404);
  });

  it("lets a member invite into a private room, and the creator remove", async ({
    expect,
  }) => {
    const secret = await create(kit.member, "secret", true);
    const params = { projectId: kit.projectId, roomId: secret.id };

    await rooms.inviteChatRoomMember.fetch(
      { params, body: { userId: kit.owner.id } },
      { user: kit.member },
    );
    expect(await list(kit.owner)).toContain("secret");
    const members = await rooms.listChatRoomMembers.fetch(
      { params },
      { user: kit.owner },
    );
    expect(members.data.items.map((it) => it.userId).sort()).toEqual(
      [kit.member.id, kit.owner.id].sort(),
    );

    // Nobody outside the project can be put in, and the answer reveals
    // nothing about them.
    expect(
      await status(
        rooms.inviteChatRoomMember.fetch(
          { params, body: { userId: kit.stranger.id } },
          { user: kit.member },
        ),
      ),
    ).toBe(404);

    await rooms.removeChatRoomMember.fetch(
      { params: { ...params, userId: kit.owner.id } },
      { user: kit.member },
    );
    expect(await list(kit.owner)).not.toContain("secret");
    expect(
      await status(rooms.getChatRoom.fetch({ params }, { user: kit.owner })),
    ).toBe(404);
  });

  it("refuses a second room of the same name, whatever its case", async ({
    expect,
  }) => {
    await create(kit.member, "design");

    expect(await status(create(kit.owner, "Design"))).toBe(409);
    expect(await status(create(kit.owner, "not a name!"))).toBe(400);
  });

  it("lets the creator or chat:manage rename and archive, and nobody else", async ({
    expect,
  }) => {
    const room = await create(kit.member, "design");
    const params = { projectId: kit.projectId, roomId: room.id };

    // The owner holds chat:manage; a second member does not.
    const other = await kit.user();
    await createTestMemberByProjectId(kit.alepha, kit.projectId, other.id);

    expect(
      await status(
        rooms.renameChatRoom.fetch(
          { params, body: { name: "nope" } },
          { user: other },
        ),
      ),
    ).toBe(403);
    const renamed = await rooms.renameChatRoom.fetch(
      { params, body: { name: "design-review" } },
      { user: kit.member },
    );
    expect(renamed.data.name).toBe("design-review");

    const archived = await rooms.archiveChatRoom.fetch(
      { params },
      { user: kit.owner },
    );
    expect(archived.data.archivedAt).toBeDefined();
    const back = await rooms.unarchiveChatRoom.fetch(
      { params },
      { user: kit.member },
    );
    expect(back.data.archivedAt).toBeUndefined();
  });

  it("orders the room list for everyone, by chat:manage only", async ({
    expect,
  }) => {
    const design = await create(kit.member, "design");
    const releases = await create(kit.member, "releases");
    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items.find((it) => it.name === "general")!;
    const order = [releases.id, general.id, design.id];
    const params = { projectId: kit.projectId };

    // A member, even the rooms' creator, may not order the list.
    expect(
      await status(
        rooms.reorderChatRooms.fetch(
          { params, body: { roomIds: order } },
          { user: kit.member },
        ),
      ),
    ).toBe(403);

    await rooms.reorderChatRooms.fetch(
      { params, body: { roomIds: order } },
      { user: kit.owner },
    );
    // Every reader sees the positions the owner set.
    const seen = (
      await rooms.listChatRooms.fetch({ params }, { user: kit.viewer })
    ).data.items;
    const positionOf = (id: string) =>
      seen.find((it) => it.id === id)?.position;
    expect([releases.id, general.id, design.id].map(positionOf)).toEqual([
      0, 1, 2,
    ]);

    // A room twice, or one the caller cannot see, is refused, not guessed at.
    const secret = await create(kit.member, "secret", true);
    expect(
      await status(
        rooms.reorderChatRooms.fetch(
          { params, body: { roomIds: [design.id, design.id] } },
          { user: kit.owner },
        ),
      ),
    ).toBe(400);
    expect(
      await status(
        rooms.reorderChatRooms.fetch(
          { params, body: { roomIds: [secret.id] } },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);
  });

  it("lets a Viewer read open rooms, and join, create or invite nothing", async ({
    expect,
  }) => {
    const room = await create(kit.member, "design");
    const params = { projectId: kit.projectId, roomId: room.id };

    expect(
      (await rooms.getChatRoom.fetch({ params }, { user: kit.viewer })).data
        .name,
    ).toBe("design");
    expect(
      await status(rooms.joinChatRoom.fetch({ params }, { user: kit.viewer })),
    ).toBe(403);
    expect(await status(create(kit.viewer, "mine"))).toBe(403);

    // A member joins and leaves an open room.
    const joined = await rooms.joinChatRoom.fetch(
      { params },
      { user: kit.owner },
    );
    expect(joined.data.joined).toBe(true);
    await rooms.leaveChatRoom.fetch({ params }, { user: kit.owner });
    expect(
      (await rooms.getChatRoom.fetch({ params }, { user: kit.owner })).data
        .joined,
    ).toBe(false);
  });

  it("takes a member who leaves the project out of its rooms", async ({
    expect,
  }) => {
    const secret = await create(kit.member, "secret", true);
    await rooms.inviteChatRoomMember.fetch(
      {
        params: { projectId: kit.projectId, roomId: secret.id },
        body: { userId: kit.owner.id },
      },
      { user: kit.member },
    );

    await kit.projects.removeMember.fetch(
      { params: { id: kit.projectId, userId: kit.member.id } },
      { user: kit.owner },
    );

    const members = await rooms.listChatRoomMembers.fetch(
      { params: { projectId: kit.projectId, roomId: secret.id } },
      { user: kit.owner },
    );
    expect(members.data.items.map((it) => it.userId)).toEqual([kit.owner.id]);
  });

  it("adds no source to the spotlight search, which never learns who asks", async ({
    expect,
  }) => {
    // Core's search sources get the project and the needle, never the user,
    // and the same search is an agent tool: a room source there would list
    // private rooms to anyone (#Q3955). Rooms are found by the jump list.
    const kinds = kit.alepha.inject(ResourceRegistry).all();

    expect(
      kinds.filter(
        (kind) =>
          kind.kind !== "pull_request" &&
          (kind.kind.startsWith("chat") || kind.search),
      ),
    ).toEqual([]);
  });

  it("lets the creator or chat:manage delete a room, refuses others, and guards #general, DMs, and personal rooms (#Q5652)", async ({
    expect,
  }) => {
    const roomA = await create(kit.member, "temp-a");
    const roomB = await create(kit.member, "temp-b");
    const other = await kit.user();
    await createTestMemberByProjectId(kit.alepha, kit.projectId, other.id);

    // Another regular member and Viewer get 403.
    expect(
      await status(
        rooms.deleteChatRoom.fetch(
          { params: { projectId: kit.projectId, roomId: roomA.id } },
          { user: other },
        ),
      ),
    ).toBe(403);
    expect(
      await status(
        rooms.deleteChatRoom.fetch(
          { params: { projectId: kit.projectId, roomId: roomA.id } },
          { user: kit.viewer },
        ),
      ),
    ).toBe(403);

    // #general cannot be deleted, even by chat:manage.
    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items.find((it) => it.name === "general")!;
    expect(
      await status(
        rooms.deleteChatRoom.fetch(
          { params: { projectId: kit.projectId, roomId: general.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(400);

    // Direct message rooms cannot be deleted.
    const dm = (
      await rooms.openDirectChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { userId: kit.member.id },
        },
        { user: kit.owner },
      )
    ).data;
    expect(
      await status(
        rooms.deleteChatRoom.fetch(
          { params: { projectId: kit.projectId, roomId: dm.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(400);

    // Personal assistant rooms cannot be deleted via the room endpoint.
    const rows = kit.alepha.inject(ChatRows);
    const personal = await rows.rooms.create({
      projectId: kit.projectId,
      name: "personal-test",
      private: true,
      personalOf: kit.owner.id,
      createdBy: kit.owner.id,
    });
    await rows.members.create({ roomId: personal.id, userId: kit.owner.id });
    expect(
      await status(
        rooms.deleteChatRoom.fetch(
          { params: { projectId: kit.projectId, roomId: personal.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(400);

    // Creator can delete their own room.
    await rooms.deleteChatRoom.fetch(
      { params: { projectId: kit.projectId, roomId: roomA.id } },
      { user: kit.member },
    );
    expect(await list(kit.owner)).not.toContain("temp-a");

    // chat:manage (owner) can delete another member's room.
    await rooms.deleteChatRoom.fetch(
      { params: { projectId: kit.projectId, roomId: roomB.id } },
      { user: kit.owner },
    );
    expect(await list(kit.owner)).not.toContain("temp-b");
  });

  it("explicitly deletes messages, members, mentions, reactions, and attachment files and broadcasts room.changed (#Q5652)", async ({
    expect,
  }) => {
    const messages = kit.alepha.inject(ChatMessageController);
    const rows = kit.alepha.inject(ChatRows);
    const live = kit.alepha.inject(RecordingChatLive);
    const fs = kit.alepha.inject(FileSystemProvider);
    const files = kit.alepha.inject(FileService);

    const secret = await create(kit.member, "cleanup-room", true);
    await rooms.inviteChatRoomMember.fetch(
      {
        params: { projectId: kit.projectId, roomId: secret.id },
        body: { userId: kit.owner.id },
      },
      { user: kit.member },
    );

    const png = fs.createFile({
      name: "pic.png",
      type: "image/png",
      buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    });
    const uploaded = (
      await messages.uploadChatAttachment.fetch(
        { params: { projectId: kit.projectId }, body: { file: png } },
        { user: kit.member },
      )
    ).data;

    const sent = (
      await messages.sendChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId: secret.id },
          body: {
            body: `hi @${kit.owner.username}`,
            attachments: [uploaded.id],
          },
        },
        { user: kit.member },
      )
    ).data;
    await live.created(sent.id);

    await messages.toggleChatReaction.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: secret.id,
          messageId: sent.id,
        },
        body: { emoji: "👍" },
      },
      { user: kit.owner },
    );

    live.frames.length = 0;

    await rooms.deleteChatRoom.fetch(
      { params: { projectId: kit.projectId, roomId: secret.id } },
      { user: kit.member },
    );

    expect(
      await rows.rooms.findMany({ where: { id: { eq: secret.id } } }),
    ).toHaveLength(0);
    expect(
      await rows.members.findMany({ where: { roomId: { eq: secret.id } } }),
    ).toHaveLength(0);
    expect(
      await rows.messages.findMany({ where: { roomId: { eq: secret.id } } }),
    ).toHaveLength(0);
    expect(
      await rows.mentions.findMany({ where: { roomId: { eq: secret.id } } }),
    ).toHaveLength(0);
    expect(
      await rows.reactions.findMany({ where: { roomId: { eq: secret.id } } }),
    ).toHaveLength(0);

    // Attachment file removed from storage.
    await expect(
      files.getFileById(uploaded.id, { bucket: ChatBuckets.ATTACHMENT_BUCKET }),
    ).rejects.toThrow();

    // Private room members both received the room.changed frame.
    const changed = live.frames.find(
      (frame) =>
        frame.message.type === "room.changed" &&
        frame.message.roomId === secret.id,
    );
    expect(changed).toBeDefined();
    expect(changed!.roomIds.sort()).toEqual(
      [kit.member.id, kit.owner.id].sort(),
    );
  });

  it("makes #general the project's room: every reader is in it, and nobody leaves, renames, archives or deletes it (#Q5757)", async ({
    expect,
  }) => {
    const listed = async (user: ChatTestKit["owner"]) =>
      (
        await rooms.listChatRooms.fetch(
          { params: { projectId: kit.projectId } },
          { user },
        )
      ).data.items.find((it) => it.isDefault)!;
    const rows = kit.alepha.inject(ChatRows);

    // Implicit membership: joined for every reader, whatever rows hold.
    const general = await listed(kit.viewer);
    expect(general.name).toBe("general");
    expect(general.joined).toBe(true);
    expect((await listed(kit.member)).joined).toBe(true);
    const readers = [kit.owner.id, kit.member.id, kit.viewer.id].sort();
    expect(general.memberCount).toBe(readers.length);
    // A row there only holds a read state: without any, everyone is in.
    await rows.members.deleteMany({ roomId: { eq: general.id } });
    const members = await rooms.listChatRoomMembers.fetch(
      { params: { projectId: kit.projectId, roomId: general.id } },
      { user: kit.member },
    );
    expect(members.data.items.map((it) => it.userId).sort()).toEqual(readers);

    // Every verb that would take somebody out of it, or it out of the
    // project, is refused, chat:manage included.
    const params = { projectId: kit.projectId, roomId: general.id };
    expect(
      await status(rooms.leaveChatRoom.fetch({ params }, { user: kit.member })),
    ).toBe(400);
    expect(
      await status(
        rooms.renameChatRoom.fetch(
          { params, body: { name: "lobby" } },
          { user: kit.owner },
        ),
      ),
    ).toBe(400);
    expect(
      await status(
        rooms.archiveChatRoom.fetch({ params }, { user: kit.owner }),
      ),
    ).toBe(400);
    expect(
      await status(rooms.deleteChatRoom.fetch({ params }, { user: kit.owner })),
    ).toBe(400);

    // The flag, not the name, tells it: renamed under the hood, it is still
    // the project's room, enabling chat again creates no second one, and a
    // new room taking the name `general` is an ordinary room.
    await rows.rooms.updateById(general.id, { name: "lobby" });
    for (const enabled of [false, true]) {
      await kit.capabilities.setCapability.fetch(
        {
          params: { projectId: kit.projectId, key: "chat" },
          body: { enabled },
        },
        { user: kit.owner },
      );
    }
    expect(await list(kit.owner)).toEqual(["lobby"]);
    expect(
      await status(rooms.deleteChatRoom.fetch({ params }, { user: kit.owner })),
    ).toBe(400);
    const impostor = await create(kit.member, "general");
    expect(impostor.isDefault).toBeUndefined();
    expect(
      await status(
        rooms.deleteChatRoom.fetch(
          { params: { projectId: kit.projectId, roomId: impostor.id } },
          { user: kit.member },
        ),
      ),
    ).toBe(200);
  });

  it("counts #general's unread messages for every reader from their first look at the room list, history excluded, and reads them away (#Q5757)", async ({
    expect,
  }) => {
    const messagesApi = kit.alepha.inject(ChatMessageController);
    const rows = kit.alepha.inject(ChatRows);
    // Listed by the owner: the viewer has no row yet.
    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items.find((it) => it.isDefault)!;
    const send = async (body: string) => {
      const { data } = await messagesApi.sendChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId: general.id },
          body: { body },
        },
        { user: kit.member },
      );
      await kit.alepha.inject(RecordingChatLive).created(data.id);
      return data;
    };
    const unread = async () =>
      (
        await messagesApi.getChatUnreadCounts.fetch(
          { params: { projectId: kit.projectId } },
          { user: kit.viewer },
        )
      ).data.items.find((it) => it.roomId === general.id)?.unread ?? 0;

    const before = await send("said before the viewer came");

    // The viewer's first list makes their row, read up to the newest
    // message, without telling anyone: the history is not unread.
    const frames = kit.alepha.inject(RecordingChatLive).frames;
    const framesBefore = frames.length;
    const listed = await rooms.listChatRooms.fetch(
      { params: { projectId: kit.projectId } },
      { user: kit.viewer },
    );
    expect(listed.data.items.find((it) => it.isDefault)?.joined).toBe(true);
    const state = await rows.members.findOne({
      where: { roomId: { eq: general.id }, userId: { eq: kit.viewer.id } },
    });
    expect(state?.lastReadMessageId).toBe(before.id);
    expect(frames.slice(framesBefore)).toEqual([]);
    expect(await unread()).toBe(0);

    // What comes after is unread, and reading it away works.
    const after = await send("hello everyone");
    expect(await unread()).toBe(1);
    await messagesApi.markChatRoomRead.fetch(
      {
        params: { projectId: kit.projectId, roomId: general.id },
        body: { messageId: after.id },
      },
      { user: kit.viewer },
    );
    expect(await unread()).toBe(0);
  });
});
