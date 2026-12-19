import {
  FileAccessRegistry,
  type ResourceRef,
  ResourceRegistry,
} from "@lore/core/api";
import { HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  ChatBuckets,
  ChatMessageController,
  ChatRoomController,
} from "../src/api/index.ts";
import { ChatTestKit } from "./chatTestKit.ts";

/**
 * Chat inspector server reads (#Q5602): room-wide Files and Links endpoints,
 * paged on the server, deduplicated and ordered newest / most-recently-
 * mentioned first, enforcing private-room 404s, `ChatFileAccess`, and
 * per-kind resource permissions.
 */
describe("chat room inspector files and links (#Q5602)", () => {
  let kit: ChatTestKit;
  let rooms: ChatRoomController;
  let messages: ChatMessageController;

  const questStore = new Map<number, { title: string; status: string }>();
  const folioStore = new Map<number, { title: string }>();
  const epicStore = new Map<number, { title: string; status: string }>();

  beforeEach(async () => {
    questStore.clear();
    folioStore.clear();
    epicStore.clear();
    questStore.set(1, { title: "First quest", status: "todo" });
    questStore.set(2, { title: "Second quest", status: "completed" });
    questStore.set(3, { title: "Third quest", status: "in_progress" });
    folioStore.set(7, { title: "Architecture note" });
    epicStore.set(4, { title: "Chat inspector epic", status: "ready" });

    kit = await ChatTestKit.boot();
    const resources = kit.alepha.inject(ResourceRegistry);
    // Attach resolvers to the registered quest and folio kinds and add epic.
    const questKind = resources.get("quest")!;
    questKind.resolveNumbers = async (_projectId, numbers) =>
      new Map(
        numbers.filter((n) => questStore.has(n)).map((n) => [n, String(n)]),
      );
    questKind.describe = async (_projectId, ids): Promise<ResourceRef[]> =>
      ids.flatMap((id) => {
        const n = Number(id);
        const row = questStore.get(n);
        return row
          ? [{ id, shortId: n, title: row.title, status: row.status }]
          : [];
      });

    const folioKind = resources.get("folio")!;
    folioKind.resolveNumbers = async (_projectId, numbers) =>
      new Map(
        numbers.filter((n) => folioStore.has(n)).map((n) => [n, `folio-${n}`]),
      );
    folioKind.describe = async (_projectId, ids): Promise<ResourceRef[]> =>
      ids.flatMap((id) => {
        const n = Number(id.replace("folio-", ""));
        const row = folioStore.get(n);
        return row ? [{ id, shortId: n, title: row.title }] : [];
      });

    resources.register({
      kind: "epic",
      letter: "E",
      order: 2,
      permission: "quest:read",
      resolveNumbers: async (_projectId, numbers) =>
        new Map(
          numbers.filter((n) => epicStore.has(n)).map((n) => [n, `epic-${n}`]),
        ),
      describe: async (_projectId, ids): Promise<ResourceRef[]> =>
        ids.flatMap((id) => {
          const n = Number(id.replace("epic-", ""));
          const row = epicStore.get(n);
          return row
            ? [{ id, shortId: n, title: row.title, status: row.status }]
            : [];
        }),
    });

    rooms = kit.alepha.inject(ChatRoomController);
    messages = kit.alepha.inject(ChatMessageController);
  });

  afterEach(async () => {
    await kit.stop();
  });

  const makeFile = (name: string) =>
    new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, {
      type: "image/png",
    });

  const upload = async (user: { id: string; roles: string[] }, name: string) =>
    (
      await messages.uploadChatAttachment.fetch(
        {
          params: { projectId: kit.projectId },
          body: { file: makeFile(name) },
        },
        { user },
      )
    ).data;

  const general = async () =>
    (
      await rooms.listChatRooms.fetch(
        { params: { projectId: kit.projectId } },
        { user: kit.owner },
      )
    ).data.items.find((it) => it.name === "general")!;

  const statusOf = async (call: () => Promise<unknown>): Promise<number> => {
    try {
      await call();
      return 200;
    } catch (error) {
      if (error instanceof HttpError) return error.status;
      throw error;
    }
  };

  it("lists room files newest first, paged on the server, excluding deleted messages", async ({
    expect,
  }) => {
    const room = await general();
    const f1 = await upload(kit.member, "first.png");
    const m1 = (
      await messages.sendChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          body: { body: "one", attachments: [f1.id] },
        },
        { user: kit.member },
      )
    ).data;

    const fDel = await upload(kit.member, "deleted.png");
    const mDel = (
      await messages.sendChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          body: { body: "gone", attachments: [fDel.id] },
        },
        { user: kit.member },
      )
    ).data;
    await messages.deleteChatMessage.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: room.id,
          messageId: mDel.id,
        },
      },
      { user: kit.member },
    );

    const f2 = await upload(kit.owner, "second.png");
    const f3 = await upload(kit.owner, "third.png");
    const m2 = (
      await messages.sendChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          body: { body: "two", attachments: [f2.id, f3.id] },
        },
        { user: kit.owner },
      )
    ).data;

    const page1 = (
      await messages.listChatRoomFiles.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          query: { limit: 2, offset: 0 },
        },
        { user: kit.viewer },
      )
    ).data;
    expect(page1.hasMore).toBe(true);
    expect(page1.items.map((it) => it.name)).toEqual([
      "second.png",
      "third.png",
    ]);
    expect(page1.items[0]).toMatchObject({
      id: f2.id,
      url: `/api/files/${f2.id}`,
      messageId: m2.id,
      authorId: kit.owner.id,
    });

    const page2 = (
      await messages.listChatRoomFiles.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          query: { limit: 2, offset: 2 },
        },
        { user: kit.viewer },
      )
    ).data;
    expect(page2.hasMore).toBe(false);
    expect(page2.items.map((it) => it.name)).toEqual(["first.png"]);
    expect(page2.items[0]?.messageId).toBe(m1.id);
  });

  it("lists referenced Lore items each once, most recently mentioned first, with title and state, paged", async ({
    expect,
  }) => {
    const room = await general();
    await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: room.id },
        body: { body: "Started #Q1 and #F7 and unknown #Q999" },
      },
      { user: kit.member },
    );
    await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: room.id },
        body: { body: "Check #E4 and #Q2" },
      },
      { user: kit.owner },
    );
    // Re-mentioning #Q1 moves it to the top and keeps it listed once.
    const latest = (
      await messages.sendChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          body: { body: "Back to #Q1 now" },
        },
        { user: kit.member },
      )
    ).data;

    // A deleted message's reference (#Q3) is excluded.
    const deleted = (
      await messages.sendChatMessage.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          body: { body: "Ignore #Q3" },
        },
        { user: kit.member },
      )
    ).data;
    await messages.deleteChatMessage.fetch(
      {
        params: {
          projectId: kit.projectId,
          roomId: room.id,
          messageId: deleted.id,
        },
      },
      { user: kit.member },
    );

    const page1 = (
      await messages.listChatRoomLinks.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          query: { limit: 2, offset: 0 },
        },
        { user: kit.owner },
      )
    ).data;
    expect(page1.hasMore).toBe(true);
    expect(page1.items).toEqual([
      expect.objectContaining({
        kind: "quest",
        letter: "Q",
        shortId: 1,
        title: "First quest",
        status: "todo",
        messageId: latest.id,
      }),
      expect.objectContaining({
        kind: "epic",
        letter: "E",
        shortId: 4,
        title: "Chat inspector epic",
        status: "ready",
      }),
    ]);

    const page2 = (
      await messages.listChatRoomLinks.fetch(
        {
          params: { projectId: kit.projectId, roomId: room.id },
          query: { limit: 2, offset: 2 },
        },
        { user: kit.owner },
      )
    ).data;
    expect(page2.hasMore).toBe(false);
    expect(page2.items.map((it) => `${it.letter}${it.shortId}`)).toEqual([
      "Q2",
      "F7",
    ]);
  });

  it("enforces private-room 404 privacy on Files, Links, and ChatFileAccess", async ({
    expect,
  }) => {
    const secret = (
      await rooms.createChatRoom.fetch(
        {
          params: { projectId: kit.projectId },
          body: { name: "vault", private: true },
        },
        { user: kit.member },
      )
    ).data;
    const file = await upload(kit.member, "secret.png");
    await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: secret.id },
        body: { body: "Private plan for #Q1", attachments: [file.id] },
      },
      { user: kit.member },
    );

    // Owner holds chat:read but is NOT a member of the private room -> 404.
    expect(
      await statusOf(() =>
        messages.listChatRoomFiles.fetch(
          { params: { projectId: kit.projectId, roomId: secret.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);
    expect(
      await statusOf(() =>
        messages.listChatRoomLinks.fetch(
          { params: { projectId: kit.projectId, roomId: secret.id } },
          { user: kit.owner },
        ),
      ),
    ).toBe(404);

    // ChatFileAccess also refuses the file with 404 to non-members.
    const rule = kit.alepha
      .inject(FileAccessRegistry)
      .rule(ChatBuckets.ATTACHMENT_BUCKET)!;
    expect(await statusOf(() => rule(file.id, { id: kit.owner.id }))).toBe(404);

    // Member of the private room reads both cleanly.
    const files = (
      await messages.listChatRoomFiles.fetch(
        { params: { projectId: kit.projectId, roomId: secret.id } },
        { user: kit.member },
      )
    ).data;
    const links = (
      await messages.listChatRoomLinks.fetch(
        { params: { projectId: kit.projectId, roomId: secret.id } },
        { user: kit.member },
      )
    ).data;
    expect(files.items).toHaveLength(1);
    expect(links.items).toHaveLength(1);
    expect(await rule(file.id, { id: kit.member.id })).toEqual({
      projectId: kit.projectId,
      permission: "chat:read",
    });
  });

  it("filters referenced Links by per-kind resource permissions", async ({
    expect,
  }) => {
    const resources = kit.alepha.inject(ResourceRegistry);
    resources.register({
      kind: "secret",
      letter: "S",
      order: 9,
      permission: "project:edit",
      resolveNumbers: async (_projectId, numbers) =>
        new Map(numbers.filter((n) => n === 9).map((n) => [n, "secret-9"])),
      describe: async (_projectId, ids): Promise<ResourceRef[]> =>
        ids.flatMap((id) =>
          id === "secret-9"
            ? [{ id, shortId: 9, title: "Restricted item", status: "open" }]
            : [],
        ),
    });

    const room = await general();
    await messages.sendChatMessage.fetch(
      {
        params: { projectId: kit.projectId, roomId: room.id },
        body: { body: "Check #Q1 and #S9" },
      },
      { user: kit.owner },
    );

    const ownerLinks = (
      await messages.listChatRoomLinks.fetch(
        { params: { projectId: kit.projectId, roomId: room.id } },
        { user: kit.owner },
      )
    ).data;
    expect(ownerLinks.items.map((it) => `${it.letter}${it.shortId}`)).toEqual([
      "Q1",
      "S9",
    ]);

    const viewerLinks = (
      await messages.listChatRoomLinks.fetch(
        { params: { projectId: kit.projectId, roomId: room.id } },
        { user: kit.viewer },
      )
    ).data;
    expect(viewerLinks.items.map((it) => `${it.letter}${it.shortId}`)).toEqual([
      "Q1",
    ]);
  });
});
