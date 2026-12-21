import { afterEach, beforeEach, describe, it } from "vitest";

import { ChatMessageController, ChatRoomController } from "../src/api/index.ts";
import { ChatMessageService } from "../src/api/services/ChatMessageService.ts";
import { ChatTestKit, RecordingChatLive } from "./chatTestKit.ts";

/**
 * Who hears the chime (#Q5651): the copy of a message frame sent to a
 * direct message's recipient, or to a member it names for the first time,
 * carries `chime: true`, unless that member muted the room. Nobody else's
 * copy says anything about it.
 */
describe("chat chime", () => {
  let kit: ChatTestKit;
  let rooms: ChatRoomController;
  let messages: ChatMessageController;
  let live: RecordingChatLive;

  beforeEach(async () => {
    kit = await ChatTestKit.boot();
    rooms = kit.alepha.inject(ChatRoomController);
    messages = kit.alepha.inject(ChatMessageController);
    live = kit.alepha.inject(RecordingChatLive);
  });

  afterEach(async () => {
    await kit.stop();
  });

  const general = async () =>
    (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items.find((it) => it.name === "general")!;

  const send = async (
    user: { id: string; roles: string[] },
    roomId: string,
    body: string,
  ) => {
    const { data } = await messages.sendChatMessage.fetch(
      { params: { projectId: kit.projectId, roomId }, body: { body } },
      { user },
    );
    await live.created(data.id);
    // The chiming copy goes right after the silent one.
    await new Promise((resolve) => setTimeout(resolve, 10));
    return data;
  };

  /**
   * Who got a chiming copy of the message's frames of `type`.
   */
  const chimed = (messageId: string, type: string) =>
    live.frames
      .filter(
        (it) =>
          it.message.type === type &&
          "message" in it.message &&
          it.message.message.id === messageId &&
          it.message.chime === true,
      )
      .flatMap((it) => it.roomIds)
      .sort();

  /**
   * Everyone a frame of the message reached, chiming or not.
   */
  const reached = (messageId: string, type: string) =>
    live.frames
      .filter(
        (it) =>
          it.message.type === type &&
          "message" in it.message &&
          it.message.message.id === messageId,
      )
      .flatMap((it) => it.roomIds)
      .sort();

  it("chimes the member a message names, never the author or the others", async ({
    expect,
  }) => {
    const room = await general();

    const plain = await send(kit.owner, room.id, "hello everyone");
    expect(chimed(plain.id, "message.created")).toEqual([]);

    const mention = await send(
      kit.owner,
      room.id,
      `@${kit.member.username} and @${kit.owner.username}, look`,
    );
    expect(chimed(mention.id, "message.created")).toEqual([kit.member.id]);
    // Every reader still gets the message, once.
    expect(reached(mention.id, "message.created")).toEqual(
      reached(plain.id, "message.created"),
    );
  });

  it("never chimes a member who muted the room", async ({ expect }) => {
    const room = await general();
    await send(kit.member, room.id, "joined by writing");
    await messages.setChatRoomNotifyLevel.fetch(
      {
        params: { projectId: kit.projectId, roomId: room.id },
        body: { level: "muted" },
      },
      { user: kit.member },
    );

    const mention = await send(kit.owner, room.id, `@${kit.member.username}`);

    expect(chimed(mention.id, "message.created")).toEqual([]);
    expect(reached(mention.id, "message.created")).toContain(kit.member.id);
  });

  it("chimes a direct message's recipient on every message, not its author", async ({
    expect,
  }) => {
    const { data: dm } = await rooms.openDirectChatRoom.fetch(
      { params: { projectId: kit.projectId }, body: { userId: kit.member.id } },
      { user: kit.owner },
    );

    const first = await send(kit.owner, dm.id, "hi");
    const reply = await send(kit.member, dm.id, "hello back");

    expect(chimed(first.id, "message.created")).toEqual([kit.member.id]);
    expect(chimed(reply.id, "message.created")).toEqual([kit.owner.id]);
  });

  it("chimes on an edit only the members named for the first time", async ({
    expect,
  }) => {
    const room = await general();
    const message = await send(
      kit.owner,
      room.id,
      `@${kit.member.username} first`,
    );
    live.frames.length = 0;

    await messages.editChatMessage.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: room.id,
          messageId: message.id,
        },
        body: {
          body: `@${kit.member.username} and @${kit.viewer.username} now`,
        },
      },
      { user: kit.owner },
    );

    expect(chimed(message.id, "message.updated")).toEqual([kit.viewer.id]);
  });

  it("never chimes a direct message's partner again on an edit", async ({
    expect,
  }) => {
    const { data: dm } = await rooms.openDirectChatRoom.fetch(
      { params: { projectId: kit.projectId }, body: { userId: kit.member.id } },
      { user: kit.owner },
    );
    const message = await send(kit.owner, dm.id, "hi");
    live.frames.length = 0;

    await messages.editChatMessage.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: dm.id,
          messageId: message.id,
        },
        body: { body: `hi @${kit.member.username}` },
      },
      { user: kit.owner },
    );

    expect(chimed(message.id, "message.updated")).toEqual([]);
  });

  it("never chimes a reaction", async ({ expect }) => {
    const room = await general();
    const message = await send(kit.owner, room.id, `@${kit.member.username}`);
    live.frames.length = 0;

    await messages.toggleChatReaction.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: room.id,
          messageId: message.id,
        },
        body: { emoji: "👍" },
      },
      { user: kit.member },
    );

    expect(live.frames.length).toBeGreaterThan(0);
    expect(
      live.frames.some(
        (it) => "chime" in it.message && it.message.chime === true,
      ),
    ).toBe(false);
  });

  it("still sends the message when the mute read fails", async ({ expect }) => {
    const room = await general();
    // The mute read alone fails: every other read of the table still works.
    const service = kit.alepha.inject(ChatMessageService) as unknown as {
      roomMembers: {
        findMany: (query: {
          where?: Record<string, unknown>;
        }) => Promise<unknown>;
      };
    };
    const findMany = service.roomMembers.findMany;
    service.roomMembers.findMany = async (query) => {
      if (query?.where?.notifyLevel) {
        throw new Error("database down");
      }
      return findMany.call(service.roomMembers, query);
    };
    try {
      const mention = await send(kit.owner, room.id, `@${kit.member.username}`);
      expect(reached(mention.id, "message.created")).toContain(kit.member.id);
      expect(chimed(mention.id, "message.created")).toEqual([]);
    } finally {
      service.roomMembers.findMany = findMany;
    }
  });

  it("answers the sender before reading who muted the room", async ({
    expect,
  }) => {
    const room = await general();
    let release: () => void = () => {};
    live.gate = new Promise((resolve) => {
      release = resolve;
    });

    const sent = await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: room.id },
        body: { body: `@${kit.member.username}` },
      },
      { user: kit.owner },
    );
    expect(sent.data.id).toBeDefined();
    expect(live.frames).toEqual([]);

    release();
    await expect
      .poll(() => chimed(sent.data.id, "message.created"))
      .toEqual([kit.member.id]);
  });
});
