import {
  BotController,
  ChatAssistantController,
  ChatMessageController,
  ChatRoomController,
  JobSessionService,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobController,
  HostJobService,
  JobKeyService,
  ProjectCapabilityController,
  ProjectSecurityService,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { QuestController } from "@lore/plan/api";
import { AgentRunController, PromptController } from "@lore/prompts/api";
import { RankService } from "alepha/api/organizations";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Built-in `Job` bot and session-backed prompt runs (#E236, #Q5597):
 * - Reserves `"job"` in `BotService.RESERVED`.
 * - Every `PromptRunService.run` and `AgentRunService.run` job creates a
 *   project-shared `Job` Agent Session room (`personalOf: null`, `agent: "runner"`,
 *   `hostJobId`) excluded from Chat room lists and unreads, isolated from `Lore`.
 * - Preserves `lane: "write" | "read"` and `ak_lorejob_*` pins without setting
 *   `chatSessionId` (zero `ChatToolPolicy` leakage).
 * - Streams stdout via `ChatStreamParser`, finalizes on `host:job:ended`, and
 *   populates `getAssistantSession` with `hostJob` metadata (tokens, cost, args).
 * - Works when `chat` capability is OFF and `prompts` is ON, gated on
 *   `machine:read` independent of `chat:read`/`ai:chat`.
 */
describe("Job Agent Sessions (#E236, #Q5597)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-job-agent-sessions-0123456789",
    });
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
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
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  it("reserves the 'runner' handle for the built-in Runner bot", async ({
    expect,
  }) => {
    const agents = w.alepha.inject(BotController);
    await expect(
      agents.createBot.run(
        {
          params: { projectId: w.projectId },
          body: { name: "Runner", prePrompt: "Test" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/built-in/i);
  });

  it("backs PromptRunService.run and AgentRunService.run with isolated Job sessions, preserves ak_lorejob_* pins without ChatToolPolicy, streams stdout, and populates session metadata", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const agentRuns = w.alepha.inject(AgentRunController);
    const assistant = w.alepha.inject(ChatAssistantController);
    const rooms = w.alepha.inject(ChatRoomController);
    const messages = w.alepha.inject(ChatMessageController);
    const jobsCtrl = w.alepha.inject(HostJobController);
    const jobsService = w.alepha.inject(HostJobService);
    const jobSessions = w.alepha.inject(JobSessionService);
    const jobKeys = w.alepha.inject(JobKeyService);
    const quests = w.alepha.inject(QuestController);

    // Create a quest to run a prompt against.
    const quest = await quests.createQuest.run(
      {
        body: {
          projectId: w.projectId,
          title: "Ship Job sessions",
          area: "core",
          priority: "medium",
        },
      },
      { user: w.owner },
    );

    // Create a custom prompt that runs on a quest.
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "inspect-quest",
          title: "Inspect quest",
          text: "Inspect quest {{quest.reference}} ({{quest.title}}).",
          source: "none",
          args: [{ name: "quest", type: "quest" }],
        },
      },
      { user: w.owner },
    );

    const runOut = await prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "inspect-quest" },
        body: { args: { quest: String(quest.shortId) } },
      },
      { user: w.owner },
    );
    expect(runOut.jobId).toBeDefined();
    expect(runOut.roomId).toBeDefined();
    const jobId = runOut.jobId!;
    const roomId = runOut.roomId!;

    // Verify `chat_rooms` row is project-shared (`personalOf` null, `agent: "runner"`, `hostJobId`).
    const roomRow = await w.repos.chatRooms.findOne({
      where: { id: { eq: roomId } },
    });
    expect(roomRow?.agent).toBe("runner");
    expect(roomRow?.personalOf).toBeFalsy();
    expect(roomRow?.hostJobId).toBe(jobId);

    // Excluded from regular Chat room lists, unreads, and Lore's personal conversations.
    const chatRoomList = await rooms.listChatRooms.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(chatRoomList.items.some((r) => r.id === roomId)).toBe(false);

    const loreConvs = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(loreConvs.items.some((c) => c.id === roomId)).toBe(false);

    const jobConvs = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: "runner" } },
      { user: w.owner },
    );
    expect(jobConvs.items).toHaveLength(1);
    expect(jobConvs.items[0]?.id).toBe(roomId);
    expect(jobConvs.items[0]?.agent).toBe("runner");
    expect(jobConvs.items[0]?.hostJobId).toBe(jobId);
    expect(jobConvs.items[0]?.prompt).toBe("inspect-quest");

    // `HostJobController.getJob` exposes `sessionRoomId`.
    const jobRes = await jobsCtrl.getJob.run(
      { params: { jobId } },
      { user: w.owner },
    );
    expect(jobRes.sessionRoomId).toBe(roomId);

    // Preserved `ak_lorejob_*` security boundary: lane is "read", no chatSessionId.
    const hostJobRow = await w.repos.jobs.findOne({
      where: { id: { eq: jobId } },
    });
    expect(hostJobRow?.input.lane).toBe("read");
    expect(hostJobRow?.input.key?.chatSessionId).toBeUndefined();

    // Mint the job key and confirm ChatToolPolicy.EXCLUDED is NOT applied.
    await jobKeys.mint(
      {
        id: jobId,
        projectId: w.projectId,
        machineId: w.machineId,
        kind: "agent",
        status: "running",
        startedBy: w.owner.id,
        queuedAt: hostJobRow!.queuedAt,
        input: hostJobRow!.input,
      },
      { questId: quest.shortId },
    );
    const keyRow = await jobKeys.scopeOf({
      ...w.owner,
      credential: {
        type: "api-key",
        id: (await w.alepha
          .inject(JobKeyService)
          ["rows"].findOne({ where: { jobId: { eq: jobId } } }))!.apiKeyId,
      },
    } as UserAccountToken);
    expect(keyRow?.chatSessionId).toBeFalsy();
    // Allowed: tools excluded in chat (like quest_attachment_get) pass JobKeyService.check for pinned quest.
    expect(() =>
      jobKeys.check(keyRow!, "quest_attachment_get", {
        shortId: quest.shortId,
      }),
    ).not.toThrow();
    // Still refuses unpinned quest!
    expect(() =>
      jobKeys.check(keyRow!, "quest_get", { shortId: quest.shortId + 99 }),
    ).toThrow(/quest/i);

    // Opening prompt + running assistant message exist in the session room.
    const initialMsgs = await messages.listChatMessages.run(
      { params: { projectId: w.projectId, roomId }, query: {} },
      { user: w.owner },
    );
    const chrono = initialMsgs.items.toReversed();
    expect(chrono).toHaveLength(2);
    expect(chrono[0]?.body).toContain(`#Q${quest.shortId}`);
    expect(chrono[0]?.references).toContain(`Q${quest.shortId}`);
    expect(chrono[1]?.agent).toBe("runner");
    expect(chrono[1]?.agentRun?.status).toBe("running");
    expect(chrono[1]?.agentRun?.jobId).toBe(jobId);

    // Stream Claude stream-json stdout and finalize via host:job:ended.
    const machine = await w.repos.machines.getById(w.machineId);
    await jobsService.pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(jobId);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: dispatched.commandId!,
      status: "running",
    });
    const streamLines = [
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Checking the quest details." },
            {
              type: "tool_use",
              id: "tu_1",
              name: "Read",
              input: { file_path: "src/index.ts" },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_1",
              content: "export const ok = true;",
            },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tu_2",
              name: "Bash",
              input: { command: "yarn typecheck" },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_2",
              is_error: true,
              content: "Exit code 2\nsrc/a.ts(1,1): error TS2304",
            },
          ],
        },
      }),
      JSON.stringify({
        type: "result",
        result: "Checked `#Q1` and `src/index.ts`: everything looks good.",
      }),
    ].join("\n");
    await jobsService.appendLog(machine, {
      type: "log",
      id: dispatched.commandId!,
      stream: "stdout",
      data: `${streamLines}\n`,
      offset: 0,
    });
    await jobSessions.settled();

    const midMsgs = await messages.listChatMessages.run(
      { params: { projectId: w.projectId, roomId }, query: {} },
      { user: w.owner },
    );
    const liveAnswer = midMsgs.items.find((m) => m.agent === "runner");
    expect(liveAnswer?.agentRun?.status).toBe("running");
    expect(liveAnswer?.agentRun?.tools?.[0]?.name).toBe("Read");
    expect(liveAnswer?.agentRun?.tools?.[0]?.state).toBe("done");
    // The step's typed card is stored and read back (#Q5774).
    expect(liveAnswer?.agentRun?.tools?.[1]?.card).toEqual({
      type: "shell",
      command: "yarn typecheck",
      exitCode: 2,
      outputTail: ["src/a.ts(1,1): error TS2304"],
      outputLines: 1,
    });

    await endTestJob(w.alepha, w.machineId, dispatched.commandId!, {
      status: "done",
      exitCode: 0,
      result: "Checked `#Q1` and `src/index.ts`: everything looks good.",
      totals: {
        turns: 2,
        inputTokens: 1500,
        outputTokens: 320,
        costUsd: 0.0145,
      },
    });
    await jobSessions.settled();

    const finalMsgs = await messages.listChatMessages.run(
      { params: { projectId: w.projectId, roomId }, query: {} },
      { user: w.owner },
    );
    const doneAnswer = finalMsgs.items.find((m) => m.agent === "runner");
    expect(doneAnswer?.agentRun?.status).toBe("done");
    expect(doneAnswer?.body).toContain("everything looks good");

    // `getAssistantSession` returns full `hostJob` metadata for `AssistantHarnessInspector`.
    const session = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId } },
      { user: w.owner },
    );
    expect(session.agent).toBe("runner");
    expect(session.jobId).toBe(jobId);
    expect(session.hostJob?.status).toBe("succeeded");
    expect(session.hostJob?.prompt).toBe("inspect-quest");
    expect(session.hostJob?.turns).toBe(2);
    expect(session.hostJob?.inputTokens).toBe(1500);
    expect(session.hostJob?.outputTokens).toBe(320);
    expect(session.hostJob?.costUsd).toBeCloseTo(0.0145);

    // `AgentRunService.run` also backs its run with a `Job` session.
    const freeRun = await agentRuns.runAgent.run(
      {
        params: { projectId: w.projectId },
        body: { text: "Check open issues quickly" },
      },
      { user: w.owner },
    );
    expect(freeRun.roomId).toBeDefined();
    const afterFree = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: "runner" } },
      { user: w.owner },
    );
    expect(afterFree.items.some((c) => c.id === freeRun.roomId)).toBe(true);
  });

  it("allows Job sessions when chat capability is OFF and prompts is ON, gated on machine:read", async ({
    expect,
  }) => {
    const prompts = w.alepha.inject(PromptController);
    const assistant = w.alepha.inject(ChatAssistantController);
    const messages = w.alepha.inject(ChatMessageController);
    const caps = w.alepha.inject(ProjectCapabilityController);

    // Disable `chat`, keep `prompts` enabled.
    await caps.setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: false },
      },
      { user: w.owner },
    );

    // Status with Chat off: Lore still answers (bots are not Chat's, #Q5697),
    // and `jobsEnabled`/`jobsAllowed` are true.
    const ownerStatus = await assistant.getAssistantStatus.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(ownerStatus).toEqual({
      enabled: true,
      allowed: true,
      jobsEnabled: true,
      jobsAllowed: true,
    });

    // Lore conversations are still listed when `chat` is off: bots are not
    // Chat's (#Q5697).
    await expect(
      assistant.listAssistantConversations.run(
        { params: { projectId: w.projectId }, query: {} },
        { user: w.owner },
      ),
    ).resolves.toBeDefined();

    // Run a custom prompt with chat off -> creates a Job session readable with machine:read.
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "check-health",
          title: "Check health",
          text: "Check project health.",
          source: "none",
        },
      },
      { user: w.owner },
    );
    const runOut = await prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "check-health" },
        body: {},
      },
      { user: w.owner },
    );
    const roomId = runOut.roomId!;
    expect(roomId).toBeDefined();

    // Another member holding `machine:read` (with NO `chat:read` and NO `ai:chat`) can view the Job session!
    const orgId = await w.alepha
      .inject(ProjectSecurityService)
      .organizationIdOf(w.projectId);
    const ranks = w.alepha.inject(RankService);
    await ranks.save(
      orgId,
      {
        key: "ops-reader",
        name: "Ops Reader",
        permissions: ["project:read", "machine:read"],
      },
      w.owner,
    );
    await ranks.save(
      orgId,
      {
        key: "plain-reader",
        name: "Plain Reader",
        permissions: ["project:read"],
      },
      w.owner,
    );

    const opsUser = await w.entities.users.create({
      roles: ["user"],
      email: "ops@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, opsUser.id, {
      rank: "ops-reader",
    });
    const opsToken: UserAccountToken = {
      id: opsUser.id,
      email: opsUser.email,
      name: opsUser.username,
      roles: ["user"],
    };

    const opsConvs = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: "runner" } },
      { user: opsToken },
    );
    expect(opsConvs.items.some((c) => c.id === roomId)).toBe(true);

    const opsSession = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId } },
      { user: opsToken },
    );
    expect(opsSession.agent).toBe("runner");

    // Job session rename requires `machine:update`: ops-reader is refused,
    // owner succeeds and both list and session endpoints return the custom title (#Q5664).
    await expect(
      assistant.renameAssistantConversation.run(
        {
          params: { projectId: w.projectId, roomId },
          body: { title: "Unauthorized rename" },
        },
        { user: opsToken },
      ),
    ).rejects.toThrow(/machine:update/i);

    const renamedJob = await assistant.renameAssistantConversation.run(
      {
        params: { projectId: w.projectId, roomId },
        body: { title: "Deploy hotfix job" },
      },
      { user: w.owner },
    );
    expect(renamedJob).toEqual({ id: roomId, title: "Deploy hotfix job" });

    const jobListRenamed = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: "runner" } },
      { user: opsToken },
    );
    expect(jobListRenamed.items.find((c) => c.id === roomId)?.title).toBe(
      "Deploy hotfix job",
    );
    const jobSessionRenamed = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId } },
      { user: opsToken },
    );
    expect(jobSessionRenamed.title).toBe("Deploy hotfix job");

    const opsMsgs = await messages.listChatMessages.run(
      { params: { projectId: w.projectId, roomId }, query: {} },
      { user: opsToken },
    );
    expect(opsMsgs.items.length).toBeGreaterThanOrEqual(2);

    // A member WITHOUT `machine:read` cannot list or view Job sessions.
    const viewerUser = await w.entities.users.create({
      roles: ["user"],
      email: "viewer-no-machine@example.app",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, viewerUser.id, {
      rank: "plain-reader",
    });
    const viewerToken: UserAccountToken = {
      id: viewerUser.id,
      email: viewerUser.email,
      name: viewerUser.username,
      roles: ["user"],
    };

    await expect(
      assistant.listAssistantConversations.run(
        { params: { projectId: w.projectId }, query: { agentId: "runner" } },
        { user: viewerToken },
      ),
    ).rejects.toThrow(/machine:read/i);

    await expect(
      messages.listChatMessages.run(
        { params: { projectId: w.projectId, roomId }, query: {} },
        { user: viewerToken },
      ),
    ).rejects.toThrow(/machine:read/i);

    // Turning BOTH chat and prompts off still answers getAssistantStatus
    // (bots are not Chat's, #Q5697), with no Job sessions.
    await caps.setCapability.run(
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
    expect(neither.jobsEnabled).toBeUndefined();
  });
});
