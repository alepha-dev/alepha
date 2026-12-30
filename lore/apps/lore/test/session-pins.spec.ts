import {
  ChatAssistantController,
  ChatPersonalRoomService,
  JobSessionService,
} from "@lore/chat/api";
import { AgentAccountService, HostJobService } from "@lore/core/api";
import {
  ackMachineCommand,
  endTestJob,
  setTestRunners,
} from "@lore/core/testing/machines";
import { PromptController } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

const QUESTION = {
  questions: [
    { question: "Which one?", options: [{ label: "This" }, { label: "That" }] },
  ],
};

/**
 * A session is born under Pinned, and a job's leaves it when its job ends
 * (#Q6595).
 */
describe("sessions pinned by default (#Q6595)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-session-pins-0123456789abcdef",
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
    await w.alepha.inject(PromptController).createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "check",
          title: "Check",
          text: "Check the project.",
          source: "none",
        },
      },
      { user: w.owner },
    );
  });

  afterEach(async () => {
    await w.stop();
  });

  const sessions = () => w.alepha.inject(JobSessionService);
  const pinnedAt = async (roomId: string) =>
    (await w.repos.chatRooms.getById(roomId)).pinnedAt;

  const queue = async () => {
    const run = await w.alepha
      .inject(PromptController)
      .runPrompt.run(
        { params: { projectId: w.projectId, name: "check" }, body: {} },
        { user: w.owner },
      );
    return { jobId: run.jobId!, roomId: run.roomId! };
  };

  const dispatch = async (jobId: string) => {
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const { commandId } = await w.repos.jobs.getById(jobId);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: commandId!,
      status: "running",
    });
    return commandId!;
  };

  const end = async (
    commandId: string,
    status: "done" | "failed" | "timed_out" | "cancelled" = "done",
  ) => {
    await endTestJob(w.alepha, w.machineId, commandId, {
      status,
      exitCode: status === "done" ? 0 : 1,
    });
    await sessions().settled();
  };

  it("pins a member's new chat", async ({ expect }) => {
    const room = await w.alepha
      .inject(ChatPersonalRoomService)
      .createRoom(w.projectId, w.owner.id);
    const { items } = await w.alepha
      .inject(ChatAssistantController)
      .listAssistantConversations.run(
        { params: { projectId: w.projectId }, query: {} },
        { user: w.owner },
      );
    expect(items.find((it) => it.id === room.id)?.pinned).toBe(true);
  });

  for (const [status, ended] of [
    ["done", "succeeded"],
    ["failed", "failed"],
    ["timed_out", "timed_out"],
    ["cancelled", "cancelled"],
  ] as const) {
    it(`pins a job's session while it runs, and unpins it once ${ended}`, async ({
      expect,
    }) => {
      const run = await queue();
      expect(await pinnedAt(run.roomId)).toBeTruthy();
      const commandId = await dispatch(run.jobId);
      expect(await pinnedAt(run.roomId)).toBeTruthy();

      await end(commandId, status);
      expect((await w.repos.jobs.getById(run.jobId)).status).toBe(ended);
      expect(await pinnedAt(run.roomId)).toBeFalsy();
    });
  }

  it("unpins a job that ended before its session was ready", async ({
    expect,
  }) => {
    const run = await queue();
    await end(await dispatch(run.jobId));
    const job = await w.repos.jobs.getById(run.jobId);
    await w.repos.chatRooms.deleteById(run.roomId, { force: true });

    const late = await sessions().ensureSession({
      projectId: w.projectId,
      job: job as never,
      openingPrompt: "Check the project.",
    });
    expect(await pinnedAt(late.roomId)).toBeFalsy();
  });

  it("leaves a session pinned by hand after its job ended", async ({
    expect,
  }) => {
    const run = await queue();
    await end(await dispatch(run.jobId));
    await w.alepha
      .inject(ChatPersonalRoomService)
      .setConversationPinned(w.projectId, run.roomId, w.owner.id, true);
    expect(await pinnedAt(run.roomId)).toBeTruthy();
  });

  it("keeps a session pinned while its question waits, until the job that resumes it ends", async ({
    expect,
  }) => {
    const run = await queue();
    const commandId = await dispatch(run.jobId);
    await sessions().holdAsk(run.jobId, QUESTION);
    await end(commandId);
    expect(await pinnedAt(run.roomId)).toBeTruthy();

    const answer = await w.repos.chatMessages.findOne({
      where: { roomId: { eq: run.roomId }, agent: { eq: "runner" } },
    });
    await w.alepha.inject(ChatAssistantController).answerAssistantAsk.run(
      {
        params: {
          projectId: w.projectId,
          roomId: run.roomId,
          messageId: answer!.id,
        },
        body: { answers: ["This"] },
      },
      { user: w.owner },
    );
    const { hostJobId } = await w.repos.chatRooms.getById(run.roomId);
    expect(hostJobId).not.toBe(run.jobId);
    expect(await pinnedAt(run.roomId)).toBeTruthy();

    await end(await dispatch(hostJobId!));
    expect(await pinnedAt(run.roomId)).toBeFalsy();
  });

  it("pins a continued session again, and the late end of its earlier job leaves it there", async ({
    expect,
  }) => {
    const first = await queue();
    await end(await dispatch(first.jobId));
    const earlier = await w.repos.jobs.getById(first.jobId);
    expect(await pinnedAt(first.roomId)).toBeFalsy();

    await w.alepha.inject(ChatAssistantController).sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: {
          roomId: first.roomId,
          body: "Look again.",
          idempotencyKey: crypto.randomUUID(),
        },
      },
      { user: w.owner },
    );
    const { hostJobId } = await w.repos.chatRooms.getById(first.roomId);
    expect(hostJobId).not.toBe(first.jobId);
    expect(await pinnedAt(first.roomId)).toBeTruthy();

    await w.alepha.events.emit("host:job:ended", { job: earlier as never });
    await sessions().settled();
    expect(await pinnedAt(first.roomId)).toBeTruthy();

    await end(await dispatch(hostJobId!));
    expect(await pinnedAt(first.roomId)).toBeFalsy();
  });
});
