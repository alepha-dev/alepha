import {
  BotController,
  ChatAssistantController,
  JobSessionService,
} from "@lore/chat/api";
import {
  AgentAccountService,
  AgentJobs,
  BuiltinBotRegistry,
  HostJobService,
  Lander,
  ProjectCapabilityController,
} from "@lore/core/api";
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

/**
 * `@lander` (#Q5703, #E240): the bot core's lander lands as. Plan registers
 * it with `land`; it is usable with Prompts on and a connected repository,
 * every landing job (the prompt, or the Quest Flow lander's own
 * `AgentJobs.runBuiltin`) is its session, steered live and resumed by
 * reply like any job-mode bot's.
 */
describe("@lander built-in bot", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-lander-bot-0123456789abcdef",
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
    await w.stop();
  });

  const connect = () =>
    w.repos.repositories.create({
      id: crypto.randomUUID(),
      projectId: w.projectId,
      installationId: 7,
      repositoryId: 101,
      owner: "acme",
      name: "web",
      fullPath: "acme/web",
      defaultBranch: "main",
      connectedBy: w.owner.id,
      connectedAt: "2026-12-20T10:00:00.000Z",
    });
  const listedBots = async () =>
    (
      await w.alepha
        .inject(BotController)
        .listBots.run({ params: { projectId: w.projectId } }, { user: w.owner })
    ).items
      .filter((it) => it.builtin)
      .map((it) => it.handle);
  const landingBot = async () =>
    (
      await w.alepha
        .inject(PromptController)
        .listPrompts.run(
          { params: { projectId: w.projectId } },
          { user: w.owner },
        )
    ).items.find((it) => it.name === Lander.LANDING_PROMPT)?.bot;

  it("is registered by Plan as a job-mode bot, listed with Prompts on and a connected repository only", async ({
    expect,
  }) => {
    const registry = w.alepha.inject(BuiltinBotRegistry);
    expect(registry.get("lander")).toMatchObject({
      handle: "lander",
      name: "Lander",
      sprite: "lander",
      mode: "job",
      needs: { capability: "prompts", repository: true },
    });
    expect(registry.get("lander")?.defaultPlaybook).toContain(
      "Never fast-forward the default branch past a red check",
    );

    // No repository: hidden, and the landing prompt runs as `@runner`.
    expect(await listedBots()).not.toContain("lander");
    expect(await landingBot()).toBeUndefined();

    await connect();
    expect(await listedBots()).toContain("lander");
    expect(await landingBot()).toBe("lander");

    await w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: "prompts" },
        body: { enabled: false },
      },
      { user: w.owner },
    );
    expect(await registry.usableIn(w.projectId, "lander")).toBe(false);
  });

  it("runs every landing job as a @lander session, from the prompt and from the lander's own start", async ({
    expect,
  }) => {
    await connect();
    const run = await w.alepha.inject(PromptController).runPrompt.run(
      {
        params: {
          projectId: w.projectId,
          name: Lander.LANDING_PROMPT,
        },
        body: {},
      },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("lander");
    expect(job.input.prompt).toContain("You are @lander");
    const room = await w.repos.chatRooms.getById(run.roomId!);
    expect(room.agent).toBe("lander");
    const sessions = await w.alepha
      .inject(ChatAssistantController)
      .listAssistantConversations.run(
        { params: { projectId: w.projectId }, query: { agentId: "lander" } },
        { user: w.owner },
      );
    expect(sessions.items.map((it) => it.id)).toEqual([room.id]);

    // The lander's own path (the landing job, `job_landing_now`).
    await w.repos.jobs.updateById(job.id, { status: "cancelled" });
    const started = await w.alepha.inject(AgentJobs).runBuiltin({
      projectId: w.projectId,
      name: Lander.LANDING_PROMPT,
      startedBy: w.owner.id,
      cause: { kind: "landing" },
    });
    expect((await w.repos.jobs.getById(started.jobId!)).bot).toBe("lander");
  });

  it("steers a running @lander session and resumes it by reply in the same room", async ({
    expect,
  }) => {
    await connect();
    const assistant = w.alepha.inject(ChatAssistantController);
    const jobs = w.alepha.inject(HostJobService);
    const run = await w.alepha.inject(PromptController).runPrompt.run(
      {
        params: {
          projectId: w.projectId,
          name: Lander.LANDING_PROMPT,
        },
        body: {},
      },
      { user: w.owner },
    );
    const roomId = run.roomId!;
    await jobs.pump(w.hostId);
    const dispatched = await w.repos.jobs.getById(run.jobId!);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: dispatched.commandId!,
      status: "running",
    });

    const session = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId } },
      { user: w.owner },
    );
    expect(session.agent).toBe("lander");
    expect(session.hostJob?.pokeable).toBe(true);
    expect(session.hostJob?.canSteer).toBe(true);

    await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { roomId, body: "Drop #Q12, its branch is stale." },
      },
      { user: w.owner },
    );
    const commands = await w.repos.commands.findMany({
      where: { machineId: { eq: w.machineId }, kind: { eq: "job-message" } },
    });
    expect(commands).toHaveLength(1);
    expect((commands[0]!.payload as { message?: string }).message).toContain(
      "Drop #Q12, its branch is stale.",
    );

    await endTestJob(w.alepha, w.machineId, dispatched.commandId!, {
      status: "done",
      exitCode: 0,
      result: "Landed nothing: no landing branch.",
    });
    await w.alepha.inject(JobSessionService).settled();

    const reply = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: { roomId, body: "Try again now that #12 is fixed." },
      },
      { user: w.owner },
    );
    expect(reply.roomId).toBe(roomId);
    expect(reply.answer?.agent).toBe("lander");
    const resumed = await w.repos.jobs.getById(reply.answer!.agentRun!.jobId!);
    expect(resumed.id).not.toBe(dispatched.id);
    expect(resumed.bot).toBe("lander");
  });
});
