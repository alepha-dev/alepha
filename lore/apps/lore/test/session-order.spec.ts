import {
  ChatAssistantController,
  ChatPersonalRoomService,
  chatSessionOrders,
} from "@lore/chat/api";
import { ProjectCapabilityController } from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { RankService } from "alepha/api/organizations";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

class Orders {
  public readonly rows = $repository(chatSessionOrders);
}

/**
 * The order of a member's pinned sessions, theirs alone (#Q6599).
 */
describe("the order of the pinned sessions (#Q6599)", () => {
  let w: AutomationWorld;
  let clock: number;

  beforeEach(async () => {
    w = await automationWorld({}, (alepha) => {
      alepha.with(Orders);
    });
    clock = Date.parse("2026-12-20T08:00:00.000Z");
    for (const key of ["chat", "prompts"] as const) {
      await w.alepha.inject(ProjectCapabilityController).setCapability.run(
        {
          params: { projectId: w.projectId, key },
          body: { enabled: true },
        },
        { user: w.owner },
      );
    }
  });

  afterEach(async () => {
    await w.stop();
  });

  // Each pin is a minute after the one before.
  const tick = () => new Date((clock += 60_000)).toISOString();

  const chat = async (title: string) => {
    const at = tick();
    const { id } = await w.alepha
      .inject(ChatPersonalRoomService)
      .createRoom(w.projectId, w.owner.id);
    await w.repos.chatRooms.updateById(id, {
      title,
      updatedAt: at,
      pinnedAt: at,
    });
    return id;
  };

  const job = async (title: string) => {
    const at = tick();
    const row = await w.repos.jobs.create({
      projectId: w.projectId,
      kind: "agent",
      status: "running",
      queuedAt: at,
      input: { prompt: title, timeoutSeconds: 60 },
    });
    const room = await w.repos.chatRooms.create({
      projectId: w.projectId,
      name: `job-${row.id}`,
      private: true,
      agent: "runner",
      hostJobId: row.id,
      title,
      updatedAt: at,
      pinnedAt: at,
    });
    return room.id;
  };

  /**
   * A member who reads the project's jobs, without `machine:update`.
   */
  const reader = async (): Promise<UserAccountToken> => {
    const { id } = await w.entities.users.create({ roles: ["user"] });
    const { organizationId } = await createTestMemberByProjectId(
      w.alepha,
      w.projectId,
      w.owner.id,
    );
    await w.alepha.inject(RankService).save(
      organizationId,
      {
        key: "job-reader",
        name: "Job reader",
        permissions: ["project:read", "machine:read"],
      },
      w.owner,
    );
    await createTestMemberByProjectId(w.alepha, w.projectId, id, {
      rank: "job-reader",
    });
    return { id, roles: ["user"] };
  };

  const api = () => w.alepha.inject(ChatAssistantController);

  const list = async (
    user: UserAccountToken = w.owner,
    query: { agentId?: string; all?: boolean } = { all: true },
  ) => {
    const { items } = await api().listAssistantConversations.run(
      { params: { projectId: w.projectId }, query },
      { user },
    );
    return items.filter((it) => it.pinned);
  };
  const titles = async (...args: Parameters<typeof list>) =>
    (await list(...args)).map((it) => it.title);

  const order = (ids: string[], user: UserAccountToken = w.owner) =>
    api().orderAssistantConversations.run(
      { params: { projectId: w.projectId }, body: { order: ids } },
      { user },
    );

  const pin = (roomId: string, pinned: boolean, ids?: string[]) =>
    api().setAssistantConversationPinned.run(
      {
        params: { projectId: w.projectId, roomId },
        body: { pinned, ...(ids ? { order: ids } : {}) },
      },
      { user: w.owner },
    );

  it("keeps the order, with a session never placed above it", async ({
    expect,
  }) => {
    const a = await chat("A");
    const b = await chat("B");
    const c = await job("C");
    expect(await titles()).toEqual(["C", "B", "A"]);

    await order([b, a, c]);
    expect(await titles()).toEqual(["B", "A", "C"]);
    expect((await list()).map((it) => it.pinPosition)).toEqual([0, 1, 2]);

    await chat("New");
    await chat("Newer");
    expect(await titles()).toEqual(["Newer", "New", "B", "A", "C"]);
    expect((await list()).map((it) => it.pinPosition)).toEqual([
      undefined,
      undefined,
      0,
      1,
      2,
    ]);

    // Saved over the first one, not beside it.
    await order([c, a, b]);
    const rows = await w.alepha.inject(Orders).rows.findMany({});
    expect(rows).toHaveLength(1);
  });

  it("gives two members an order each, over job sessions neither may pin", async ({
    expect,
  }) => {
    const a = await job("A");
    const b = await job("B");
    const c = await job("C");
    const member = await reader();
    expect(await titles(member)).toEqual(["C", "B", "A"]);

    await order([a, b, c], member);
    expect(await titles(member)).toEqual(["A", "B", "C"]);
    expect(await titles()).toEqual(["C", "B", "A"]);

    await order([b, c, a]);
    expect(await titles()).toEqual(["B", "C", "A"]);
    expect(await titles(member)).toEqual(["A", "B", "C"]);

    // The pin itself is still the project's.
    await expect(
      api().setAssistantConversationPinned.run(
        {
          params: { projectId: w.projectId, roomId: a },
          body: { pinned: false },
        },
        { user: member },
      ),
    ).rejects.toThrow();
  });

  it("lands a pin where it was dropped, and on top without a place", async ({
    expect,
  }) => {
    const a = await chat("A");
    const b = await chat("B");
    const c = await chat("C");
    await pin(c, false);
    expect(await titles()).toEqual(["B", "A"]);

    await pin(c, true, [b, c, a]);
    expect(await titles()).toEqual(["B", "C", "A"]);

    // Unpinned then pinned again, it is a new one.
    await pin(a, false);
    await pin(a, true);
    expect(await titles()).toEqual(["A", "B", "C"]);
    expect((await list())[0]!.pinPosition).toBeUndefined();
  });

  it("moves one bot's sessions among the places they held", async ({
    expect,
  }) => {
    const a = await chat("A");
    const x = await job("X");
    const b = await chat("B");
    const y = await job("Y");
    await order([a, x, b, y]);

    expect(await titles(w.owner, { agentId: "runner" })).toEqual(["X", "Y"]);
    await order([y, x]);
    expect(await titles(w.owner, { agentId: "runner" })).toEqual(["Y", "X"]);
    expect(await titles()).toEqual(["A", "Y", "B", "X"]);
  });

  it("passes over what the member does not see, or is not pinned", async ({
    expect,
  }) => {
    const a = await job("A");
    const b = await job("B");
    const own = await chat("The owner's own");
    const member = await reader();
    await w.alepha
      .inject(ChatPersonalRoomService)
      .setConversationPinned(w.projectId, b, w.owner.id, false);

    await order([own, b, a, crypto.randomUUID()], member);
    const [row] = await w.alepha.inject(Orders).rows.findMany({});
    expect(row!.pins.map((it) => it.roomId)).toEqual([a]);
  });
});
