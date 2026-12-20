import { ChatAssistantController, JobSessionService } from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobController,
  HostJobService,
  JobKeyService,
} from "@lore/core/api";
import { AgentAskPolicy } from "@lore/core/schemas";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { QuestController } from "@lore/plan/api";
import { AgentRunPreamble, PromptController } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

const QUESTION = {
  questions: [
    {
      question: "Should `GET /api/ping` return the build's commit?",
      header: "Ping body",
      options: [
        { label: "Timestamp only", description: "Keep it minimal." },
        { label: "Timestamp and commit", description: "Helps deploys." },
      ],
      recommended: "Timestamp and commit",
    },
  ],
};

/**
 * A job asks a member through Lore's `ask` tool (#E245, #Q5764): the
 * session's answer pauses on the question, its quest carries
 * `needs-answer` while it waits, the session and the job read as waiting,
 * and the answer (or Skip) reaches the job as its next message, a live one
 * while it runs, a resumed run once it ended.
 */
describe("Job ask (#E245, #Q5764)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-job-ask-spec-0123456789abcdef",
    });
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

  /**
   * A running job session on a quest, as a write job working it, and its
   * key's token.
   */
  const start = async (name: string) => {
    const prompts = w.alepha.inject(PromptController);
    const jobsService = w.alepha.inject(HostJobService);
    const quest = await w.alepha.inject(QuestController).createQuest.run(
      {
        body: {
          projectId: w.projectId,
          title: "Add GET /api/ping",
          area: "core",
          priority: "medium",
        },
      },
      { user: w.owner },
    );
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: { name, title: name, text: "Work the quest.", source: "none" },
      },
      { user: w.owner },
    );
    const run = await prompts.runPrompt.run(
      { params: { projectId: w.projectId, name }, body: {} },
      { user: w.owner },
    );
    const jobId = run.jobId!;
    await jobsService.pump(w.hostId);
    const row = await w.repos.jobs.getById(jobId);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: row.commandId!,
      status: "running",
    });
    const machine = await w.repos.machines.getById(w.machineId);
    await jobsService.appendLog(machine, {
      type: "log",
      id: row.commandId!,
      stream: "stdout",
      data: `${JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tu_ask",
              name: "mcp__lore__ask",
              input: QUESTION,
            },
          ],
        },
      })}\n`,
      offset: 0,
    });
    await w.alepha.inject(JobSessionService).settled();
    // A write job working the quest (the spec's job has no repository).
    const original = row.input;
    await w.repos.jobs.updateById(jobId, {
      input: {
        ...row.input,
        source: { mode: "write", branch: `q/${quest.shortId}` },
      },
    });
    const token = await w.alepha
      .inject(JobKeyService)
      .mint({ ...row, status: "running", input: row.input } as never, {
        questId: quest.shortId,
      });
    return {
      jobId,
      roomId: run.roomId!,
      commandId: row.commandId!,
      quest,
      token,
      restore: () => w.repos.jobs.updateById(jobId, { input: original }),
    };
  };

  const answerOf = async (roomId: string) => {
    const answers = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: roomId }, agent: { eq: "job" } },
      orderBy: [{ column: "id", direction: "asc" }],
    });
    return answers[0]!;
  };

  const tagsOf = async (questId: number) =>
    (await w.repos.quests.getById(questId)).tags ?? [];

  it("pauses the session on the question, tags its quest, and keeps it paused past the run's end", async ({
    expect,
  }) => {
    const run = await start("ask-pause");
    const asked = await w.mcp(run.token, "ask", QUESTION);
    expect(asked.result?.isError).not.toBe(true);
    expect(asked.result?.content?.[0]?.text).toContain("End your turn now");

    const answer = await answerOf(run.roomId);
    expect(answer.agentRun?.status).toBe("paused");
    expect(answer.agentRun?.pending).toMatchObject({
      kind: "ask",
      input: QUESTION,
    });
    expect(answer.agentRun?.pending?.decidedAt).toBeUndefined();
    expect(await tagsOf(run.quest.id)).toContain("needs-answer");

    // A second question while the first waits is refused.
    const again = await w.mcp(run.token, "ask", QUESTION);
    expect(again.result?.isError).toBe(true);

    // The run ends: the session waits on a person, and so does the job.
    await endTestJob(w.alepha, w.machineId, run.commandId, {
      status: "done",
      exitCode: 0,
    });
    await w.alepha.inject(JobSessionService).settled();
    expect((await answerOf(run.roomId)).agentRun?.status).toBe("paused");
    const session = await w.alepha
      .inject(ChatAssistantController)
      .getAssistantSession.run(
        { params: { projectId: w.projectId }, query: { roomId: run.roomId } },
        { user: w.owner },
      );
    expect(session.activeStatus).toBe("paused");
    const job = await w.alepha
      .inject(HostJobController)
      .getJob.run({ params: { jobId: run.jobId } }, { user: w.owner });
    expect(job.waiting).toBe(true);
  });

  it("answers an ended job's question by resuming its session, and keeps the answer on the card", async ({
    expect,
  }) => {
    const run = await start("ask-answer");
    await w.mcp(run.token, "ask", QUESTION);
    await endTestJob(w.alepha, w.machineId, run.commandId, {
      status: "done",
      exitCode: 0,
    });
    await w.alepha.inject(JobSessionService).settled();
    await run.restore();

    const asked = await answerOf(run.roomId);
    await w.alepha.inject(ChatAssistantController).answerAssistantAsk.run(
      {
        params: {
          projectId: w.projectId,
          roomId: run.roomId,
          messageId: asked.id,
        },
        body: { answers: ["Timestamp and commit"] },
      },
      { user: w.owner },
    );

    const answered = await w.repos.chatMessages.getById(asked.id);
    expect(answered.agentRun?.status).toBe("done");
    expect(answered.agentRun?.pending).toMatchObject({
      answers: ["Timestamp and commit"],
      decidedBy: w.owner.id,
    });
    expect(answered.agentRun?.pending?.decidedAt).toBeDefined();
    expect(await tagsOf(run.quest.id)).not.toContain("needs-answer");

    // The answer is the session's next message, and a resumed run follows.
    const messages = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: run.roomId } },
      orderBy: [{ column: "id", direction: "asc" }],
    });
    const reply = messages.find((it) =>
      it.body.startsWith("Answer to your question"),
    );
    expect(reply?.body).toContain("Timestamp and commit");
    expect(reply?.authorId).toBe(w.owner.id);
    const resumed = messages.filter(
      (it) => it.agent === "job" && it.agentRun?.jobId !== run.jobId,
    );
    expect(resumed.length).toBeGreaterThan(0);

    // Answered once: a second answer is refused.
    await expect(
      w.alepha.inject(ChatAssistantController).answerAssistantAsk.run(
        {
          params: {
            projectId: w.projectId,
            roomId: run.roomId,
            messageId: asked.id,
          },
          body: { skip: true },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/already answered/i);
  });

  it("delivers a Skip to a live job as a message", async ({ expect }) => {
    const run = await start("ask-skip");
    await w.mcp(run.token, "ask", QUESTION);
    const asked = await answerOf(run.roomId);
    await w.alepha.inject(ChatAssistantController).answerAssistantAsk.run(
      {
        params: {
          projectId: w.projectId,
          roomId: run.roomId,
          messageId: asked.id,
        },
        body: { skip: true },
      },
      { user: w.owner },
    );
    const commands = await w.repos.commands.findMany({
      where: { machineId: { eq: w.machineId }, kind: { eq: "job-message" } },
    });
    expect(commands).toHaveLength(1);
    const payload = commands[0]!.payload as { message?: string };
    expect(payload.message).toContain("decide alone");
    const skipped = await w.repos.chatMessages.getById(asked.id);
    expect(skipped.agentRun?.status).toBe("running");
    expect(skipped.agentRun?.pending?.skipped).toBe(true);
    expect(await tagsOf(run.quest.id)).not.toContain("needs-answer");
  });

  it("lets one of two answers sent at once through, and leaves a tag the question did not set", async ({
    expect,
  }) => {
    const run = await start("ask-race");
    // The quest already waits on its owner for something else.
    await w.repos.quests.updateById(run.quest.id, { tags: ["needs-answer"] });
    await w.mcp(run.token, "ask", QUESTION);
    expect((await answerOf(run.roomId)).agentRun?.pending?.questNumber).toBe(
      undefined,
    );
    const asked = await answerOf(run.roomId);
    const answer = (skip: boolean) =>
      w.alepha.inject(ChatAssistantController).answerAssistantAsk.run(
        {
          params: {
            projectId: w.projectId,
            roomId: run.roomId,
            messageId: asked.id,
          },
          body: skip ? { skip: true } : { answers: ["Timestamp only"] },
        },
        { user: w.owner },
      );
    const results = await Promise.allSettled([answer(false), answer(true)]);
    expect(results.filter((it) => it.status === "fulfilled")).toHaveLength(1);
    const commands = await w.repos.commands.findMany({
      where: { machineId: { eq: w.machineId }, kind: { eq: "job-message" } },
    });
    expect(commands).toHaveLength(1);
    expect(await tagsOf(run.quest.id)).toContain("needs-answer");
  });

  it("refuses a job that may not ask, with the reason, and tells only the others they may", async ({
    expect,
  }) => {
    const run = await start("ask-refused");
    await run.restore();
    // A job key on the quest, but a run with no write source: a review.
    const refused = await w.mcp(run.token, "ask", QUESTION);
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content?.[0]?.text).toContain(
      "Only a write job working a quest",
    );
    expect((await answerOf(run.roomId)).agentRun?.status).toBe("running");

    expect(AgentAskPolicy.mayAsk({ mode: "write", questNumber: 6 })).toBe(true);
    expect(
      AgentAskPolicy.mayAsk({
        mode: "write",
        epicNumber: 2,
        prompt: "land-pull-requests",
      }),
    ).toBe(false);
    expect(AgentAskPolicy.mayAsk({ mode: "read", questNumber: 6 })).toBe(false);
    expect(AgentAskPolicy.mayAsk({ mode: "write" })).toBe(false);

    const preamble = w.alepha.inject(AgentRunPreamble);
    const source = { mode: "write" as const, branch: "q/6" };
    expect(
      preamble.render(
        source,
        "https://example.app/acme.git",
        undefined,
        undefined,
        true,
      ),
    ).toContain("`ask` tool");
    expect(
      preamble.render(source, "https://example.app/acme.git"),
    ).not.toContain("`ask` tool");
  });
});
