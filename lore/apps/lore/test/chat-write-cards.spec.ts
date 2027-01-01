import {
  BotController,
  BotRunner,
  ChatHostSessions,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  AgentJobs,
  HostJobService,
  JobKeyService,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { QuestController } from "@lore/plan/api";
import { PromptController } from "@lore/prompts/api";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, type ExpectStatic, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Confirmation cards held server-side by Lore's MCP for chat job keys
 * (#E202, #Q4896): non-error short-circuit, `chat_pending_calls`, atomic
 * one-shot grants keyed on `(sessionId, userId, tool, argumentsHash)`,
 * approval across `--resume`, altered arguments re-held, non-mentioner
 * refused, direct `assistant` audit. Only a delete asks (#Q5093): a chat
 * agent's prompt runs, workflows, deploys and landings run at once, and
 * non-chat job keys are unaffected.
 */
describe("chat write confirmation cards on MCP (#Q4896)", () => {
  let w: AutomationWorld;
  let generalRoomId: string;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-write-cards-0123456789",
    });
    for (const key of ["chat", "plan", "prompts"] as const) {
      await w.alepha.inject(ProjectCapabilityController).setCapability.run(
        {
          params: { projectId: w.projectId, key },
          body: { enabled: true },
        },
        { user: w.owner },
      );
    }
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
        name: "claude-main",
        agent: "claude",
        kind: "subscription",
        secret: "sk-ant-oat01-chat-write-cards-token-0123456789",
      },
      w.owner,
    );
    const rooms = await w.alepha
      .inject(ChatRoomController)
      .listChatRooms.fetch(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      );
    generalRoomId = rooms.data.items.find((it) => it.name === "general")!.id;
  });

  afterEach(async () => {
    await w.stop();
  });

  const startLiveChatJob = async (prompt: string, user = w.owner) => {
    await w.alepha.inject(ChatMessageController).sendChatMessage.run(
      {
        params: { projectId: w.projectId, roomId: generalRoomId },
        body: { body: prompt },
      },
      { user },
    );
    await w.alepha.inject(BotRunner).settled();
    const [session] = await w.repos.chatSessions.findMany({
      where: { projectId: { eq: w.projectId }, userId: { eq: user.id } },
    });
    const jobs = w.alepha.inject(HostJobService);
    await jobs.pump(w.hostId);
    const job = await w.repos.jobs.getById(session!.jobId!);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job.commandId!,
      status: "running",
    });
    const token = await w.keyOf(job.id);
    return { session: session!, job, token };
  };

  const emitClaudeTurnEnd = async (jobId: string, text: string, offset = 0) => {
    const machine = await w.repos.machines.getById(w.machineId);
    const job = await w.repos.jobs.getById(jobId);
    const line = `${JSON.stringify({ type: "result", subtype: "success", result: text })}\n`;
    await w.alepha.inject(HostJobService).appendLog(machine, {
      type: "log",
      id: job.commandId!,
      stream: "stdout",
      data: line,
      offset,
    });
    await w.alepha.inject(BotRunner).settled();
    return offset + Buffer.byteLength(line, "utf8");
  };

  const createQuest = async (title: string) =>
    w.alepha.inject(QuestController).createQuest.run(
      {
        body: {
          projectId: w.projectId,
          title,
          description: "details",
          area: "general",
          priority: "medium",
        },
      },
      { user: w.owner },
    );

  it("holds a destructive write with non-error MCP result, refuses non-mentioner, re-holds altered args, audits directly, and runs once on approval", async ({
    expect,
  }) => {
    const q1 = await createQuest("Delete me");
    const q2 = await createQuest("Keep me");
    const { session, job, token } = await startLiveChatJob(
      `@lore delete #Q${q1.shortId}`,
    );

    // 1. Agent calls quest_delete -> held without executing, non-error MCP result.
    const held = await w.mcp(token, "quest_delete", {
      project: w.projectId,
      shortId: q1.shortId,
    });
    expect(held.result?.isError).not.toBe(true);
    expect(held.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );
    expect(held.result?.content?.[0]?.text).toContain("Do not retry this call");

    // Quest is still alive in the database.
    expect(
      await w.repos.quests.findOne({ where: { id: { eq: q1.id } } }),
    ).toBeDefined();

    // Pending call row stored and answer message paused.
    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { sessionId: { eq: session.sessionId } },
    });
    expect(pending?.status).toBe("pending");
    expect(pending?.tool).toBe("quest_delete");

    // Even after the agent finishes its turn explaining the card, the answer stays paused!
    await emitClaudeTurnEnd(job.id, "Waiting for your confirmation.");
    const pausedAnswer = await w.repos.chatMessages.getById(pending!.messageId);
    expect(pausedAnswer.agentRun?.status).toBe("paused");
    expect(pausedAnswer.agentRun?.callId).toBe(pending!.id);
    expect(pausedAnswer.agentRun?.tool).toBe("quest_delete");
    expect(pausedAnswer.body).toBe("Waiting for your confirmation.");

    // 2. Non-mentioner cannot decide.
    const otherUser = await w.entities.users.create({ roles: ["user"] });
    const other: UserAccountToken = { id: otherUser.id, roles: ["user"] };
    await createTestMemberByProjectId(w.alepha, w.projectId, other.id, {
      rank: "admin",
    });
    await expect(
      w.alepha.inject(ChatMessageController).decideBotCall.run(
        {
          params: {
            projectId: w.projectId,
            roomId: generalRoomId,
            messageId: pausedAnswer.id,
          },
          body: { decision: "approve" },
        },
        { user: other },
      ),
    ).rejects.toThrow("Only the member who asked the agent");

    // 3. Mentioner approves -> audited directly under type `assistant`, sent to live job.
    await w.alepha.inject(ChatMessageController).decideBotCall.run(
      {
        params: {
          projectId: w.projectId,
          roomId: generalRoomId,
          messageId: pausedAnswer.id,
        },
        body: { decision: "approve" },
      },
      { user: w.owner },
    );

    const updatedPending = await w.repos.chatPendingCalls.getById(pending!.id);
    expect(updatedPending.status).toBe("approved");
    expect(updatedPending.decidedAt).toBeDefined();

    const audits = await w.repos.audits.findMany({
      where: { type: { eq: "assistant" }, action: { eq: "approve" } },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.resourceId).toBe("quest_delete");
    expect(audits[0]?.userId).toBe(w.owner.id);

    const updatedSession = await w.repos.chatSessions.getById(session.id);
    expect(updatedSession.pendingMessage).toContain("Approved by");
    expect(updatedSession.pendingMessage).toContain("quest_delete");

    // 4. Altered arguments (different shortId) do NOT match grant and are re-held!
    const altered = await w.mcp(token, "quest_delete", {
      project: w.projectId,
      shortId: q2.shortId,
    });
    expect(altered.result?.isError).not.toBe(true);
    expect(altered.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );
    expect(
      await w.repos.quests.findOne({ where: { id: { eq: q2.id } } }),
    ).toBeDefined();

    // 5. Exact approved arguments (even in different key order) execute once and consume grant!
    const executed = await w.mcp(token, "quest_delete", {
      shortId: q1.shortId,
      project: w.projectId,
    });
    expect(executed.result?.isError).not.toBe(true);
    expect(
      await w.repos.quests.findOne({ where: { id: { eq: q1.id } } }),
    ).toBeUndefined();
    expect((await w.repos.chatPendingCalls.getById(pending!.id)).status).toBe(
      "consumed",
    );

    // 6. Calling again after consumption is held again (one-shot!).
    const secondCall = await w.mcp(token, "quest_delete", {
      project: w.projectId,
      shortId: q1.shortId,
    });
    expect(secondCall.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );
  });

  it("refuses the approval of a member who may no longer write, in a session that writes (#Q6477)", async ({
    expect,
  }) => {
    const target = await createQuest("Delete me");
    const created = await w.entities.users.create({
      roles: ["user"],
      email: "writer@example.app",
    });
    const user = {
      id: created.id,
      email: created.email,
      roles: ["user"],
    } as UserAccountToken;
    const { organizationId } = await createTestMemberByProjectId(
      w.alepha,
      w.projectId,
      created.id,
      { rank: "admin" },
    );
    const { session, job, token } = await startLiveChatJob(
      `@lore delete #Q${target.shortId}`,
      user,
    );
    await w.repos.chatSessions.updateById(session.id, {
      sourceOverride: "write",
    });
    await w.mcp(token, "quest_delete", {
      project: w.projectId,
      shortId: target.shortId,
    });
    await emitClaudeTurnEnd(job.id, "Waiting for your confirmation.");
    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { sessionId: { eq: session.sessionId } },
    });

    await w.alepha.inject(RankService).save(
      organizationId,
      {
        key: "no-machines",
        name: "No machines",
        permissions: ["project:read", "ai:chat", "chat:write", "quest:update"],
      },
      w.owner,
    );
    await createTestMemberByProjectId(w.alepha, w.projectId, created.id, {
      rank: "no-machines",
    });
    // The chat's own endpoint, which does not go through the panel's service.
    await expect(
      w.alepha.inject(ChatMessageController).decideBotCall.run(
        {
          params: {
            projectId: w.projectId,
            roomId: generalRoomId,
            messageId: pending!.messageId,
          },
          body: { decision: "approve" },
        },
        { user },
      ),
    ).rejects.toThrow(
      "A read-write session requires the machine:read permission",
    );
    expect((await w.repos.chatPendingCalls.getById(pending!.id)).status).toBe(
      "pending",
    );
  });

  it("answers an unconfirmed artifact_delete at once, holds a confirmed one on the card, then lets the bot past the job key's refusal once approved (#Q6452)", async ({
    expect,
  }) => {
    const { session, job, token } = await startLiveChatJob(
      "@lore delete web 1.2.3",
    );
    const preview = { project: w.projectId, app: "web", tag: "1.2.3" };
    const args = { ...preview, confirm: true };

    // Unconfirmed, it deletes nothing: it answers at once, with no card.
    const shown = await w.mcp(token, "artifact_delete", preview);
    expect(shown.result?.content?.[0]?.text).toContain(
      'No artifact tagged "1.2.3"',
    );
    expect(await w.repos.chatPendingCalls.findMany({})).toHaveLength(0);

    const held = await w.mcp(token, "artifact_delete", args);
    expect(held.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );
    await emitClaudeTurnEnd(job.id, "Waiting for your confirmation.");
    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { sessionId: { eq: session.sessionId } },
    });
    await w.alepha.inject(ChatMessageController).decideBotCall.run(
      {
        params: {
          projectId: w.projectId,
          roomId: generalRoomId,
          messageId: pending!.messageId,
        },
        body: { decision: "approve" },
      },
      { user: w.owner },
    );

    // Past the job key's gate, to the registry: nothing is stored here.
    const ran = await w.mcp(token, "artifact_delete", args);
    expect(ran.result?.content?.[0]?.text).toContain(
      'No artifact tagged "1.2.3"',
    );
  });

  it("matches an approved grant across a job --resume after the live job ended, and denies cleanly without creating a grant", async ({
    expect,
  }) => {
    const q1 = await createQuest("Resume delete target");
    const q2 = await createQuest("Deny target");
    const {
      session,
      job: job1,
      token: token1,
    } = await startLiveChatJob(`@lore delete #Q${q1.shortId}`);

    // Hold call during job1, finish turn 1, then simulate Bay 3-min idle close (`done`).
    await w.mcp(token1, "quest_delete", {
      project: w.projectId,
      shortId: q1.shortId,
    });
    await emitClaudeTurnEnd(job1.id, "Please approve deleting this quest.");
    await w.finish(job1.id, "done");
    await w.alepha.inject(BotRunner).settled();

    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { sessionId: { eq: session.sessionId } },
    });
    // Answer stays paused (NOT failed!) after clean idle job exit.
    const paused = await w.repos.chatMessages.getById(pending!.messageId);
    expect(paused.agentRun?.status).toBe("paused");

    // Member approves after job1 has ended -> launches a new --resume job (job2).
    await w.alepha.inject(ChatMessageController).decideBotCall.run(
      {
        params: {
          projectId: w.projectId,
          roomId: generalRoomId,
          messageId: paused.id,
        },
        body: { decision: "approve" },
      },
      { user: w.owner },
    );
    await w.alepha.inject(BotRunner).settled();

    const resumedSession = await w.repos.chatSessions.getById(session.id);
    expect(resumedSession.jobId).toBeTruthy();
    expect(resumedSession.jobId).not.toBe(job1.id);
    const job2 = await w.repos.jobs.getById(resumedSession.jobId!);
    expect(job2.input.session).toEqual({ id: session.sessionId, resume: true });
    expect(job2.input.prompt).toContain("Approved by");

    // Mint key for job2 and call quest_delete -> matches grant on (sessionId, userId, tool, argumentsHash)!
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const job2Dispatched = await w.repos.jobs.getById(job2.id);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job2Dispatched.commandId!,
      status: "running",
    });
    const token2 = await w.keyOf(job2.id);

    const ran = await w.mcp(token2, "quest_delete", {
      project: w.projectId,
      shortId: q1.shortId,
    });
    expect(ran.result?.isError).not.toBe(true);
    expect(
      await w.repos.quests.findOne({ where: { id: { eq: q1.id } } }),
    ).toBeUndefined();

    // Now test Deny on q2 inside job2.
    await w.mcp(token2, "quest_delete", {
      project: w.projectId,
      shortId: q2.shortId,
    });
    const allPending = await w.repos.chatPendingCalls.findMany({
      where: {
        sessionId: { eq: session.sessionId },
        status: { eq: "pending" },
      },
    });
    expect(allPending).toHaveLength(1);
    const denyPending = allPending[0]!;

    await w.alepha.inject(ChatMessageController).decideBotCall.run(
      {
        params: {
          projectId: w.projectId,
          roomId: generalRoomId,
          messageId: denyPending.messageId,
        },
        body: { decision: "deny" },
      },
      { user: w.owner },
    );

    expect(
      (await w.repos.chatPendingCalls.getById(denyPending.id)).status,
    ).toBe("denied");
    const denyAudits = await w.repos.audits.findMany({
      where: { type: { eq: "assistant" }, action: { eq: "deny" } },
    });
    expect(denyAudits).toHaveLength(1);
    expect(
      (await w.repos.chatSessions.getById(session.id)).pendingMessage,
    ).toContain("Denied by");

    // Re-calling quest_delete after deny does NOT execute (no grant was created).
    const afterDeny = await w.mcp(token2, "quest_delete", {
      project: w.projectId,
      shortId: q2.shortId,
    });
    expect(afterDeny.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );
    expect(
      await w.repos.quests.findOne({ where: { id: { eq: q2.id } } }),
    ).toBeDefined();
  });

  /**
   * The bot's settings change while its card waits (#Q6800): the grant and the
   * conversation are both the session's, so the decision runs where the
   * session is, and the next message moves it.
   */
  describe("a card answered after the bot's machine or agent changed (#Q6800)", () => {
    const tool = (name: string) => ({
      name,
      kind: "agent" as const,
      found: true,
      version: "2",
      messages: true,
    });

    /**
     * A second machine, which alone has Copilot.
     */
    const second = () =>
      createTestMachine(w.alepha, {
        slug: "agent-2",
        projectId: w.projectId,
        createdBy: w.owner.id,
        runners: {
          lanes: { write: 1, read: 1, chat: 4 },
          tools: [tool("claude"), tool("copilot")],
        },
      });

    const updateBot = (
      botId: string,
      body: { host?: string; agentAccount?: string; tools?: string[] },
    ) =>
      w.alepha
        .inject(BotController)
        .updateBot.run(
          { params: { projectId: w.projectId, botId }, body },
          { user: w.owner },
        );

    /**
     * A bot on `agent-1` whose turn waits on a card.
     */
    const waitingCard = async (handle = "keeper") => {
      const bot = await w.alepha.inject(BotController).createBot.run(
        {
          params: { projectId: w.projectId },
          body: {
            name: "Keeper",
            host: "agent-1",
            agentAccount: "claude-main",
          },
        },
        { user: w.owner },
      );
      const quest = await createQuest("Delete me");
      const live = await startLiveChatJob(
        `@${handle} delete #Q${quest.shortId}`,
      );
      const args = { project: w.projectId, shortId: quest.shortId };
      await w.mcp(live.token, "quest_delete", args);
      await emitClaudeTurnEnd(live.job.id, "Please approve.");
      const [pending] = await w.repos.chatPendingCalls.findMany({
        where: { sessionId: { eq: live.session.sessionId } },
      });
      return { ...live, bot, quest, args, pending: pending! };
    };

    const approve = async (messageId: string) => {
      await w.alepha.inject(ChatMessageController).decideBotCall.run(
        {
          params: { projectId: w.projectId, roomId: generalRoomId, messageId },
          body: { decision: "approve" },
        },
        { user: w.owner },
      );
      await w.alepha.inject(ChatHostSessions).settled();
    };

    /**
     * The decision reached the session's own conversation on `agent-1`, and
     * the approved call runs there.
     */
    const expectDecidedOnItsMachine = async (
      expect: ExpectStatic,
      card: Awaited<ReturnType<typeof waitingCard>>,
    ) => {
      const session = await w.repos.chatSessions.getById(card.session.id);
      expect(session).toMatchObject({
        sessionId: card.session.sessionId,
        hostId: w.machineId,
        agentCli: "claude",
      });
      const job = await w.repos.jobs.getById(session.jobId!);
      expect(job.id).not.toBe(card.job.id);
      expect(job.machineId).toBe(session.hostId);
      expect(job.input).toMatchObject({
        agent: "claude",
        agentAccount: { name: "claude-main" },
        session: { id: card.session.sessionId, resume: true },
      });
      expect(job.input.prompt).toContain("Approved by");
      await w.alepha.inject(HostJobService).pump(w.hostId);
      await ackMachineCommand(w.alepha, w.machineId, {
        id: (await w.repos.jobs.getById(job.id)).commandId!,
        status: "running",
      });
      await w.mcp(await w.keyOf(job.id), "quest_delete", card.args);
      expect(
        await w.repos.quests.findOne({ where: { id: { eq: card.quest.id } } }),
      ).toBeUndefined();
      return job;
    };

    it("resumes on the session's machine, then the next message moves it", async ({
      expect,
    }) => {
      const other = await second();
      const card = await waitingCard();
      await w.finish(card.job.id, "done");
      await w.alepha.inject(ChatHostSessions).settled();
      await updateBot(card.bot.id, { host: "agent-2" });

      await approve(card.pending.messageId);
      const job = await expectDecidedOnItsMachine(expect, card);

      await emitClaudeTurnEnd(job.id, "Deleted.");
      await w.alepha.inject(ChatMessageController).sendChatMessage.run(
        {
          params: { projectId: w.projectId, roomId: generalRoomId },
          body: { body: "@keeper and now?" },
        },
        { user: w.owner },
      );
      await w.alepha.inject(BotRunner).settled();
      const moved = await w.repos.chatSessions.getById(card.session.id);
      expect(moved.hostId).toBe(other.id);
      expect(moved.sessionId).not.toBe(card.session.sessionId);
      expect((await w.repos.jobs.getById(moved.jobId!)).machineId).toBe(
        other.id,
      );
    });

    it("resumes with the agent the session belongs to when the bot got another one", async ({
      expect,
    }) => {
      await second();
      await w.alepha.inject(AgentAccountService).create(
        w.projectId,
        {
          name: "copilot-main",
          kind: "github_token",
          secret: "secret-token-value-1234",
        },
        w.owner,
      );
      const card = await waitingCard();
      await w.finish(card.job.id, "done");
      await w.alepha.inject(ChatHostSessions).settled();
      await updateBot(card.bot.id, {
        host: "agent-2",
        agentAccount: "copilot-main",
      });

      await approve(card.pending.messageId);
      await expectDecidedOnItsMachine(expect, card);
    });

    it("keeps @lore's tools when its own machine changed", async ({
      expect,
    }) => {
      await second();
      const card = await waitingCard("lore");
      await w.finish(card.job.id, "done");
      await w.alepha.inject(ChatHostSessions).settled();
      await updateBot("lore", { host: "agent-2", tools: ["quest_delete"] });

      await approve(card.pending.messageId);
      const job = await expectDecidedOnItsMachine(expect, card);
      expect(job.input.key?.allowedTools).toEqual(["quest_delete"]);
    });

    it("resumes there too when the live job ends before it reads the decision", async ({
      expect,
    }) => {
      await second();
      const card = await waitingCard();
      await updateBot(card.bot.id, { host: "agent-2" });

      // Sent to the job still running, which ends without reading it.
      await approve(card.pending.messageId);
      expect((await w.repos.chatSessions.getById(card.session.id)).jobId).toBe(
        card.job.id,
      );
      await w.finish(card.job.id, "done");
      await w.alepha.inject(ChatHostSessions).settled();
      await expectDecidedOnItsMachine(expect, card);
    });

    it.for([
      ["is offline", "offline"],
      ["is gone", "send your request again"],
      ["was picked and is gone", "start a new session on another machine"],
      ["is the bot's and is gone", "configured Agent host is no longer"],
    ])(
      "says why, and starts no job elsewhere, when the session's machine %s",
      async ([state, reason], { expect }) => {
        const other = await second();
        const card = await waitingCard();
        await w.finish(card.job.id, "done");
        await w.alepha.inject(ChatHostSessions).settled();
        if (state !== "is the bot's and is gone") {
          await updateBot(card.bot.id, { host: "agent-2" });
        }
        if (state === "was picked and is gone") {
          await w.repos.chatSessions.updateById(card.session.id, {
            hostOverride: w.machineId,
          });
        }
        if (state !== "is offline") {
          await w.repos.machines.deleteById(w.machineId);
        } else {
          await w.repos.machines.updateById(w.machineId, {
            offlineSince: w.alepha.inject(DateTimeProvider).nowISOString(),
          });
        }

        await approve(card.pending.messageId);
        const answer = await w.repos.chatMessages.getById(
          card.pending.messageId,
        );
        expect(answer.agentRun?.status).toBe("failed");
        expect(answer.body).toContain(reason);
        const session = await w.repos.chatSessions.getById(card.session.id);
        expect(session.hostId).toBe(w.machineId);
        expect(session.activeAnswerId ?? undefined).toBeUndefined();
        expect(
          await w.repos.jobs.findMany({
            where: { machineId: { eq: other.id } },
          }),
        ).toEqual([]);
      },
    );
  });

  it("keeps an approval another replica stored while this one finds the card expired (#Q6424)", async ({
    expect,
  }) => {
    const quest = await createQuest("Expiry target");
    const { session, job, token } = await startLiveChatJob(
      `@lore delete #Q${quest.shortId}`,
    );
    await w.mcp(token, "quest_delete", {
      project: w.projectId,
      shortId: quest.shortId,
    });
    await emitClaudeTurnEnd(job.id, "Please approve deleting this quest.");
    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { sessionId: { eq: session.sessionId } },
    });
    await w.repos.chatPendingCalls.updateById(pending!.id, {
      expiresAt: "2020-01-01T00:00:00.000Z",
    });

    let played = false;
    w.alepha.events.on("repository:update:before", async ({ tableName }) => {
      if (played || tableName !== "chat_pending_calls") return;
      played = true;
      await w.repos.chatPendingCalls.updateById(pending!.id, {
        status: "approved",
      });
    });
    await expect(
      w.alepha.inject(ChatMessageController).decideBotCall.run(
        {
          params: {
            projectId: w.projectId,
            roomId: generalRoomId,
            messageId: pending!.messageId,
          },
          body: { decision: "deny" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow("already decided");

    expect(played).toBe(true);
    expect((await w.repos.chatPendingCalls.getById(pending!.id)).status).toBe(
      "approved",
    );
    const answer = await w.repos.chatMessages.getById(pending!.messageId);
    expect(answer.agentRun?.status).toBe("paused");
  });

  it("runs a bot's prompt_run, prompt_create, workflow call, deploy and feedback elsewhere at once, with no card, while a job that is not a chat stays refused (#Q5093)", async ({
    expect,
  }) => {
    await w.alepha.inject(PromptController).createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "check-status",
          title: "Check status",
          text: "Summarize project status.",
          source: "none",
        },
      },
      { user: w.owner },
    );

    // A job that is not a chat: deletes run unheld, starts are refused.
    const nonChatJob = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Non-chat job",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "test-1",
    });
    const nonChatToken = await w.keyOf(nonChatJob.id);

    const qNonChat = await createQuest("Non-chat delete");
    const nonChatDelete = await w.mcp(nonChatToken, "quest_delete", {
      project: w.projectId,
      shortId: qNonChat.shortId,
    });
    expect(nonChatDelete.result?.isError).not.toBe(true);
    expect(
      await w.repos.quests.findOne({ where: { id: { eq: qNonChat.id } } }),
    ).toBeUndefined();

    const nonChatPromptRun = await w.mcp(nonChatToken, "prompt_run", {
      project: w.projectId,
      name: "check-status",
    });
    expect(nonChatPromptRun.result?.isError).toBe(true);
    expect(nonChatPromptRun.result?.content?.[0]?.text).toContain(
      "a job never starts a job",
    );
    const nonChatWorkflow = await w.mcp(nonChatToken, "workflow_cancel", {
      project: w.projectId,
      run_id: 42,
    });
    expect(nonChatWorkflow.result?.isError).toBe(true);
    expect(nonChatWorkflow.result?.content?.[0]?.text).toContain(
      "cannot start, re-run or cancel a workflow",
    );

    // A bot: every call below runs at once.
    const { session, token: chatToken } = await startLiveChatJob(
      "@lore run check-status",
    );
    const run = await w.mcp(chatToken, "prompt_run", {
      project: w.projectId,
      name: "check-status",
    });
    expect(run.result?.isError).not.toBe(true);
    const parsed = JSON.parse(run.result?.content?.[0]?.text ?? "{}") as {
      jobId?: string;
    };
    expect(parsed.jobId).toBeTruthy();
    const startedPromptJob = await w.repos.jobs.getById(parsed.jobId!);
    expect(startedPromptJob.prompt).toBe("check-status");
    expect(startedPromptJob.startedBy).toBe(w.owner.id);

    const created = await w.mcp(chatToken, "prompt_create", {
      project: w.projectId,
      name: "saved-from-chat",
      text: "Do the thing.",
      source: "none",
    });
    expect(created.result?.isError).not.toBe(true);

    // Past the job key's gate, to the GitHub connection check.
    const workflow = await w.mcp(chatToken, "workflow_cancel", {
      project: w.projectId,
      run_id: 42,
    });
    expect(workflow.result?.content?.[0]?.text).not.toContain(
      "cannot start, re-run or cancel a workflow",
    );
    expect(workflow.result?.content?.[0]?.text).toContain(
      "not connected to GitHub",
    );

    // Past the job key's gate, to the deploy itself: no such app here, and
    // the refusal is the tool's result, which the agent reads to the room.
    const deploy = await w.mcp(chatToken, "deploy_start", {
      project: w.projectId,
      app: "web",
      env: "production",
    });
    expect(deploy.result?.isError).toBe(true);
    expect(deploy.result?.content?.[0]?.text).not.toContain(
      "confirmation card",
    );

    // Feedback into another project the member belongs to that takes it.
    const elsewhere = await w.alepha
      .inject(ProjectController)
      .createProject.run(
        {
          body: {
            title: "Elsewhere",
            capabilities: [{ key: "plan", options: { feedback: true } }],
          },
        },
        { user: w.owner },
      );
    const filed = await w.mcp(chatToken, "feedback_submit", {
      project: elsewhere.id,
      title: "Exports drop dates",
      description: "Seen from a chat of another project.",
    });
    expect(filed.result?.isError).not.toBe(true);
    expect(
      await w.repos.feedback.findMany({
        where: { projectId: { eq: elsewhere.id } },
      }),
    ).toHaveLength(1);

    // A chat call lives as long as its MCP call: nothing outside one reads
    // as the chat's.
    expect(w.alepha.inject(JobKeyService).chatCall()).toBeUndefined();

    expect(
      await w.repos.chatPendingCalls.findMany({
        where: { sessionId: { eq: session.sessionId } },
      }),
    ).toHaveLength(0);
  });

  it("runs job_landing_now from chat with no card, and refuses it to a job that is not a chat (#Q5087, #Q5093, #E246)", async ({
    expect,
  }) => {
    const nonChatJob = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Non-chat job",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "test-land",
    });
    const nonChatToken = await w.keyOf(nonChatJob.id);
    const refused = await w.mcp(nonChatToken, "job_landing_now", {
      project: w.projectId,
    });
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content?.[0]?.text).toContain(
      "cannot start a landing",
    );

    const { session, token } = await startLiveChatJob("@lore land now");
    const landed = await w.mcp(token, "job_landing_now", {
      project: w.projectId,
    });
    // Past the job key's gate, to the lander: nothing waits to land.
    expect(landed.result?.content?.[0]?.text).not.toContain(
      "cannot start a landing",
    );
    expect(landed.result?.content?.[0]?.text).toContain(
      "Nothing waits to land",
    );
    expect(
      await w.repos.chatPendingCalls.findMany({
        where: { sessionId: { eq: session.sessionId } },
      }),
    ).toHaveLength(0);
  });
  it("cancels a queued job and moves one from chat at once, holds the cancel of a running job on a card, and runs agent_hosts and agent_run as the member (#Q5795)", async ({
    expect,
  }) => {
    const { session, token } = await startLiveChatJob("@lore cancel it");
    const jobs = w.alepha.inject(HostJobService);
    const startJob = (subjectId: string) =>
      w.alepha.inject(AgentJobs).start({
        projectId: w.projectId,
        prompt: `Job ${subjectId}`,
        source: { mode: "none" },
        startedBy: w.owner.id,
        subjectType: "manual",
        subjectId,
      });

    // The first job takes the machine's one slot in its lane; the next
    // ones wait queued behind it.
    const running = await startJob("running");
    await jobs.pump(w.hostId);
    expect((await w.repos.jobs.getById(running.id)).status).toBe("running");
    const queued = await startJob("queued");
    const toMove = await startJob("move");
    expect((await w.repos.jobs.getById(queued.id)).status).toBe("queued");
    expect((await w.repos.jobs.getById(toMove.id)).status).toBe("queued");

    // A queued job: cancelled at once, no card.
    const cancelled = await w.mcp(token, "job_cancel", { id: queued.id });
    expect(cancelled.result?.isError).not.toBe(true);
    expect((await w.repos.jobs.getById(queued.id)).status).toBe("cancelled");
    expect(
      await w.repos.chatPendingCalls.findMany({
        where: { sessionId: { eq: session.sessionId } },
      }),
    ).toHaveLength(0);

    // Moving a queued job passes the job key's gate: the move itself
    // answers (here, no such machine), never "a job never drives a job".
    const moved = await w.mcp(token, "job_move", {
      id: toMove.id,
      machine: "nowhere",
    });
    expect(moved.result?.content?.[0]?.text).not.toContain("cannot move a job");
    expect(
      await w.repos.chatPendingCalls.findMany({
        where: { sessionId: { eq: session.sessionId } },
      }),
    ).toHaveLength(0);

    // One its machine has not picked up waits as a queued one does (#Q6536):
    // no card, and it ends at once. Its slot goes to the next.
    await w.mcp(token, "job_cancel", { id: running.id });
    expect((await w.repos.jobs.getById(running.id)).status).toBe("cancelled");
    expect((await w.repos.jobs.getById(toMove.id)).status).toBe("running");

    // A running job: the cancel waits for the member's card.
    await w.repos.jobs.updateById(toMove.id, {
      startedAt: new Date().toISOString(),
    });
    const held = await w.mcp(token, "job_cancel", { id: toMove.id });
    expect(held.result?.isError).not.toBe(true);
    expect(held.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );
    expect((await w.repos.jobs.getById(toMove.id)).status).toBe("running");
    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { sessionId: { eq: session.sessionId } },
    });
    expect(pending?.tool).toBe("job_cancel");

    // agent_hosts lists the hosts; agent_run starts free text as the member.
    const hosts = await w.mcp(token, "agent_hosts", { project: w.projectId });
    expect(hosts.result?.isError).not.toBe(true);
    const run = await w.mcp(token, "agent_run", {
      project: w.projectId,
      text: "Summarize the README",
    });
    expect(run.result?.content?.[0]?.text).not.toContain("cannot run an agent");
    expect(run.result?.isError).not.toBe(true);
  });

  it("refuses agent_run from chat to a member without prompt:manage, and to a job that is not a chat (#Q5795)", async ({
    expect,
  }) => {
    const nonChatJob = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Non-chat job",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "test-agent-run",
    });
    const nonChatToken = await w.keyOf(nonChatJob.id);
    const refused = await w.mcp(nonChatToken, "agent_run", {
      project: w.projectId,
      text: "hello",
    });
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content?.[0]?.text).toContain("cannot run an agent");

    const memberUser = await w.entities.users.create({ roles: ["user"] });
    const member: UserAccountToken = { id: memberUser.id, roles: ["user"] };
    await createTestMemberByProjectId(w.alepha, w.projectId, member.id, {
      rank: "member",
    });
    const { token } = await startLiveChatJob("@lore run it", member);
    const denied = await w.mcp(token, "agent_run", {
      project: w.projectId,
      text: "hello",
    });
    expect(denied.result?.isError).toBe(true);
    expect(denied.result?.content?.[0]?.text).toContain(
      "does not grant prompt:manage",
    );
  });
  it("refuses a chat's unconfirmed cancel of a job that started running after the check, and moves a queued job to another machine (#Q5828)", async ({
    expect,
  }) => {
    const { session, token } = await startLiveChatJob("@lore cancel it");
    const jobs = w.alepha.inject(HostJobService);
    const startJob = (subjectId: string, host?: string) =>
      w.alepha.inject(AgentJobs).start({
        projectId: w.projectId,
        ...(host ? { host } : {}),
        prompt: `Job ${subjectId}`,
        source: { mode: "none" },
        startedBy: w.owner.id,
        subjectType: "manual",
        subjectId,
      });
    // The first job takes the machine's one slot; the next waits queued.
    const first = await startJob("first");
    await jobs.pump(w.hostId);
    expect((await w.repos.jobs.getById(first.id)).status).toBe("running");
    const running = await startJob("running");
    expect((await w.repos.jobs.getById(running.id)).status).toBe("queued");

    // The hook reads the job queued; the job starts before the cancel runs.
    const unsubscribe = w.alepha.events.on("mcp:tool:call:begin", {
      priority: "last",
      callback: async ({ name }) => {
        if (name === "job_cancel") {
          await w.repos.jobs.updateById(running.id, {
            status: "running",
            startedAt: new Date().toISOString(),
          });
        }
      },
    });
    const raced = await w.mcp(token, "job_cancel", { id: running.id });
    unsubscribe();
    expect(raced.result?.isError).toBe(true);
    expect(raced.result?.content?.[0]?.text).toContain(
      "started running after this cancel was checked",
    );
    expect((await w.repos.jobs.getById(running.id)).status).toBe("running");
    expect(
      await w.repos.chatPendingCalls.findMany({
        where: { sessionId: { eq: session.sessionId } },
      }),
    ).toHaveLength(0);

    // Called again, the cancel of the running job waits for the card.
    const held = await w.mcp(token, "job_cancel", { id: running.id });
    expect(held.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );

    // A queued job moves from chat to another machine of the project.
    const target = await createTestMachine(w.alepha, {
      slug: "agent-2",
      projectId: w.projectId,
      createdBy: w.owner.id,
    });
    await setTestRunners(w.alepha, target.id, {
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
    // Named to the full machine, it waits there: with none named, the
    // free agent-2 would take it (#E274).
    const queued = await startJob("move", w.hostId);
    expect((await w.repos.jobs.getById(queued.id)).status).toBe("queued");
    const moved = await w.mcp(token, "job_move", {
      id: queued.id,
      machine: "agent-2",
    });
    expect(moved.result?.isError, moved.result?.content?.[0]?.text).not.toBe(
      true,
    );
    expect((await w.repos.jobs.getById(queued.id)).machineId).toBe(target.id);
  });

  it("refuses job_cancel and job_move from chat to a member without machine:read (#Q5828)", async ({
    expect,
  }) => {
    const memberUser = await w.entities.users.create({ roles: ["user"] });
    const member: UserAccountToken = { id: memberUser.id, roles: ["user"] };
    await createTestMemberByProjectId(w.alepha, w.projectId, member.id, {
      rank: "member",
    });
    const { token } = await startLiveChatJob("@lore stop that job", member);
    const job = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Someone's job",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "no-machines",
    });

    // Queued: the cancel asks no card, so the rank alone decides.
    await w.repos.jobs.updateById(job.id, { status: "queued" });

    // The member keeps the chat and loses the machines.
    const project = await w.repos.projects.getById(w.projectId);
    await w.alepha.context.run(() =>
      w.alepha.inject(RankService).save(
        project.organizationId!,
        {
          key: "no-machines",
          name: "No machines",
          permissions: ["project:read", "chat:read", "chat:write"],
        },
        w.owner,
      ),
    );
    await createTestMemberByProjectId(w.alepha, w.projectId, member.id, {
      rank: "no-machines",
    });

    for (const [tool, args] of [
      ["job_cancel", { id: job.id }],
      ["job_move", { id: job.id, machine: "nowhere" }],
    ] as const) {
      const refused = await w.mcp(token, tool, args);
      expect(refused.result?.isError, tool).toBe(true);
      expect(refused.result?.content?.[0]?.text, tool).toMatch(
        /machine:read|not found|no such job/i,
      );
    }
    expect((await w.repos.jobs.getById(job.id)).status).not.toBe("cancelled");
  });
});
