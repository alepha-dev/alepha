import { HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { ChatMessageController, ChatRoomController } from "../src/api/index.ts";
import { ChatRows, ChatTestKit, RecordingChatLive } from "./chatTestKit.ts";

type User = { id: string; roles: string[] };

/**
 * Replies (#Q5991): a message answers one other of its room, quotes it as it
 * reads now, and pings who wrote it as an `@mention` would, or stays quiet.
 */
describe("chat replies", () => {
  let kit: ChatTestKit;
  let rooms: ChatRoomController;
  let messages: ChatMessageController;
  let live: RecordingChatLive;
  let rows: ChatRows;

  beforeEach(async () => {
    kit = await ChatTestKit.boot();
    rooms = kit.alepha.inject(ChatRoomController);
    messages = kit.alepha.inject(ChatMessageController);
    live = kit.alepha.inject(RecordingChatLive);
    rows = kit.alepha.inject(ChatRows);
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
      throw error;
    }
  };

  const createRoom = async (name: string, isPrivate = false) =>
    (
      await rooms.createChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { name, private: isPrivate },
        },
        { user: kit.owner },
      )
    ).data;

  const send = async (
    user: User,
    roomId: string,
    body: {
      body?: string;
      replyTo?: string;
      ping?: boolean;
      attachments?: string[];
      idempotencyKey?: string;
    },
  ) => {
    const { data } = await messages.sendChatMessage.fetch(
      { params: { projectId: kit.projectId, roomId }, body },
      { user },
    );
    await live.created(data.id);
    // The chiming copy goes right after the silent one.
    await new Promise((resolve) => setTimeout(resolve, 10));
    return data;
  };

  const edit = async (user: User, roomId: string, id: string, body: string) =>
    (
      await messages.editChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId, messageId: id },
          body: { body },
        },
        { user },
      )
    ).data;

  const list = async (roomId: string) =>
    (
      await messages.listChatMessages.fetch(
        { params: { projectId: kit.projectId, roomId }, query: {} },
        { user: kit.owner },
      )
    ).data.items;

  const chimed = (messageId: string) =>
    live.frames
      .filter(
        (it) =>
          "message" in it.message &&
          it.message.message.id === messageId &&
          it.message.chime === true,
      )
      .flatMap((it) => it.roomIds);

  it("stores the target and whether it pings, and quotes the original as it reads now", async ({
    expect,
  }) => {
    const room = await createRoom("replies");
    const original = await send(kit.member, room.id, {
      body: "## Plan\n\n- **ship** it [today](https://example.app), see [[#Q12]]",
    });

    const reply = await send(kit.owner, room.id, {
      body: "Done",
      replyTo: original.id,
    });

    expect(reply.replyTo).toEqual({
      id: original.id,
      deleted: false,
      authorId: kit.member.id,
      excerpt: "Plan ship it today, see #Q12",
    });
    expect(await rows.messages.getById(reply.id)).toMatchObject({
      replyToId: original.id,
      replyPing: true,
    });

    await edit(kit.member, room.id, original.id, "Tomorrow");
    expect((await list(room.id))[0]?.replyTo?.excerpt).toBe("Tomorrow");

    await messages.deleteChatMessage.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: room.id,
          messageId: original.id,
        },
      },
      { user: kit.member },
    );
    expect((await list(room.id))[0]?.replyTo).toEqual({
      id: original.id,
      deleted: true,
      excerpt: "",
    });
  });

  it("says a quoted message without words carries an image, or another file", async ({
    expect,
  }) => {
    const room = await createRoom("files");
    const upload = async (name: string, type: string) =>
      (
        await messages.uploadChatAttachment.fetch(
          {
            params: { projectId: kit.projectId },
            body: { file: new File([new Uint8Array([1, 2])], name, { type }) },
          },
          { user: kit.owner },
        )
      ).data.id;
    const quoted = async (files: string[]) => {
      const original = await send(kit.owner, room.id, { attachments: files });
      const reply = await send(kit.member, room.id, {
        body: "Seen",
        replyTo: original.id,
      });
      return reply.replyTo;
    };

    const text = await upload("notes.txt", "text/plain");
    expect(await quoted([text])).toMatchObject({ excerpt: "", file: "file" });
    const [other, image] = [
      await upload("more.txt", "text/plain"),
      await upload("shot.png", "image/png"),
    ];
    expect(await quoted([other, image])).toMatchObject({ file: "image" });
  });

  it("refuses a deleted original with 409, and another room's with 404", async ({
    expect,
  }) => {
    const [here, elsewhere] = [
      await createRoom("here"),
      await createRoom("elsewhere"),
    ];
    const gone = await send(kit.owner, here.id, { body: "oops" });
    await messages.deleteChatMessage.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: here.id,
          messageId: gone.id,
        },
      },
      { user: kit.owner },
    );
    const away = await send(kit.owner, elsewhere.id, { body: "over there" });
    const replyTo = (id: string) =>
      status(
        messages.sendChatMessage.fetch(
          {
            params: { projectId: kit.projectId, roomId: here.id },
            body: { body: "re", replyTo: id },
          },
          { user: kit.member },
        ),
      );

    expect(await replyTo(gone.id)).toBe(409);
    expect(await replyTo(away.id)).toBe(404);
    expect(await replyTo(crypto.randomUUID())).toBe(404);
    expect((await list(here.id)).map((it) => it.body)).toEqual([""]);
  });

  it("pings the author of a room's message once, also when the text names them", async ({
    expect,
  }) => {
    const room = await createRoom("pings");
    const original = await send(kit.member, room.id, { body: "Any news?" });

    const reply = await send(kit.owner, room.id, {
      body: `@${kit.member.username} yes`,
      replyTo: original.id,
    });

    expect(reply.mentions).toEqual([kit.member.id]);
    expect(chimed(reply.id)).toEqual([kit.member.id]);
    const { data: unread } = await messages.getChatUnreadCounts.fetch(
      { params: { projectId: kit.projectId } },
      { user: kit.member },
    );
    expect(unread.items.find((it) => it.roomId === room.id)).toMatchObject({
      unread: 1,
      mentions: 1,
    });
  });

  it("pings nobody when switched off, for oneself, or in a direct message", async ({
    expect,
  }) => {
    const room = await createRoom("quiet");
    const theirs = await send(kit.member, room.id, { body: "Any news?" });
    const own = await send(kit.owner, room.id, { body: "Looking" });

    const silent = await send(kit.owner, room.id, {
      body: "Not yet",
      replyTo: theirs.id,
      ping: false,
    });
    const self = await send(kit.owner, room.id, {
      body: "Found it",
      replyTo: own.id,
    });
    for (const reply of [silent, self]) {
      expect(reply.mentions).toEqual([]);
      expect(chimed(reply.id)).toEqual([]);
      expect((await rows.messages.getById(reply.id)).replyPing).toBe(false);
    }
    // Switched off, a name in the text still mentions.
    const named = await send(kit.owner, room.id, {
      body: `@${kit.member.username} now`,
      replyTo: theirs.id,
      ping: false,
    });
    expect(named.mentions).toEqual([kit.member.id]);

    const { data: dm } = await rooms.openDirectChatRoom.fetch(
      { params: { projectId: kit.projectId }, body: { userId: kit.member.id } },
      { user: kit.owner },
    );
    const hello = await send(kit.member, dm.id, { body: "hi" });
    const answer = await send(kit.owner, dm.id, {
      body: "hello",
      replyTo: hello.id,
    });
    expect(answer.mentions).toEqual([]);
    // Every direct message chimes, once.
    expect(chimed(answer.id)).toEqual([kit.member.id]);
  });

  it("never pings somebody who no longer sees the room, or a removed author", async ({
    expect,
  }) => {
    const room = await createRoom("closed", true);
    const invite = { projectId: kit.projectId, roomId: room.id };
    await rooms.inviteChatRoomMember.fetch(
      { params: invite, body: { userId: kit.member.id } },
      { user: kit.owner },
    );
    const original = await send(kit.member, room.id, { body: "secret" });
    await rooms.removeChatRoomMember.fetch(
      { params: { ...invite, userId: kit.member.id } },
      { user: kit.owner },
    );
    const orphan = await rows.messages.create({
      roomId: room.id,
      body: "from an account since deleted",
      references: [],
    });

    for (const id of [original.id, orphan.id]) {
      const reply = await send(kit.owner, room.id, { body: "re", replyTo: id });
      expect(reply.mentions).toEqual([]);
      expect(chimed(reply.id)).toEqual([]);
      expect(reply.replyTo?.deleted).toBe(false);
    }
  });

  it("keeps the ping when the reply is edited, and tells nobody again", async ({
    expect,
  }) => {
    const room = await createRoom("edits");
    const original = await send(kit.member, room.id, { body: "Any news?" });
    const reply = await send(kit.owner, room.id, {
      body: "yes",
      replyTo: original.id,
    });
    const silent = await send(kit.owner, room.id, {
      body: "yes",
      replyTo: original.id,
      ping: false,
    });
    live.frames.length = 0;

    const edited = await edit(kit.owner, room.id, reply.id, "yes, shipped");
    expect(edited.mentions).toEqual([kit.member.id]);
    expect(edited.replyTo?.id).toBe(original.id);
    expect(chimed(reply.id)).toEqual([]);

    const still = await edit(kit.owner, room.id, silent.id, "yes, later");
    expect(still.mentions).toEqual([]);
  });

  it("answers a retried reply with the stored one", async ({ expect }) => {
    const room = await createRoom("retries");
    const original = await send(kit.member, room.id, { body: "Any news?" });
    const body = {
      body: "yes",
      replyTo: original.id,
      idempotencyKey: "reply-1",
    };

    const first = await send(kit.owner, room.id, body);
    const again = await send(kit.owner, room.id, body);

    expect(again.id).toBe(first.id);
    expect(again.replyTo?.id).toBe(original.id);
  });
});
