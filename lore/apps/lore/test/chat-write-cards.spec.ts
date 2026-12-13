import {
  ChatAgentRunner,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  AgentJobs,
  HostCommandService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { QuestController } from "@lore/plan/api";
import { PromptController } from "@lore/prompts/api";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Confirmation cards held server-side by Lore's MCP for chat job keys
 * (#E202, #Q4896): non-error short-circuit, `chat_pending_calls`, atomic
 * one-shot grants keyed on `(sessionId, userId, tool, argumentsHash)`,
 * approval across `--resume`, altered arguments re-held, non-mentioner
 * refused, direct `assistant` audit, member-approved `prompt_run` bypass,
 * and non-chat job keys completely unaffected.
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
    await w.repos.hosts.updateById(w.hostId, {
      jobsMaxChatJobs: 4,
      jobsSources: true,
      jobsAgentAccounts: true,
      jobsTools: [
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
    await w.alepha.inject(ChatAgentRunner).settled();
    const [session] = await w.repos.chatSessions.findMany({
      where: { projectId: { eq: w.projectId }, userId: { eq: user.id } },
    });
    const jobs = w.alepha.inject(HostJobService);
    const commands = w.alepha.inject(HostCommandService);
    await jobs.pump(w.hostId);
    const job = await w.repos.jobs.getById(session!.jobId!);
    await commands.ack(w.hostId, { id: job.commandId!, status: "running" });
    const token = await w.keyOf(job.id);
    return { session: session!, job, token };
  };

  const emitClaudeTurnEnd = async (jobId: string, text: string, offset = 0) => {
    const host = await w.repos.hosts.getById(w.hostId);
    const job = await w.repos.jobs.getById(jobId);
    const line = `${JSON.stringify({ type: "result", subtype: "success", result: text })}\n`;
    await w.alepha.inject(HostJobService).appendLog(host, {
      type: "log",
      id: job.commandId!,
      stream: "stdout",
      data: line,
      offset,
    });
    await w.alepha.inject(ChatAgentRunner).settled();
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
      w.alepha.inject(ChatMessageController).decideChatAgentCall.run(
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
    await w.alepha.inject(ChatMessageController).decideChatAgentCall.run(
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
    await w.alepha.inject(ChatAgentRunner).settled();

    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { sessionId: { eq: session.sessionId } },
    });
    // Answer stays paused (NOT failed!) after clean idle job exit.
    const paused = await w.repos.chatMessages.getById(pending!.messageId);
    expect(paused.agentRun?.status).toBe("paused");

    // Member approves after job1 has ended -> launches a new --resume job (job2).
    await w.alepha.inject(ChatMessageController).decideChatAgentCall.run(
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
    await w.alepha.inject(ChatAgentRunner).settled();

    const resumedSession = await w.repos.chatSessions.getById(session.id);
    expect(resumedSession.jobId).toBeTruthy();
    expect(resumedSession.jobId).not.toBe(job1.id);
    const job2 = await w.repos.jobs.getById(resumedSession.jobId!);
    expect(job2.input.session).toEqual({ id: session.sessionId, resume: true });
    expect(job2.input.prompt).toContain("Approved by");

    // Mint key for job2 and call quest_delete -> matches grant on (sessionId, userId, tool, argumentsHash)!
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const job2Dispatched = await w.repos.jobs.getById(job2.id);
    await w.alepha
      .inject(HostCommandService)
      .ack(w.hostId, { id: job2Dispatched.commandId!, status: "running" });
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

    await w.alepha.inject(ChatMessageController).decideChatAgentCall.run(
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

  it("allows member-approved prompt_run from chat through refuseJobKey/chainAllows while keeping non-chat job keys refused and unheld for normal writes", async ({
    expect,
  }) => {
    // Create a simple custom prompt so prompt_run can run with zero args.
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

    // 1. Non-chat job key:
    //    - `quest_delete` is NOT held (non-chat job keys are unchanged).
    //    - `prompt_run` is strictly refused (`isError: true`).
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

    // 2. Chat job key calling `prompt_run`:
    //    - First call is held on a confirmation card.
    //    - After member approves, second call bypasses refuseJobKey & chainAllows and starts the prompt job!
    const { session, token: chatToken } = await startLiveChatJob(
      "@lore run check-status",
    );
    const heldRun = await w.mcp(chatToken, "prompt_run", {
      project: w.projectId,
      name: "check-status",
    });
    expect(heldRun.result?.isError).not.toBe(true);
    expect(heldRun.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );

    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: { sessionId: { eq: session.sessionId } },
    });
    await w.alepha.inject(ChatMessageController).decideChatAgentCall.run(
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

    const approvedRun = await w.mcp(chatToken, "prompt_run", {
      project: w.projectId,
      name: "check-status",
    });
    expect(approvedRun.result?.isError).not.toBe(true);
    const parsed = JSON.parse(
      approvedRun.result?.content?.[0]?.text ?? "{}",
    ) as {
      jobId?: string;
    };
    expect(parsed.jobId).toBeTruthy();
    const startedPromptJob = await w.repos.jobs.getById(parsed.jobId!);
    expect(startedPromptJob.prompt).toBe("check-status");
    expect(startedPromptJob.startedBy).toBe(w.owner.id);

    // 3. Workflow tools: non-chat job key is strictly refused by WorkflowService.refuseJobKey,
    //    whereas a member-approved chat call bypasses WorkflowService.refuseJobKey.
    const nonChatWorkflow = await w.mcp(nonChatToken, "workflow_cancel", {
      project: w.projectId,
      run_id: 42,
    });
    expect(nonChatWorkflow.result?.isError).toBe(true);
    expect(nonChatWorkflow.result?.content?.[0]?.text).toContain(
      "cannot start, re-run or cancel a workflow",
    );

    const heldWorkflow = await w.mcp(chatToken, "workflow_cancel", {
      project: w.projectId,
      run_id: 42,
    });
    expect(heldWorkflow.result?.isError).not.toBe(true);
    expect(heldWorkflow.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );
    const pendingWorkflow = (
      await w.repos.chatPendingCalls.findMany({
        where: {
          sessionId: { eq: session.sessionId },
          tool: { eq: "workflow_cancel" },
          status: { eq: "pending" },
        },
      })
    )[0]!;
    await w.alepha.inject(ChatMessageController).decideChatAgentCall.run(
      {
        params: {
          projectId: w.projectId,
          roomId: generalRoomId,
          messageId: pendingWorkflow.messageId,
        },
        body: { decision: "approve" },
      },
      { user: w.owner },
    );
    const approvedWorkflow = await w.mcp(chatToken, "workflow_cancel", {
      project: w.projectId,
      run_id: 42,
    });
    // Bypassed WorkflowService.refuseJobKey and reached the GitHub connection check.
    expect(approvedWorkflow.result?.content?.[0]?.text).not.toContain(
      "cannot start, re-run or cancel a workflow",
    );
    expect(approvedWorkflow.result?.content?.[0]?.text).toContain(
      "not connected to GitHub",
    );
  });
  it("holds job_pull_request_land on a card, refuses it to a job that is not a chat, and runs it once a member approved (#Q5087)", async ({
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
    const refused = await w.mcp(nonChatToken, "job_pull_request_land", {
      project: w.projectId,
      number: 118,
    });
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content?.[0]?.text).toContain(
      "cannot land a pull request",
    );

    const { session, token } = await startLiveChatJob("@lore land 118");
    const held = await w.mcp(token, "job_pull_request_land", {
      project: w.projectId,
      number: 118,
    });
    expect(held.result?.isError).not.toBe(true);
    expect(held.result?.content?.[0]?.text).toContain(
      "approval on the confirmation card in Lore",
    );
    const [pending] = await w.repos.chatPendingCalls.findMany({
      where: {
        sessionId: { eq: session.sessionId },
        tool: { eq: "job_pull_request_land" },
      },
    });
    await w.alepha.inject(ChatMessageController).decideChatAgentCall.run(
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
    const approved = await w.mcp(token, "job_pull_request_land", {
      project: w.projectId,
      number: 118,
    });
    // Past the job key's gate, to the lander: this project opened no pull
    // request through a job.
    expect(approved.result?.content?.[0]?.text).not.toContain(
      "cannot land a pull request",
    );
    expect(approved.result?.content?.[0]?.text).toContain(
      "Pull request #118 is not a job's pull request left open",
    );
  });
});
