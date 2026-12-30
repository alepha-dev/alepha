import {
  BotController,
  ChatAssistantController,
  ChatHostSessions,
  ChatMessageController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobService,
  MachineCommandService,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import { RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { UserService } from "alepha/api/users";
import { ormRulesOptions } from "alepha/orm";
import { type UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

describe("assistant session metadata, overrides, and rich trace (#Q5417)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-assistant-session-0123456789",
    });
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "chat" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    await w.alepha.inject(ProjectController).updateProjectById.run(
      {
        params: { id: w.projectId },
        body: { repositoryUrl: "https://github.com/acme/app" },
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
          models: [
            { id: "claude-sonnet-5-5", label: "Sonnet" },
            { id: "claude-haiku-5-5", label: "Haiku" },
          ],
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

  it("streams and persists rich trace steps, session telemetry, commit/ref, and machine:read-gated jobId", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const messages = w.alepha.inject(ChatMessageController);
    const hostJobs = w.alepha.inject(HostJobService);
    const commands = w.alepha.inject(MachineCommandService);
    const hostSessions = w.alepha.inject(ChatHostSessions);

    // Before turn 1: getAssistantSession works without roomId.
    const preTurn = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(preTurn.agent).toBe("lore");
    expect(preTurn.runner).toBe("claude");
    expect(preTurn.accountName).toBe("Work Claude");
    expect(preTurn.defaultSource).toBe("read");
    expect(preTurn.source).toBe("read");
    expect(preTurn.warm).toBe(false);
    expect(preTurn.availableModels.map((m) => m.id)).toEqual([
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
    ]);

    // Send turn 1 with pre-turn-1 model & narrow source overrides.
    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: {
          body: "Check src/app.ts",
          modelOverride: "claude-haiku-5-5",
          sourceOverride: "none",
        },
      },
      { user: w.owner },
    );
    expect(sent.answer?.agentRun?.status).toBe("running");
    expect(sent.answer?.agentRun?.startedAt).toBeTruthy();

    const jobId = sent.answer!.agentRun!.jobId!;
    const job = await w.repos.jobs.getById(jobId);
    expect(job.input.model).toBe("claude-haiku-5-5");
    expect(job.input.source?.mode).toBe("none");

    // Conversation list reports running status while active.
    const convRunning = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(convRunning.items[0]).toMatchObject({
      id: sent.roomId,
      status: "running",
    });

    // Running ack with commit & ref persists on both host_jobs and chat_sessions.
    const sha = "a".repeat(40);
    await commands.ack(w.machineId, {
      type: "ack",
      id: job!.commandId!,
      status: "running",
      step: "running",
      commit: sha,
      ref: "main",
    });
    const updatedJob = await w.repos.jobs.getById(jobId);
    expect(updatedJob.commit).toBe(sha);

    // Stream Claude stdout lines with tool_use, tool_result, and result telemetry.
    const lines = [
      JSON.stringify({
        type: "system",
        subtype: "init",
        model: "claude-haiku-5-5",
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tu_read_1",
              name: "Read",
              input: { file_path: "src/app.ts", offset: 1, limit: 10 },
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
              tool_use_id: "tu_read_1",
              content: "export const app = true;\n",
            },
          ],
        },
      }),
      JSON.stringify({
        type: "result",
        result: "Checked src/app.ts.",
        usage: {
          input_tokens: 1000,
          cache_creation_input_tokens: 200,
          cache_read_input_tokens: 300,
          output_tokens: 50,
        },
        modelUsage: {
          "claude-haiku-5-5": { contextWindow: 200000 },
        },
      }),
    ];
    await hostJobs.appendLog(
      { id: w.machineId },
      {
        type: "log",
        id: job.commandId!,
        stream: "stdout",
        offset: 0,
        data: `${lines.join("\n")}\n`,
      },
    );
    await hostSessions.settled();

    // Hydrated message preserves step id, kind, target, preview, startedAt, finishedAt.
    const list = await messages.listChatMessages.run(
      {
        params: { projectId: w.projectId, roomId: sent.roomId },
        query: {},
      },
      { user: w.owner },
    );
    const answerMsg = list.items.find((m) => m.id === sent.answer!.id)!;
    expect(answerMsg.agentRun?.status).toBe("done");
    expect(answerMsg.agentRun?.startedAt).toBeTruthy();
    expect(answerMsg.agentRun?.finishedAt).toBeTruthy();
    expect(answerMsg.agentRun?.tools?.[0]).toMatchObject({
      id: "tu_read_1",
      name: "Read",
      kind: "read",
      target: "src/app.ts#L1-10",
      preview: "export const app = true;",
      state: "done",
    });

    // Session GET returns persisted telemetry, commit/ref, warm=true, and jobId (owner has machine:read).
    const afterTurn = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId: sent.roomId } },
      { user: w.owner },
    );
    expect(afterTurn).toMatchObject({
      runner: "claude",
      model: "claude-haiku-5-5",
      modelOverride: "claude-haiku-5-5",
      source: "none",
      defaultSource: "read",
      sourceOverride: "none",
      commit: sha,
      ref: "main",
      warm: true,
      contextTokens: 1500,
      contextWindow: 200000,
      turns: 1,
      jobId,
      activeStatus: "idle",
    });

    // Member with chat:read (and no active session yet) gets session without jobId,
    // and cannot read the owner's personal room session (404).
    const guestUser = await w.alepha
      .inject((await import("alepha/api/users")).UserService)
      .createUser({
        email: "member-session@example.com",
        username: "membersession",
        roles: ["user"],
      });
    await createTestMemberByProjectId(w.alepha, w.projectId, guestUser.id, {
      rank: "member",
    });
    const memberToken: UserAccountToken = {
      id: guestUser.id,
      email: guestUser.email,
      username: guestUser.username,
      roles: ["user"],
    };
    const memberSession = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: memberToken },
    );
    expect(memberSession.runner).toBe("claude");
    expect(memberSession.jobId).toBeUndefined();
    expect(memberSession.availableModels.length).toBeGreaterThan(0);

    // Another member cannot access owner's personal room session (404).
    await expect(
      assistant.getAssistantSession.run(
        { params: { projectId: w.projectId }, query: { roomId: sent.roomId } },
        { user: memberToken },
      ),
    ).rejects.toThrow();
  });

  it("enforces override validation, recycles warm job on PATCH and restart, and refuses while running", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const hostJobs = w.alepha.inject(HostJobService);
    const hostSessions = w.alepha.inject(ChatHostSessions);
    const sessionRepo = w.repos.chatSessions;

    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { body: "First turn" },
      },
      { user: w.owner },
    );
    const jobId = sent.answer!.agentRun!.jobId!;
    const job = await w.repos.jobs.getById(jobId);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job.commandId!,
      status: "running",
      step: "running",
    });

    // While running: PATCH overrides and restart are refused with 409.
    await expect(
      assistant.updateAssistantSession.run(
        {
          params: { projectId: w.projectId, roomId: sent.roomId },
          body: { modelOverride: "claude-haiku-5-5" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/running/);

    await expect(
      assistant.restartAssistantSession.run(
        { params: { projectId: w.projectId, roomId: sent.roomId } },
        { user: w.owner },
      ),
    ).rejects.toThrow(/running/);

    // Finish turn 1 so session is idle & warm.
    await hostJobs.appendLog(
      { id: w.machineId },
      {
        type: "log",
        id: job.commandId!,
        stream: "stdout",
        offset: 0,
        data: `${JSON.stringify({ type: "result", result: "Done." })}\n`,
      },
    );
    await hostSessions.settled();

    const beforeRow = await sessionRepo.findOne({
      where: { roomId: { eq: sent.roomId } },
    });
    const originalSessionId = beforeRow!.sessionId;

    // Widening sourceOverride to "read" is refused (400).
    await expect(
      assistant.updateAssistantSession.run(
        {
          params: { projectId: w.projectId, roomId: sent.roomId },
          body: { sourceOverride: "read" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/narrow/);

    // Invalid model is refused (400).
    await expect(
      assistant.updateAssistantSession.run(
        {
          params: { projectId: w.projectId, roomId: sent.roomId },
          body: { modelOverride: "not-a-claude-model" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/does not belong/);

    // Valid PATCH saves overrides and recycles the warm job while keeping sessionId.
    const patched = await assistant.updateAssistantSession.run(
      {
        params: { projectId: w.projectId, roomId: sent.roomId },
        body: { modelOverride: "claude-haiku-5-5", sourceOverride: "none" },
      },
      { user: w.owner },
    );
    expect(patched.modelOverride).toBe("claude-haiku-5-5");
    expect(patched.sourceOverride).toBe("none");
    expect(patched.source).toBe("none");
    expect(patched.warm).toBe(false);

    const afterRow = await sessionRepo.findOne({
      where: { roomId: { eq: sent.roomId } },
    });
    expect(afterRow?.sessionId).toBe(originalSessionId);
    expect(afterRow?.jobId).toBeUndefined();

    // Restart warm session on an already-idle session succeeds cleanly and preserves sessionId.
    const restarted = await assistant.restartAssistantSession.run(
      { params: { projectId: w.projectId, roomId: sent.roomId } },
      { user: w.owner },
    );
    expect(restarted).toEqual({ ok: true });
    const afterRestart = await sessionRepo.findOne({
      where: { roomId: { eq: sent.roomId } },
    });
    expect(afterRestart?.sessionId).toBe(originalSessionId);
  });

  it("reads legacy agentRun rows without new step fields cleanly", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const messages = w.alepha.inject(ChatMessageController);
    const msgRepo = w.repos.chatMessages;

    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { body: "Legacy check" },
      },
      { user: w.owner },
    );

    const legacy = await msgRepo.create({
      roomId: sent.roomId,
      agent: "lore",
      body: "Legacy answer",
      references: [],
      agentRun: {
        status: "done",
        mentionerId: w.owner.id,
        tools: [{ name: "quest_get", state: "done", summary: "#Q1" }],
      },
    });

    const listed = await messages.listChatMessages.run(
      {
        params: { projectId: w.projectId, roomId: sent.roomId },
        query: {},
      },
      { user: w.owner },
    );
    const found = listed.items.find((m) => m.id === legacy.id);
    expect(found?.agentRun?.tools?.[0]).toEqual({
      name: "quest_get",
      state: "done",
      summary: "#Q1",
    });
  });

  it("returns chat skills whose prompt description exceeds 255 characters (#Q5496)", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const longDescription =
      "Every week: read the memory folio, audit recent changes and the next rotating slice across the repository for real architectural, convention, duplication or reliability problems, file Todo quests (or a Ready epic when big), update the memory folio, and email the owner what is new.";
    expect(longDescription.length).toBeGreaterThan(255);

    await w.controller.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "weekly-quality-audit",
          title: "Weekly quality audit",
          description: longDescription,
          text: "Audit the next slice.",
        },
      },
      { user: w.owner },
    );

    const session = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    const skill = session.skills.find((s) => s.name === "weekly-quality-audit");
    expect(skill?.description).toBe(longDescription);
  });

  it("pins and unpins personal conversations, enforces ownership, and pages older history with before (#Q5590)", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const first = await assistant.sendAssistantMessage.run(
      { params: { projectId: w.projectId }, body: { body: "First session" } },
      { user: w.owner },
    );
    const second = await assistant.sendAssistantMessage.run(
      { params: { projectId: w.projectId }, body: { body: "Second session" } },
      { user: w.owner },
    );

    // Backdate `first` so we can prove pin/unpin never touches `updated_at`.
    const oldUpdatedAt = "2025-01-01T00:00:00.000Z";
    const roomsRepo = w.alepha.inject(
      (await import("@lore/chat/api")).ChatPersonalRoomService,
    );
    const roomsDb = (roomsRepo as any).rooms;
    // Both are born pinned (#Q6595): start from two unpinned sessions.
    await roomsDb.updateById(
      first.roomId,
      { updatedAt: oldUpdatedAt, pinnedAt: null },
      { touch: false },
    );
    await roomsDb.updateById(
      second.roomId,
      { pinnedAt: null },
      { touch: false },
    );

    // Pin the first session.
    const pinned = await assistant.setAssistantConversationPinned.run(
      {
        params: { projectId: w.projectId, roomId: first.roomId },
        body: { pinned: true },
      },
      { user: w.owner },
    );
    expect(pinned.pinned).toBe(true);
    expect(pinned.pinnedAt).toBeTruthy();
    expect((await roomsDb.findById(first.roomId))?.updatedAt).toBe(
      oldUpdatedAt,
    );

    // Another project member gets 404 trying to pin someone else's personal session.
    const otherUser = await w.alepha
      .inject((await import("alepha/api/users")).UserService)
      .createUser({
        email: "pin-other@example.com",
        username: "pinother",
        roles: ["user"],
      });
    await createTestMemberByProjectId(w.alepha, w.projectId, otherUser.id, {
      rank: "member",
    });
    const otherToken: UserAccountToken = {
      id: otherUser.id,
      email: otherUser.email,
      username: otherUser.username,
      roles: ["user"],
    };
    await expect(
      assistant.setAssistantConversationPinned.run(
        {
          params: { projectId: w.projectId, roomId: first.roomId },
          body: { pinned: false },
        },
        { user: otherToken },
      ),
    ).rejects.toThrow();

    // List returns pinned first with pinned=true, then unpinned.
    const listed = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(listed.items[0]?.id).toBe(first.roomId);
    expect(listed.items[0]?.pinned).toBe(true);
    expect(listed.items[1]?.id).toBe(second.roomId);
    expect(listed.items[1]?.pinned).toBe(false);

    // Paging with `before` returns only older unpinned conversations.
    const older = await assistant.listAssistantConversations.run(
      {
        params: { projectId: w.projectId },
        query: { before: "2020-01-01T00:00:00.000Z" },
      },
      { user: w.owner },
    );
    expect(older.items).toEqual([]);
    expect(older.hasMore).toBe(false);

    // Unpin clears pinnedAt.
    const unpinned = await assistant.setAssistantConversationPinned.run(
      {
        params: { projectId: w.projectId, roomId: first.roomId },
        body: { pinned: false },
      },
      { user: w.owner },
    );
    expect(unpinned.pinned).toBe(false);
    expect(unpinned.pinnedAt).toBeUndefined();
    expect((await roomsDb.findById(first.roomId))?.updatedAt).toBe(
      oldUpdatedAt,
    );
  });

  it("renames a personal session, prefers custom title in list/session, refuses other members, and falls back when cleared (#Q5664)", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const created = await assistant.sendAssistantMessage.run(
      { params: { projectId: w.projectId }, body: { body: "Initial prompt" } },
      { user: w.owner },
    );

    const oldUpdatedAt = "2025-01-01T00:00:00.000Z";
    const roomsRepo = w.alepha.inject(
      (await import("@lore/chat/api")).ChatPersonalRoomService,
    );
    const roomsDb = (roomsRepo as any).rooms;
    await roomsDb.updateById(
      created.roomId,
      { updatedAt: oldUpdatedAt },
      { touch: false },
    );

    // Owner renames the session; updatedAt stays untouched.
    const renamed = await assistant.renameAssistantConversation.run(
      {
        params: { projectId: w.projectId, roomId: created.roomId },
        body: { title: "  Custom session title  " },
      },
      { user: w.owner },
    );
    expect(renamed).toEqual({
      id: created.roomId,
      title: "Custom session title",
    });
    expect((await roomsDb.findById(created.roomId))?.updatedAt).toBe(
      oldUpdatedAt,
    );

    // Both listAssistantConversations and getAssistantSession return the custom title.
    const listed = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(listed.items[0]?.title).toBe("Custom session title");
    const session = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId: created.roomId } },
      { user: w.owner },
    );
    expect(session.title).toBe("Custom session title");

    // Another project member gets 404 trying to rename someone else's personal session.
    const otherUser = await w.alepha.inject(UserService).createUser({
      email: "rename-other@example.com",
      username: "renameother",
      roles: ["user"],
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, otherUser.id, {
      rank: "member",
    });
    const otherToken: UserAccountToken = {
      id: otherUser.id,
      email: otherUser.email,
      username: otherUser.username,
      roles: ["user"],
    };
    await expect(
      assistant.renameAssistantConversation.run(
        {
          params: { projectId: w.projectId, roomId: created.roomId },
          body: { title: "Hijacked" },
        },
        { user: otherToken },
      ),
    ).rejects.toThrow("Room not found");

    // Clearing the title restores the auto-derived first-line title.
    const cleared = await assistant.renameAssistantConversation.run(
      {
        params: { projectId: w.projectId, roomId: created.roomId },
        body: { title: "   " },
      },
      { user: w.owner },
    );
    expect(cleared).toEqual({ id: created.roomId });
    const listedAfterClear = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: {} },
      { user: w.owner },
    );
    expect(listedAfterClear.items[0]?.title).toBe("Initial prompt");
    const sessionAfterClear = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId: created.roomId } },
      { user: w.owner },
    );
    expect(sessionAfterClear.title).toBeUndefined();
  });

  it("keeps first-turn POST assistant/send with a custom bot well under the 60-query ceiling (#Q5607)", async ({
    expect,
  }) => {
    const assistant = w.alepha.inject(ChatAssistantController);
    const agentController = w.alepha.inject(BotController);
    const runtimeRules = w.alepha.inject(RuntimeRulesProvider);
    const violations = w.alepha.inject(RuntimeViolationRecorder);

    // Enable Remember and Prompts (the full preamble path: memory + skills +
    // capabilities + ranks) and add extra members with distinct ranks so an
    // unoptimized ChatAudience.of(room) scan would multiply rank lookups.
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "remember" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "prompts" },
        body: { enabled: true },
      },
      { user: w.owner },
    );
    const users = w.alepha.inject(UserService);
    const memberA = await users.createUser({
      email: "member-a@example.com",
      username: "membera",
      roles: ["user"],
    });
    const memberB = await users.createUser({
      email: "member-b@example.com",
      username: "memberb",
      roles: ["user"],
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, memberA.id, {
      rank: "member",
    });
    await createTestMemberByProjectId(w.alepha, w.projectId, memberB.id, {
      rank: "viewer",
    });

    const bot = await agentController.createBot.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "Concierge",
          prePrompt: "Triage incoming requests concisely.",
        },
      },
      { user: w.owner },
    );

    // Lower db.too-many-queries from 60 to 50 (down from 86 before #Q5607) and
    // disable coldStart to prove headroom on the worst-case first-turn path
    // (new room + custom bot + remember + prompts + multiple member ranks).
    runtimeRules.options.coldStart = false;
    w.alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.too-many-queries": { ...current["db.too-many-queries"], limit: 50 },
    }));
    violations.clear();

    const sent = await runtimeRules.runUnit(
      {
        kind: "request",
        route: "POST /api/projects/:projectId/chat/assistant/send",
      },
      () =>
        assistant.sendAssistantMessage.run(
          {
            params: { projectId: w.projectId },
            body: {
              agentId: bot.id,
              body: "Summarize the open quests.",
            },
          },
          { user: w.owner },
        ),
    );

    expect(sent.message.body).toBe("Summarize the open quests.");
    expect(sent.answer?.agent).toBe("concierge");
    expect(sent.answer?.agentName).toBe("Concierge");
    expect(sent.answer?.agentRun?.status).toBe("running");
    expect(sent.answer?.agentRun?.jobId).toBeTruthy();
    violations.expectNone();
  });
});
