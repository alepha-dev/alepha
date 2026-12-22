import {
  BotController,
  ChatMessageController,
  ChatPersonalRoomService,
  ChatRoomController,
} from "@lore/chat/api";
import {
  ProjectCapabilityController,
  ProjectDashboardController,
  ProjectSecurityService,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { RankService } from "alepha/api/organizations";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";
import { createTestQuest } from "./fixtures/entities.ts";

/**
 * A card a bot showed, pinned to a dashboard (#Q5930): the server copies the
 * stored card, for a member who may change the project and read the room, and
 * the board they were looking at keeps its tiles.
 */
describe("pin a chat card to a dashboard (#Q5930)", () => {
  let w: AutomationWorld;
  let roomId: string;

  const card = {
    v: 1,
    title: "Open work",
    blocks: [
      {
        type: "stat",
        label: "Open quests",
        value: 12,
        source: { tool: "quest_list" },
      },
    ],
  };

  beforeEach(async () => {
    w = await automationWorld();
    await setChat(true);
    const rooms = await w.alepha
      .inject(ChatRoomController)
      .listChatRooms.run(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      );
    roomId = rooms.items.find((it) => it.name === "general")!.id;
  });

  afterEach(async () => {
    await w.stop();
  });

  const setChat = (enabled: boolean) =>
    w.alepha
      .inject(ProjectCapabilityController)
      .setCapability.run(
        { params: { projectId: w.projectId, key: "chat" }, body: { enabled } },
        { user: w.owner },
      );

  const answerWith = (cards: object[], room = roomId) =>
    w.repos.chatMessages.create({
      roomId: room,
      agent: "lore",
      body: "",
      references: [],
      agentRun: { status: "done", mentionerId: w.owner.id },
      cards: cards as never,
    });

  const pin = async (
    messageId: string,
    options: {
      index?: number;
      user?: UserAccountToken;
      room?: string;
      dashboardId?: number;
    } = {},
  ) =>
    (
      await w.alepha.inject(ChatMessageController).pinChatCard.fetch(
        {
          params: {
            projectId: w.projectId,
            roomId: options.room ?? roomId,
            messageId,
            index: options.index ?? 0,
          },
          body:
            options.dashboardId !== undefined
              ? { dashboardId: options.dashboardId }
              : {},
        },
        { user: options.user ?? w.owner },
      )
    ).data;

  const board = () =>
    w.alepha
      .inject(ProjectDashboardController)
      .getProjectDashboard.run(
        { params: { projectId: w.projectId }, query: {} },
        { user: w.owner },
      );

  /**
   * A member whose rank holds `permissions` and nothing else.
   */
  const memberWith = async (
    permissions: string[],
  ): Promise<UserAccountToken> => {
    const organizationId = await w.alepha
      .inject(ProjectSecurityService)
      .organizationIdOf(w.projectId);
    const key = `rank-${crypto.randomUUID().slice(0, 8)}`;
    await w.alepha
      .inject(RankService)
      .save(organizationId, { key, name: key, permissions }, w.owner);
    const user = await w.entities.users.create({ roles: ["user"] });
    await createTestMemberByProjectId(w.alepha, w.projectId, user.id, {
      rank: key,
    });
    return { id: user.id, roles: ["user"] };
  };

  it("copies the stored card, verified and dated from when the bot showed it", async ({
    expect,
  }) => {
    const message = await answerWith([{ v: 1, blocks: [] }, card]);
    const tile = await pin(message.id, { index: 1 });
    expect(tile).toMatchObject({
      metric: "card",
      filters: { card },
      verified: true,
      contentAt: message.createdAt,
      size: 2,
      height: 2,
    });
    expect(JSON.stringify(tile)).not.toContain(message.id);
  });

  it("keeps the tile once its bot, the message and the room are gone", async ({
    expect,
  }) => {
    const bot = await w.alepha.inject(BotController).createBot.run(
      {
        params: { projectId: w.projectId },
        body: { name: "Planner", prePrompt: "Plan." },
      },
      { user: w.owner },
    );
    const room = await w.alepha.inject(ChatRoomController).createChatRoom.run(
      {
        params: { projectId: w.projectId },
        body: { name: "ops", private: false },
      },
      { user: w.owner },
    );
    const message = await answerWith([card], room.id);
    await w.repos.chatMessages.updateById(message.id, {
      agent: "planner",
      agentId: bot.id,
    });
    const tile = await pin(message.id, { room: room.id });

    const kept = async () =>
      (await board()).cards.find((it) => it.id === tile.id);
    await w.alepha
      .inject(BotController)
      .deleteBot.run(
        { params: { projectId: w.projectId, botId: bot.id } },
        { user: w.owner },
      );
    expect(await kept()).toBeDefined();
    await w.repos.chatRooms.deleteById(room.id);
    expect(
      await w.repos.chatMessages.findOne({ where: { id: { eq: message.id } } }),
    ).toBeUndefined();
    await setChat(false);
    expect(await kept()).toMatchObject({ filters: { card }, verified: true });
  });

  it("pins on the dashboard named", async ({ expect }) => {
    const api = w.alepha.inject(ProjectDashboardController);
    const made = await api.createProjectDashboard.run(
      { params: { projectId: w.projectId }, body: { name: "Ops" } },
      { user: w.owner },
    );
    const message = await answerWith([card]);
    await pin(message.id, { dashboardId: made.id! });
    const { cards } = await api.listProjectDashboardCards.run(
      {
        params: { projectId: w.projectId },
        query: { dashboardId: made.id! },
      },
      { user: w.owner },
    );
    expect(cards.map((it) => it.metric)).toEqual(["card"]);
    // The first dashboard was not touched.
    expect((await board()).computed).toBe(true);
  });

  it("keeps the tiles of a computed board, and leaves it computed when refused", async ({
    expect,
  }) => {
    const project = await w.repos.projects.getById(w.projectId);
    await createTestQuest(w.alepha, project, {
      heldAt: new Date().toISOString(),
    });
    const before = await board();
    expect(before.computed).toBe(true);
    expect(before.cards.length).toBeGreaterThan(0);

    const asks = await answerWith([
      {
        v: 1,
        blocks: [{ type: "actions", buttons: [{ label: "Go", posts: "Go" }] }],
      },
    ]);
    await expect(pin(asks.id)).rejects.toThrow(/asks for an answer/);
    expect((await board()).computed).toBe(true);

    const message = await answerWith([card]);
    await pin(message.id);
    const after = await board();
    expect(after.computed).toBe(false);
    expect(after.cards.map((it) => it.metric)).toEqual([
      ...before.cards.map((it) => it.metric),
      "card",
    ]);
  });

  it("refuses a card with input, answered or not, and one the format no longer takes", async ({
    expect,
  }) => {
    const input = {
      v: 1,
      blocks: [{ type: "actions", buttons: [{ label: "Go", posts: "Go" }] }],
    };
    const message = await answerWith([
      input,
      {
        ...input,
        answer: {
          at: "2026-01-02T03:04:05.000Z",
          by: w.owner.id,
          value: { posts: "Go" },
        },
      },
      { v: 1, blocks: [{ type: "hologram", beam: 3 }] },
    ]);
    await expect(pin(message.id)).rejects.toThrow(/asks for an answer/);
    await expect(pin(message.id, { index: 1 })).rejects.toThrow(
      /asks for an answer/,
    );
    await expect(pin(message.id, { index: 2 })).rejects.toThrow(
      /cannot be pinned/,
    );
    await expect(pin(message.id, { index: 3 })).rejects.toThrow(
      /Card not found/,
    );
  });

  it("refuses a deleted message, and one of another room", async ({
    expect,
  }) => {
    const message = await answerWith([card]);
    const other = await w.alepha.inject(ChatRoomController).createChatRoom.run(
      {
        params: { projectId: w.projectId },
        body: { name: "ops", private: false },
      },
      { user: w.owner },
    );
    await expect(pin(message.id, { room: other.id })).rejects.toThrow(
      /Message not found/,
    );
    await w.repos.chatMessages.updateById(message.id, {
      deletedAt: new Date().toISOString(),
    });
    await expect(pin(message.id)).rejects.toThrow(/Message not found/);
  });

  it("needs project:update, and chat:read for a room's card", async ({
    expect,
  }) => {
    const message = await answerWith([card]);
    const reader = await memberWith(["project:read", "chat:read"]);
    await expect(pin(message.id, { user: reader })).rejects.toThrow();
    const noChat = await memberWith(["project:read", "project:update"]);
    await expect(pin(message.id, { user: noChat })).rejects.toThrow(
      /chat:read/,
    );
    expect((await board()).computed).toBe(true);

    const both = await memberWith([
      "project:read",
      "project:update",
      "chat:read",
    ]);
    expect(await pin(message.id, { user: both })).toMatchObject({
      verified: true,
    });
  });

  it("refuses a private room the member is not in, and any room with Chat off", async ({
    expect,
  }) => {
    const secret = await w.alepha.inject(ChatRoomController).createChatRoom.run(
      {
        params: { projectId: w.projectId },
        body: { name: "secret", private: true },
      },
      { user: w.owner },
    );
    const message = await answerWith([card], secret.id);
    const user = await memberWith([
      "project:read",
      "project:update",
      "chat:read",
    ]);
    await expect(pin(message.id, { user, room: secret.id })).rejects.toThrow(
      /Room not found/,
    );

    await setChat(false);
    await expect(pin(message.id, { room: secret.id })).rejects.toThrow();
  });

  it("pins from the member's own personal conversation with Chat off, never another's", async ({
    expect,
  }) => {
    await setChat(false);
    const personal = await w.alepha
      .inject(ChatPersonalRoomService)
      .createRoom(w.projectId, w.owner.id);
    const message = await answerWith([card], personal.id);
    const other = await memberWith(["project:read", "project:update"]);
    await expect(
      pin(message.id, { user: other, room: personal.id }),
    ).rejects.toThrow(/Room not found/);
    expect(await pin(message.id, { room: personal.id })).toMatchObject({
      filters: { card },
      verified: true,
    });
  });

  it("refuses a card holding a mockup, saying why (#Q5989)", async ({
    expect,
  }) => {
    const message = await answerWith([
      {
        v: 1,
        blocks: [
          {
            type: "design",
            title: "Cart",
            height: 320,
            file: crypto.randomUUID(),
          },
        ],
      },
    ]);
    await expect(pin(message.id)).rejects.toThrow("cannot be pinned");
  });
});
