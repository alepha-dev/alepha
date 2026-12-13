import {
  ChatAgentController,
  ChatAssistantController,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Assistant float personal rooms & host-backed endpoints (#E202, #Q4898):
 * - `getAssistantStatus` requires `chat` capability, reports `enabled` from
 *   `ChatAgentEngine.of(projectId)`, and reports `allowed: false, reason: "role"`
 *   when the caller lacks `ai:chat`.
 * - `sendAssistantMessage` creates hidden personal rooms (`personalOf`, `agent`)
 *   that are excluded from `listChatRooms` and `getChatUnreadCounts`, carry
 *   `<page-context>` into `ChatHostSessions`, and isolate history per agent.
 * - Another member receives 404 on another member's personal room.
 * - `decideAssistantCall` and `stopAssistantTurn` operate on the owner's
 *   personal room only.
 */
describe("assistant float personal rooms (#Q4898)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-assistant-float-0123456789",
    });
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  const enableEngine = async () => {
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "claude",
          kind: "agent",
          found: true,
          version: "2",
          messages: true,
        },
      ],
    });
    await w.alepha.inject(AgentAccountService).create(
      w.projectId,
      {
        agent: "claude",
        kind: "subscription",
        name: "Work Claude",
        secret: "sk-ant-oat01-test-key-0123456789",
      },
      w.owner,
    );
  };

  it("gates status on chat capability, host engine, and ai:chat permission", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);

    // No engine yet -> enabled: false.
    const beforeEngine = await assistant.getAssistantStatus.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(beforeEngine).toEqual({ enabled: false, allowed: false });

    // Enable host engine -> enabled: true, allowed: true for member with ai:chat.
    await enableEngine();
    const withEngine = await assistant.getAssistantStatus.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(withEngine).toEqual({ enabled: true, allowed: true });

    // User without ai:chat -> enabled: true, allowed: false, reason: "role", and send is 403.
    const guestUser = await w.entities.users.create({
      roles: ["user"],
      email: "guest@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, guestUser.id, {
      rank: "member",
    });
    const guest: UserAccountToken = {
      id: guestUser.id,
      email: guestUser.email,
      name: guestUser.username,
      roles: ["user"],
      permissionScope: ["project:read", "chat:read"],
    };
    const guestStatus = await assistant.getAssistantStatus.run(
      { params: { projectId: w.projectId } },
      { user: guest },
    );
    expect(guestStatus).toEqual({
      enabled: true,
      allowed: false,
      reason: "role",
    });
    await expect(
      assistant.sendAssistantMessage.run(
        {
          params: { projectId: w.projectId },
          body: { body: "Hello?" },
        },
        { user: guest },
      ),
    ).rejects.toThrow(/role/i);

    // Turn chat off -> endpoint returns 404 (not reachable).
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    await expect(
      assistant.getAssistantStatus.run(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      ),
    ).rejects.toThrow();
  });

  it("hides personal rooms from Chat lists & unreads, isolates per agent and member, carries pageContext, and stops turns", async ({
    expect,
  }) => {
    await enableEngine();
    const assistant = w.alepha.inject(ChatAssistantController);
    const rooms = w.alepha.inject(ChatRoomController);
    const messages = w.alepha.inject(ChatMessageController);
    const agents = w.alepha.inject(ChatAgentController);

    const jarvis = await agents.createChatAgent.run(
      {
        params: { projectId: w.projectId },
        body: { handle: "jarvis", name: "Jarvis", prePrompt: "Be sharp." },
      },
      { user: w.owner },
    );

    // First conversation with Lore carrying pageContext.
    const first = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: {
          body: "What is missing in this quest?",
          pageContext: {
            route: "/acme/quests/12",
            page: "quest",
            data: { projectId: w.projectId, shown: { reference: "#Q12" } },
          },
        },
      },
      { user: w.owner },
    );
    expect(first.roomId).toBeDefined();
    expect(first.message.body).toBe("What is missing in this quest?");
    expect(first.answer?.agent).toBe("lore");
    expect(first.answer?.agentRun?.status).toBe("running");

    // Verify host job prompt includes <page-context>.
    const jobs = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    expect(jobs[0]?.input.prompt).toContain("<page-context>");
    expect(jobs[0]?.input.prompt).toContain("#Q12");

    // Second conversation with Lore, plus one with Jarvis.
    const second = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { body: "List open epics" },
      },
      { user: w.owner },
    );
    const jarvisConv = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { agentId: jarvis.id, body: "Audit our priorities" },
      },
      { user: w.owner },
    );
    expect(jarvisConv.answer?.agent).toBe("jarvis");

    // Visible room list and unread counts exclude all personal rooms!
    const visible = await rooms.listChatRooms.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(visible.items.map((it) => it.name)).toEqual(["general"]);
    const unread = await messages.getChatUnreadCounts.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(unread.items).toEqual([]);

    // History lists Lore's 2 conversations separately from Jarvis's 1.
    const loreHistory = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(loreHistory.items.map((it) => it.id).sort()).toEqual(
      [first.roomId, second.roomId].sort(),
    );
    expect(
      loreHistory.items
        .map((it) => it.title ?? "")
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["List open epics", "What is missing in this quest?"]);

    const jarvisHistory = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: jarvis.id } },
      { user: w.owner },
    );
    expect(jarvisHistory.items).toHaveLength(1);
    expect(jarvisHistory.items[0]!.id).toBe(jarvisConv.roomId);
    expect(jarvisHistory.items[0]!.title).toBe("Audit our priorities");

    // Another member gets 404 on the owner's personal room.
    const otherUser = await w.entities.users.create({
      roles: ["user"],
      email: "teammate@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, otherUser.id, {
      rank: "member",
    });
    const teammate: UserAccountToken = {
      id: otherUser.id,
      email: otherUser.email,
      name: otherUser.username,
      roles: ["user"],
    };
    await expect(
      messages.listChatMessages.run(
        { params: { projectId: w.projectId, roomId: first.roomId }, query: {} },
        { user: teammate },
      ),
    ).rejects.toThrow(/not found/i);
    await expect(
      assistant.stopAssistantTurn.run(
        { params: { projectId: w.projectId, roomId: first.roomId } },
        { user: teammate },
      ),
    ).rejects.toThrow(/not found/i);

    // Personal room refuses rename/archive/invite/leave.
    await expect(
      rooms.renameChatRoom.run(
        {
          params: { projectId: w.projectId, roomId: first.roomId },
          body: { name: "renamed" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/personal/i);

    // Stop cancels the running host job and marks the answer done, preserving streamed text.
    const machine = await w.repos.machines.getById(w.machineId);
    const jobId = jobs[0]!.id;
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(jobId);
    if (dispatched.commandId) {
      await ackMachineCommand(w.alepha, w.machineId, {
        id: dispatched.commandId,
        status: "running",
      });
      await w.alepha.inject(HostJobService).appendLog(machine, {
        type: "log",
        id: dispatched.commandId,
        stream: "stdout",
        data: `${JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Partial reply" } } })}\n`,
        offset: 0,
      });
    }
    await assistant.stopAssistantTurn.run(
      { params: { projectId: w.projectId, roomId: first.roomId } },
      { user: w.owner },
    );
    const afterStop = await messages.listChatMessages.run(
      { params: { projectId: w.projectId, roomId: first.roomId }, query: {} },
      { user: w.owner },
    );
    const answerAfterStop = afterStop.items.find((it) => it.agent === "lore");
    expect(answerAfterStop?.agentRun?.status).toBe("done");
    expect(answerAfterStop?.body).toContain("Partial reply");
  });
});
