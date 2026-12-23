import { UserBlockController, UserBlockService } from "@lore/core/api";
import { AlephaError } from "alepha";
import { HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it, vi } from "vitest";

import {
  ChatLive,
  ChatMessageController,
  ChatRoomController,
} from "../src/api/index.ts";
import {
  ChatRows,
  ChatTestKit,
  type ChatTestUser,
  type RecordingChatLive,
} from "./chatTestKit.ts";

/**
 * What a block stops in Chat (#Q6166): the direct message, and the chime of
 * a mention. Rooms go on as before.
 */
describe("blocking a person in chat", () => {
  let kit: ChatTestKit;
  let rooms: ChatRoomController;
  let messages: ChatMessageController;
  let blocks: UserBlockController;
  let rows: ChatRows;

  beforeEach(async () => {
    kit = await ChatTestKit.boot();
    rooms = kit.alepha.inject(ChatRoomController);
    messages = kit.alepha.inject(ChatMessageController);
    blocks = kit.alepha.inject(UserBlockController);
    rows = kit.alepha.inject(ChatRows);
  });

  afterEach(async () => {
    await kit.stop();
  });

  const refusal = async (
    call: Promise<unknown>,
  ): Promise<{ status: number; message: string }> => {
    try {
      await call;
      return { status: 200, message: "" };
    } catch (error) {
      if (error instanceof HttpError) {
        return { status: error.status, message: error.message };
      }
      throw error;
    }
  };

  const block = (user: ChatTestUser, other: ChatTestUser) =>
    blocks.blockUser.fetch({ params: { userId: other.id } }, { user });

  const open = async (user: ChatTestUser, other: ChatTestUser) =>
    (
      await rooms.openDirectChatRoom.fetch(
        { params: { projectId: kit.projectId }, body: { userId: other.id } },
        { user },
      )
    ).data;

  const send = async (user: ChatTestUser, roomId: string, body: string) =>
    (
      await messages.sendChatMessage.fetch(
        { params: { projectId: kit.projectId, roomId }, body: { body } },
        { user },
      )
    ).data;

  const edit = (
    user: ChatTestUser,
    roomId: string,
    messageId: string,
    body: string,
  ) =>
    messages.editChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId, messageId },
        body: { body },
      },
      { user },
    );

  it("refuses the direct message of the person blocked, new or edited, until they are unblocked", async ({
    expect,
  }) => {
    const room = await open(kit.member, kit.owner);
    const before = await send(kit.member, room.id, "Hello");
    await block(kit.owner, kit.member);

    const refused = await refusal(send(kit.member, room.id, "Still there?"));
    expect(refused.status).toBe(403);
    // Neutral: they are not told of the block.
    expect(refused.message).not.toMatch(/block/i);
    expect(
      (await refusal(edit(kit.member, room.id, before.id, "Read this"))).status,
    ).toBe(403);
    expect(
      (
        await rows.messages.findMany({ where: { roomId: { eq: room.id } } })
      ).map((it) => it.body),
    ).toEqual(["Hello"]);

    await blocks.unblockUser.fetch(
      { params: { userId: kit.member.id } },
      { user: kit.owner },
    );
    expect((await send(kit.member, room.id, "Hello again")).body).toBe(
      "Hello again",
    );
  });

  it("refuses the one who blocked too, saying why", async ({ expect }) => {
    const room = await open(kit.owner, kit.member);
    await block(kit.owner, kit.member);

    const refused = await refusal(send(kit.owner, room.id, "Hi"));
    expect(refused.status).toBe(403);
    expect(refused.message).toMatch(/you blocked/i);
  });

  it("opens no new conversation with the one who blocked, and leaves the old one readable", async ({
    expect,
  }) => {
    await block(kit.owner, kit.member);
    expect((await refusal(open(kit.member, kit.owner))).status).toBe(403);
    expect(
      await rows.rooms.findMany({ where: { private: { eq: true } } }),
    ).toEqual([]);

    const old = await open(kit.member, kit.viewer);
    await block(kit.viewer, kit.member);
    expect((await open(kit.member, kit.viewer)).id).toBe(old.id);
  });

  it("still delivers the message when the blocks cannot be read for the chime", async ({
    expect,
  }) => {
    const live = kit.alepha.inject(ChatLive) as RecordingChatLive;
    const service = kit.alepha.inject(UserBlockService);
    service.blockersOf = async () => {
      throw new AlephaError("database down");
    };
    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items.find((it) => it.isDefault)!;
    const message = await send(
      kit.owner,
      general.id,
      `@${kit.member.username}`,
    );
    await live.created(message.id);
    expect(
      live.frames.some(
        (it) => "chime" in it.message && it.message.chime === true,
      ),
    ).toBe(false);
  });

  it("chimes no mention of a person blocked, and leaves the room as it is", async ({
    expect,
  }) => {
    const live = kit.alepha.inject(ChatLive) as RecordingChatLive;
    const general = (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items.find((it) => it.isDefault)!;
    await block(kit.owner, kit.member);

    const message = await send(
      kit.member,
      general.id,
      `@${kit.owner.username} and @${kit.viewer.username}`,
    );
    await live.created(message.id);

    const copies = () =>
      live.frames.filter(
        (it) =>
          it.message.type === "message.created" &&
          it.message.message.id === message.id,
      );
    // The chiming copy goes right after the silent one.
    await vi.waitFor(() => expect(copies()).toHaveLength(2));
    expect(copies().flatMap((it) => it.roomIds)).toContain(kit.owner.id);
    expect(
      copies()
        .filter((it) => "chime" in it.message && it.message.chime === true)
        .flatMap((it) => it.roomIds),
    ).toEqual([kit.viewer.id]);
  });
});
