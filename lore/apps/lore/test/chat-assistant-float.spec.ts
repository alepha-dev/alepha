import {
  BotController,
  ChatAssistantController,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import { ChatTools } from "@lore/chat/mcp";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { ChatToolPolicy } from "@lore/core/schemas";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import { currentUserAtom, type UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Assistant float personal rooms & host-backed endpoints (#E202, #Q4898):
 * - `getAssistantStatus` requires `chat` capability, reports `enabled` from
 *   `BotEngine.of(projectId)`, and reports `allowed: false, reason: "role"`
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

  it("gates status on host engine and ai:chat permission, not on chat capability", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);

    // No engine yet -> enabled: false (prompts is still enabled on automationWorld).
    const beforeEngine = await assistant.getAssistantStatus.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(beforeEngine).toMatchObject({
      enabled: false,
      allowed: false,
      unavailable: { code: expect.any(String), reason: expect.any(String) },
    });
    // The session says the same, so an open one is held too (#Q6607).
    const heldSession = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(heldSession.unavailable).toEqual(beforeEngine.unavailable);

    // Enable host engine -> enabled: true, allowed: true for member with ai:chat.
    await enableEngine();
    const withEngine = await assistant.getAssistantStatus.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(withEngine).toMatchObject({ enabled: true, allowed: true });
    expect(withEngine.unavailable).toBeUndefined();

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
    expect(guestStatus).toMatchObject({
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

    // Turn chat off while prompts is on -> Lore stays enabled, since bots are
    // not Chat's (#Q5697), and Job sessions stay enabled (#E236).
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    const promptsOnly = await assistant.getAssistantStatus.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(promptsOnly).toMatchObject({
      enabled: true,
      allowed: true,
      jobsEnabled: true,
      jobsAllowed: true,
    });

    // Turn prompts off too -> Lore still answers, and Job sessions are gone.
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "prompts" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    const neither = await assistant.getAssistantStatus.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(neither).toMatchObject({ enabled: true, allowed: true });
    expect(neither.jobsEnabled).toBeUndefined();
  });

  it("hides personal rooms from Chat lists & unreads, isolates per agent and member, carries pageContext, and stops turns", async ({
    expect,
  }) => {
    await enableEngine();
    const assistant = w.alepha.inject(ChatAssistantController);
    const rooms = w.alepha.inject(ChatRoomController);
    const messages = w.alepha.inject(ChatMessageController);
    const agents = w.alepha.inject(BotController);

    const jarvis = await agents.createBot.run(
      {
        params: { projectId: w.projectId },
        body: { name: "Jarvis", prePrompt: "Be sharp." },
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

  it("sends an image with a message, names it to the agent's turn, and lets only the member's agent open it (#Q5160)", async ({
    expect,
  }) => {
    await enableEngine();
    const assistant = w.alepha.inject(ChatAssistantController);
    const messages = w.alepha.inject(ChatMessageController);
    const png = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
      "bug.png",
      {
        type: "image/png",
      },
    );
    const uploaded = (
      await messages.uploadChatAttachment.fetch(
        { params: { projectId: w.projectId }, body: { file: png } },
        { user: w.owner },
      )
    ).data;

    // An image alone, no text: the message carries it.
    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { attachments: [uploaded.id] },
      },
      { user: w.owner },
    );
    expect(sent.message.attachments.map((it) => it.name)).toEqual(["bug.png"]);
    expect(sent.answer?.agentRun?.status).toBe("running");

    // The agent's turn names the file and the tool that opens it.
    const jobs = await w.repos.jobs.findMany({
      where: { projectId: { eq: w.projectId } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    const prompt = jobs[0]?.input.prompt ?? "";
    expect(prompt).toContain("chat_attachment_get");
    expect(prompt).toContain(uploaded.id);
    expect(prompt).toContain("bug.png (image/png");

    // Every chat may call the tool, a narrowed agent included.
    expect(
      ChatToolPolicy.isAllowed(ChatToolPolicy.ATTACHMENT_TOOL, {
        allowedTools: ["quest_get"],
      }),
    ).toBe(true);

    // The tool, as the member's agent calls it: the image, inline.
    const tools = w.alepha.inject(ChatTools);
    const opened = await w.alepha.context.run(() => {
      w.alepha.store.set(currentUserAtom, w.owner);
      return tools.chat_attachment_get.execute({
        project: w.projectId,
        file: uploaded.id,
      });
    });
    expect(opened).toEqual({
      content: [
        {
          type: "image",
          mimeType: "image/png",
          data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64"),
        },
      ],
    });

    // Another member does not see the owner's personal room, nor its file.
    const otherUser = await w.entities.users.create({
      roles: ["user"],
      email: "teammate-files@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, otherUser.id, {
      rank: "member",
    });
    await expect(
      messages.getChatAttachment.run(
        { params: { projectId: w.projectId, fileId: uploaded.id } },
        {
          user: {
            id: otherUser.id,
            email: otherUser.email,
            name: otherUser.username,
            roles: ["user"],
          },
        },
      ),
    ).rejects.toThrow();

    // A message needs words or a file.
    await expect(
      assistant.sendAssistantMessage.run(
        { params: { projectId: w.projectId }, body: {} },
        { user: w.owner },
      ),
    ).rejects.toThrow();
  });

  it("stores the page's idempotency key on the message it sends, so the page matches its optimistic copy (#Q5754)", async ({
    expect,
  }) => {
    await enableEngine();
    const assistant = w.alepha.inject(ChatAssistantController);
    const key = crypto.randomUUID();

    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { body: "Hello", idempotencyKey: key },
      },
      { user: w.owner },
    );

    expect(sent.message.idempotencyKey).toBe(key);
    const page = await w.alepha
      .inject(ChatMessageController)
      .listChatMessages.run(
        { params: { projectId: w.projectId, roomId: sent.roomId }, query: {} },
        { user: w.owner },
      );
    expect(page.items.find((it) => it.id === sent.message.id)).toMatchObject({
      idempotencyKey: key,
    });
  });
});
