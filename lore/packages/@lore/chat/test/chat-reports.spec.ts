import {
  AdminReportController,
  ContentFilter,
  ReportController,
} from "@lore/core/api";
import type { ContentReportReason } from "@lore/core/schemas";
import { AdminUserController } from "alepha/api/users";
import { HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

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
 * Reporting a message (#Q6165): in a room, in a direct message and a bot's
 * answer, by whoever may read it and nobody else; and what an admin, who is
 * in none of them, does with it.
 */
describe("reporting a chat message", () => {
  let kit: ChatTestKit;
  let rooms: ChatRoomController;
  let messages: ChatMessageController;
  let reports: ReportController;
  let admin: AdminReportController;
  let boss: ChatTestUser;

  beforeEach(async () => {
    kit = await ChatTestKit.boot();
    rooms = kit.alepha.inject(ChatRoomController);
    messages = kit.alepha.inject(ChatMessageController);
    reports = kit.alepha.inject(ReportController);
    admin = kit.alepha.inject(AdminReportController);
    boss = await kit.user();
    await kit.alepha
      .inject(AdminUserController)
      .updateUser.fetch(
        { params: { id: boss.id }, body: { roles: ["admin", "user"] } },
        { user: { id: crypto.randomUUID(), roles: ["admin"] } },
      );
    boss.roles = ["admin", "user"];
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

  const report = (
    id: string,
    user: ChatTestUser,
    reason: ContentReportReason = "harassment",
    note?: string,
  ) =>
    reports.reportContent.fetch(
      { body: { kind: "chat-message", id, reason, ...(note ? { note } : {}) } },
      { user },
    );

  const send = async (roomId: string, body: string, user: ChatTestUser) =>
    (
      await messages.sendChatMessage.fetch(
        { params: { projectId: kit.projectId, roomId }, body: { body } },
        { user },
      )
    ).data;

  const direct = async () =>
    (
      await rooms.openDirectChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { userId: kit.member.id },
        },
        { user: kit.owner },
      )
    ).data;

  const general = async () =>
    (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items.find((room) => room.isDefault)!;

  const list = async () =>
    (await admin.findReports.fetch({ query: {} }, { user: boss })).data.content;

  it("records a direct message, its author and its reporter, for an admin who is in no room", async ({
    expect,
  }) => {
    const room = await direct();
    const message = await send(room.id, "You are worthless", kit.owner);

    await report(message.id, kit.member, "harassment", "Again today");

    const [row] = await list();
    expect(row).toMatchObject({
      kind: "chat-message",
      place: "Direct message",
      project: { id: kit.projectId, title: "Acme" },
      reason: "harassment",
      note: "Again today",
      status: "open",
      reported: { id: kit.owner.id },
      reporter: { id: kit.member.id },
      content: "You are worthless",
      files: [],
    });
    // The copy is all they get: the room is still not theirs.
    expect(
      await status(
        messages.listChatMessages.fetch(
          { params: { projectId: kit.projectId, roomId: room.id }, query: {} },
          { user: boss },
        ),
      ),
    ).not.toBe(200);
  });

  it("keeps the copy when the author edits or deletes the message", async ({
    expect,
  }) => {
    const room = await general();
    const message = await send(room.id, "Something vile", kit.member);
    await report(message.id, kit.viewer);
    const params = {
      projectId: kit.projectId,
      roomId: room.id,
      messageId: message.id,
    };
    await messages.editChatMessage.fetch(
      { params, body: { body: "Something nice" } },
      { user: kit.member },
    );
    await messages.deleteChatMessage.fetch({ params }, { user: kit.member });

    expect((await list())[0]?.content).toBe("Something vile");
  });

  it("answers the same 404 for a message one may not read, does not exist, or is deleted", async ({
    expect,
  }) => {
    const room = await direct();
    const message = await send(room.id, "Private words", kit.owner);

    expect(await status(report(message.id, kit.viewer))).toBe(404);
    expect(await status(report(message.id, kit.stranger))).toBe(404);
    // An admin is nobody's member either.
    expect(await status(report(message.id, boss))).toBe(404);
    expect(await status(report(crypto.randomUUID(), kit.member))).toBe(404);
    expect(await status(report("not-an-id", kit.member))).toBe(404);

    await messages.deleteChatMessage.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: room.id,
          messageId: message.id,
        },
      },
      { user: kit.owner },
    );
    expect(await status(report(message.id, kit.member))).toBe(404);
    expect(await list()).toEqual([]);
  });

  it("refuses one's own message, and counts a repeat once", async ({
    expect,
  }) => {
    const room = await general();
    const message = await send(room.id, "Mine", kit.member);
    expect(await status(report(message.id, kit.member))).toBe(400);

    await report(message.id, kit.owner, "spam");
    await report(message.id, kit.owner, "hate");
    const rows = await list();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe("spam");
  });

  it("records a bot's answer in its reader's own conversation, once it is written", async ({
    expect,
  }) => {
    const rows = kit.alepha.inject(ChatRows);
    const room = await rows.rooms.create({
      projectId: kit.projectId,
      name: "p-1",
      private: true,
      personalOf: kit.member.id,
      agent: "lore",
      createdBy: kit.member.id,
    });
    await rows.members.create({ roomId: room.id, userId: kit.member.id });
    const answer = await rows.messages.create({
      roomId: room.id,
      agent: "lore",
      body: "A dangerous answer",
      agentRun: {
        status: "running",
        mentionerId: kit.member.id,
        tools: [{ name: "x", state: "done", preview: "A secret preview" }],
      },
    });
    expect(await status(report(answer.id, kit.member))).toBe(409);
    await rows.messages.updateById(answer.id, {
      agentRun: { ...answer.agentRun!, status: "done" },
    });

    expect(await status(report(answer.id, kit.owner))).toBe(404);
    await report(answer.id, kit.member, "illegal");

    const [row] = await list();
    expect(row).toMatchObject({
      place: "Conversation with a bot",
      bot: "lore",
      content: "A dangerous answer",
    });
    expect(row?.reported).toBeUndefined();

    await admin.removeReportedContent.fetch(
      { params: { id: row!.id } },
      { user: boss },
    );
    const erased = await rows.messages.getById(answer.id);
    expect(erased.body).toBe("");
    // What its steps showed goes too.
    expect(erased.agentRun?.tools).toBeUndefined();
    expect(erased.agentRun?.status).toBe("done");
  });

  it("removes the message for everyone, and closes every report of it", async ({
    expect,
  }) => {
    const room = await general();
    const message = await send(room.id, "Remove me", kit.member);
    await report(message.id, kit.owner);
    await report(message.id, kit.viewer, "hate");
    const [first] = await list();

    const { data } = await admin.removeReportedContent.fetch(
      { params: { id: first!.id } },
      { user: boss },
    );
    expect(data.status).toBe("removed");
    expect(data.resolvedBy?.id).toBe(boss.id);
    expect((await list()).map((row) => row.status)).toEqual([
      "removed",
      "removed",
    ]);

    const page = await messages.listChatMessages.fetch(
      { params: { projectId: kit.projectId, roomId: room.id }, query: {} },
      { user: kit.viewer },
    );
    const gone = page.data.items.find((it) => it.id === message.id);
    expect(gone?.body).toBe("");
    expect(gone?.deletedAt).toBeTruthy();
    // The open tabs are told.
    const live = kit.alepha.inject(ChatLive) as RecordingChatLive;
    expect(
      live.frames.some(
        (it) =>
          it.message.type === "message.deleted" &&
          it.message.messageId === message.id,
      ),
    ).toBe(true);
    // Answered once.
    expect(
      await status(
        admin.dismissReport.fetch(
          { params: { id: first!.id } },
          { user: boss },
        ),
      ),
    ).toBe(409);
  });

  it("dismisses one report and leaves the message and the other reports", async ({
    expect,
  }) => {
    const room = await general();
    const message = await send(room.id, "Harmless", kit.member);
    await report(message.id, kit.owner);
    await report(message.id, kit.viewer);
    const [first] = await list();
    await admin.dismissReport.fetch(
      { params: { id: first!.id } },
      { user: boss },
    );

    expect((await list()).map((row) => row.status).sort()).toEqual([
      "dismissed",
      "open",
    ]);
    const kept = await kit.alepha.inject(ChatRows).messages.getById(message.id);
    expect(kept.body).toBe("Harmless");
  });

  it("is an admin's alone: a member lists and answers nothing", async ({
    expect,
  }) => {
    const room = await general();
    const message = await send(room.id, "Hello", kit.member);
    await report(message.id, kit.owner);
    const [row] = await list();

    expect(
      await status(admin.findReports.fetch({ query: {} }, { user: kit.owner })),
    ).toBe(403);
    expect(
      await status(
        admin.removeReportedContent.fetch(
          { params: { id: row!.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(403);
  });

  it("refuses a message holding a blocked word, sent or edited in", async ({
    expect,
  }) => {
    await kit.alepha
      .inject(ContentFilter)
      .moderation.set({ blockedWords: ["vermin"] });
    const room = await general();
    expect(await status(send(room.id, "You Vermin!", kit.member))).toBe(400);

    const message = await send(room.id, "You people", kit.member);
    expect(
      await status(
        messages.editChatMessage.fetch(
          {
            params: {
              projectId: kit.projectId,
              roomId: room.id,
              messageId: message.id,
            },
            body: { body: "You vermin" },
          },
          { user: kit.member },
        ),
      ),
    ).toBe(400);
    const dm = await direct();
    expect(await status(send(dm.id, "vermin", kit.owner))).toBe(400);
  });
});
