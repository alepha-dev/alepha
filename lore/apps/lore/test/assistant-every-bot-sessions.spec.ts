import { ChatAssistantController } from "@lore/chat/api";
import { ProjectCapabilityController } from "@lore/core/api";
import type { HostJobStatus, PromptJobCause } from "@lore/core/schemas";
import { createTestMemberByProjectId, TripCounter } from "@lore/core/testing";
import { RankService } from "alepha/api/organizations";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * The Bots sidebar's list (#Q5958): every bot's sessions in one order, the
 * filter, the order and the paging in the database.
 */
describe("every bot's sessions in one list (#Q5958)", () => {
  let w: AutomationWorld;
  let trips: TripCounter;
  let clock: number;

  beforeEach(async () => {
    w = await automationWorld({}, (alepha) => {
      alepha.with(TripCounter);
    });
    trips = w.alepha.inject(TripCounter);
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

  // A session's last activity: each is a minute after the one before.
  const tick = () => new Date((clock += 60_000)).toISOString();

  const chat = async (
    title: string,
    over: { userId?: string; agent?: string; pinnedAt?: string } = {},
  ) => {
    const userId = over.userId ?? w.owner.id;
    const room = await w.repos.chatRooms.create({
      projectId: w.projectId,
      name: `personal-${crypto.randomUUID()}`,
      private: true,
      createdBy: userId,
      personalOf: userId,
      agent: over.agent ?? "lore",
      title,
      updatedAt: tick(),
      ...(over.pinnedAt ? { pinnedAt: over.pinnedAt } : {}),
    });
    return room.id;
  };

  const job = async (
    title: string,
    over: {
      status?: HostJobStatus;
      cause?: PromptJobCause;
      agent?: string;
      asks?: "waiting" | "answered";
      pinnedAt?: string;
    } = {},
  ) => {
    const at = tick();
    const row = await w.repos.jobs.create({
      projectId: w.projectId,
      kind: "agent",
      status: over.status ?? "succeeded",
      queuedAt: at,
      input: { prompt: title, timeoutSeconds: 60 },
      ...(over.cause ? { cause: over.cause } : {}),
    });
    const agent = over.agent ?? "runner";
    const room = await w.repos.chatRooms.create({
      projectId: w.projectId,
      name: `job-${row.id}`,
      private: true,
      agent,
      hostJobId: row.id,
      title,
      updatedAt: at,
      ...(over.pinnedAt ? { pinnedAt: over.pinnedAt } : {}),
    });
    if (over.asks) {
      await w.repos.chatMessages.create({
        roomId: room.id,
        agent,
        body: "",
        references: [],
        agentRun: {
          status: over.asks === "waiting" ? "paused" : "done",
          mentionerId: w.owner.id,
          jobId: row.id,
          pending: {
            kind: "ask",
            id: crypto.randomUUID(),
            input: {
              questions: [
                {
                  question: "Which one?",
                  options: [{ label: "This" }, { label: "That" }],
                },
              ],
            },
            createdAt: at,
            ...(over.asks === "answered" ? { decidedAt: at } : {}),
          },
        },
      });
    }
    return room.id;
  };

  const list = async (
    query: {
      agentId?: string;
      all?: boolean;
      automated?: boolean;
      before?: string;
    },
    user: UserAccountToken = w.owner,
  ) =>
    w.alepha
      .inject(ChatAssistantController)
      .listAssistantConversations.run(
        { params: { projectId: w.projectId }, query },
        { user },
      );

  const titles = (page: { items: Array<{ title?: string }> }) =>
    page.items.map((it) => it.title);

  it("keeps out the automated runs that ended well, until asked for", async ({
    expect,
  }) => {
    await chat("My chat");
    await job("By hand", { cause: { kind: "hand" } });
    await job("Before causes were kept");
    await job("Landed by hand", { cause: { kind: "landing", byHand: true } });
    await job("Nightly", { cause: { kind: "schedule" } });
    await job("Cancelled event", {
      cause: { kind: "event", event: "quest.created" },
      status: "cancelled",
    });
    await job("Landing", { cause: { kind: "landing" } });
    await job("Next of a chain", { cause: { kind: "chain", origin: "hand" } });
    await job("Continued", {
      cause: { kind: "continuation", origin: "hand" },
    });
    await job("Failed nightly", {
      cause: { kind: "schedule" },
      status: "failed",
    });
    await job("Timed out", {
      cause: { kind: "schedule" },
      status: "timed_out",
    });
    await job("Queued event", { cause: { kind: "event" }, status: "queued" });
    await job("Running event", { cause: { kind: "event" }, status: "running" });
    await job("Asked, waiting", {
      cause: { kind: "schedule" },
      asks: "waiting",
    });
    await job("Asked, answered", {
      cause: { kind: "schedule" },
      asks: "answered",
    });
    await job("Pinned nightly", {
      cause: { kind: "schedule" },
      pinnedAt: tick(),
    });

    const page = await list({ all: true });
    expect(titles(page)).toEqual([
      "Pinned nightly",
      "Asked, waiting",
      "Running event",
      "Queued event",
      "Timed out",
      "Failed nightly",
      "Landed by hand",
      "Before causes were kept",
      "By hand",
      "My chat",
    ]);
    expect(page.hasMore).toBe(false);
    expect(page.items.find((it) => it.title === "Asked, waiting")?.status).toBe(
      "paused",
    );

    const everything = await list({ all: true, automated: true });
    expect(titles(everything)).toHaveLength(16);
    // Its own list, or the Lander's, holds every run, as it did.
    expect(titles(await list({ agentId: "runner" }))).toHaveLength(15);
    expect(titles(await list({ agentId: "runner", automated: false }))).toEqual(
      titles(page).filter((title) => title !== "My chat"),
    );
  });

  it("orders chats and job sessions together, a full page at a time, on one cursor", async ({
    expect,
  }) => {
    for (let i = 0; i < 40; i++) {
      await chat(`chat ${i}`);
      await job(`hidden ${i}`, { cause: { kind: "schedule" } });
      await job(`job ${i}`, { cause: { kind: "hand" } });
    }
    const first = await list({ all: true });
    expect(first.items).toHaveLength(50);
    expect(first.hasMore).toBe(true);
    expect(titles(first).slice(0, 3)).toEqual(["job 39", "chat 39", "job 38"]);

    const second = await list({ all: true, before: first.nextCursor! });
    expect(second.items).toHaveLength(30);
    expect(second.hasMore).toBe(false);
    expect(titles(second).at(-1)).toBe("chat 0");
    expect(
      new Set([...first.items, ...second.items].map((it) => it.id)).size,
    ).toBe(80);
    expect(
      [...titles(first), ...titles(second)].some((it) =>
        it?.startsWith("hidden"),
      ),
    ).toBe(false);
  });

  it("titles job sessions from their job, and reads neither its prompt's text nor its reply (#Q6318)", async ({
    expect,
  }) => {
    const untitled = async (
      over: Partial<Parameters<typeof w.repos.jobs.create>[0]>,
    ) => {
      const id = await job("", { cause: { kind: "hand" } });
      const room = await w.repos.chatRooms.getById(id);
      await w.repos.jobs.updateById(room.hostJobId!, {
        result: "r".repeat(30_000),
        ...over,
      });
    };
    const text = "p".repeat(100_000);
    const movedAt = "2026-12-30T10:00:00.000Z";
    await untitled({
      prompt: "work-quest",
      lastEventAt: movedAt,
      input: { prompt: text, timeoutSeconds: 60, about: { title: "Work it" } },
      args: [{ name: "quest", type: "quest", value: "9", reference: "#Q12" }],
    });
    await untitled({
      prompt: "triage",
      status: "running",
      startedAt: new Date().toISOString(),
      lastEventAt: movedAt,
      input: {
        prompt: text,
        timeoutSeconds: 60,
        idleSeconds: 120,
        about: { title: "Triage", feedback: 3, errors: 1 },
      },
    });
    // Sent, and not picked up by its machine: it waits (#Q6536).
    await untitled({
      prompt: "my-own-prompt",
      status: "running",
      input: { prompt: text, timeoutSeconds: 60 },
    });

    const columns: Array<string[] | undefined> = [];
    w.alepha.events.on("repository:read:before", ({ tableName, query }) => {
      if (tableName === "host_jobs") columns.push(query.columns);
    });
    const page = await list({ all: true });
    expect(
      page.items.map(({ title, prompt, jobStatus, warm }) => ({
        title,
        prompt,
        jobStatus,
        warm,
      })),
    ).toEqual([
      {
        title: "my-own-prompt",
        prompt: "my-own-prompt",
        jobStatus: "queued",
        warm: false,
      },
      {
        title: "Triage · 3 feedback, 1 error",
        prompt: "triage",
        jobStatus: "running",
        warm: true,
      },
      {
        title: "Work it · #Q12",
        prompt: "work-quest",
        jobStatus: "succeeded",
        warm: false,
      },
    ]);
    // What says a running job is silent (#Q6544), and nothing of an ended one.
    expect(
      page.items.map(({ lastEventAt, idleSeconds }) => ({
        lastEventAt,
        idleSeconds,
      })),
    ).toEqual([{}, { lastEventAt: movedAt, idleSeconds: 120 }, {}]);
    expect(columns).toEqual([
      ["id", "kind", "status", "startedAt", "prompt", "args", "lastEventAt"],
    ]);
  });

  it("reads a full page in as many statements as a short one", async ({
    expect,
  }) => {
    await chat("one chat");
    await job("one job", { cause: { kind: "hand" } });
    const count = async () => {
      await list({ all: true });
      trips.reset();
      await list({ all: true });
      return trips.statements;
    };
    const short = await count();
    for (let i = 0; i < 20; i++) {
      await chat(`chat ${i}`);
      await job(`job ${i}`, { cause: { kind: "hand" } });
    }
    expect(await count()).toBe(short);
  });

  it("shows a member their own chats only, and no job session without machine:read", async ({
    expect,
  }) => {
    await chat("The owner's chat");
    await job("A shared job", { cause: { kind: "hand" } });
    const { id } = await w.entities.users.create({ roles: ["user"] });
    const { organizationId } = await createTestMemberByProjectId(
      w.alepha,
      w.projectId,
      w.owner.id,
    );
    const rank = (permissions: string[]) =>
      w.alepha
        .inject(RankService)
        .save(
          organizationId,
          { key: "plain-reader", name: "Plain reader", permissions },
          w.owner,
        );
    await rank(["project:read"]);
    await createTestMemberByProjectId(w.alepha, w.projectId, id, {
      rank: "plain-reader",
    });
    const member: UserAccountToken = { id, roles: ["user"] };
    await chat("Their chat", { userId: id });

    expect(titles(await list({ all: true, automated: true }, member))).toEqual([
      "Their chat",
    ]);
    await expect(list({ agentId: "runner" }, member)).rejects.toThrow();

    await rank(["project:read", "machine:read"]);
    expect(titles(await list({ all: true }, member))).toEqual([
      "Their chat",
      "A shared job",
    ]);

    // Prompts off: the list still loads, with the chats alone.
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "prompts" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    expect(titles(await list({ all: true }, member))).toEqual(["Their chat"]);
  });
});
