import {
  BotEngine,
  ChatAssistantController,
  ChatHostSessions,
} from "@lore/chat/api";
import { AgentAccountService, HostJobService } from "@lore/core/api";
import {
  ackMachineCommand,
  createTestMachine,
  setTestRunners,
} from "@lore/core/testing/machines";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * The agent a member picks with a model of the machine (#Q6842): one signed
 * in on the machine itself, with no account in Lore. The session runs it for
 * good, whatever its bot's own agent is.
 */
describe("the agent of a bot session (#Q6842)", () => {
  let w: AutomationWorld;
  let assistant: ChatAssistantController;

  const GEMINI = "gemini-4-neon";

  const claude = {
    name: "claude",
    kind: "agent" as const,
    found: true,
    version: "2",
    messages: true,
    models: [{ id: "claude-sonnet-5-5" }],
  };
  const antigravity = {
    name: "antigravity",
    kind: "agent" as const,
    found: true,
    version: "1.0.0",
    messages: true,
    signedIn: true,
    models: [{ id: GEMINI, label: "Gemini 4 Neon" }],
  };
  const runners = (...tools: Array<typeof claude | typeof antigravity>) => ({
    lanes: { write: 1, read: 1, chat: 4 },
    tools,
  });

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-session-agent-0123456789",
    });
    assistant = w.alepha.inject(ChatAssistantController);
    await setTestRunners(w.alepha, w.machineId, runners(claude, antigravity));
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

  const session = (query: { roomId?: string; hostId?: string } = {}) =>
    assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query },
      { user: w.owner },
    );

  const send = (body: {
    body: string;
    roomId?: string;
    hostOverride?: string;
    agentOverride?: string;
    modelOverride?: string;
  }) =>
    assistant.sendAssistantMessage.run(
      { params: { projectId: w.projectId }, body },
      { user: w.owner },
    );

  const pick = () =>
    send({
      body: "First",
      hostOverride: w.machineId,
      agentOverride: "antigravity",
      modelOverride: GEMINI,
    });

  const rowOf = async (roomId: string) =>
    (await w.repos.chatSessions.findOne({
      where: { roomId: { eq: roomId } },
    }))!;

  /**
   * Plays the machine: the session's job answers `text`, then ends.
   */
  const answer = async (roomId: string, text: string) => {
    const row = await rowOf(roomId);
    const job = await w.repos.jobs.getById(row.jobId!);
    await ackMachineCommand(w.alepha, job.machineId!, {
      id: job.commandId!,
      status: "running",
      step: "running",
    });
    const lines = [
      {
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        },
      },
      { jsonrpc: "2.0", id: 2, result: { stopReason: "end_turn" } },
    ];
    await w.alepha.inject(HostJobService).appendLog(
      { id: job.machineId! },
      {
        type: "log",
        id: job.commandId!,
        stream: "stdout",
        offset: 0,
        data: lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
      },
    );
    await w.alepha.inject(ChatHostSessions).settled();
    await ackMachineCommand(w.alepha, job.machineId!, {
      id: job.commandId!,
      status: "done",
    });
    await w.alepha.inject(ChatHostSessions).settled();
    return job;
  };

  it("lists the other agents signed in on the machine once it is known, never on Auto", async ({
    expect,
  }) => {
    // One machine: there is no other to choose.
    const only = await session();
    expect(only).toMatchObject({
      runner: "claude",
      accountName: "Work Claude",
      availableModels: [
        { id: "claude-sonnet-5-5", label: "claude-sonnet-5-5" },
      ],
      machineAgents: [
        {
          agent: "antigravity",
          models: [{ id: GEMINI, label: "Gemini 4 Neon" }],
        },
      ],
    });

    const other = await createTestMachine(w.alepha, {
      slug: "agent-2",
      projectId: w.projectId,
      createdBy: w.owner.id,
      // Signed out there, and an agent Lore cannot chat with.
      runners: runners(claude, { ...antigravity, signedIn: false }),
    });
    expect((await session()).machineAgents).toBeUndefined();
    expect(
      (await session({ hostId: w.machineId })).machineAgents?.map(
        (it) => it.agent,
      ),
    ).toEqual(["antigravity"]);
    expect((await session({ hostId: other.id })).machineAgents).toBeUndefined();

    // Able to run nothing of the bot's, a machine still offers its own.
    await setTestRunners(w.alepha, other.id, runners(antigravity));
    const bare = await session({ hostId: other.id });
    expect(bare.unavailable?.code).toBe("agent_missing_on_host");
    expect(bare.machineAgents?.map((it) => it.agent)).toEqual(["antigravity"]);
  });

  it("runs the picked agent on the machine's sign-in, a later message, a wake and an answered card included", async ({
    expect,
  }) => {
    const { roomId } = await pick();
    const first = await answer(roomId, "One.");
    expect(first.input).toMatchObject({ agent: "antigravity", model: GEMINI });
    expect(first.input.agentAccount).toBeUndefined();
    const opened = await rowOf(roomId);
    expect(opened).toMatchObject({
      agentCli: "antigravity",
      agentOverride: "antigravity",
      modelOverride: GEMINI,
    });

    await send({ roomId, body: "Second" });
    const again = await answer(roomId, "Two.");
    expect(again.id).not.toBe(first.id);
    expect(again.input).toMatchObject({ agent: "antigravity", model: GEMINI });
    expect(await session({ roomId })).toMatchObject({
      runner: "antigravity",
      model: GEMINI,
    });
    expect((await session({ roomId })).accountName).toBeUndefined();

    await assistant.wakeChatSessionIn.run(
      {
        params: { projectId: w.projectId },
        body: { roomId, minutes: 5, note: "Look again" },
      },
      { user: w.owner },
    );
    await w.alepha.inject(DateTimeProvider).travel(6, "minutes");
    await w.drain(["chat.wake-session"]);
    const woken = await answer(roomId, "Three.");
    expect(woken.id).not.toBe(again.id);
    expect(woken.input).toMatchObject({ agent: "antigravity", model: GEMINI });

    // A decision on a card is sent through the engine of the open session.
    const row = await rowOf(roomId);
    expect(row.sessionId).toBe(opened.sessionId);
    expect(await w.alepha.inject(BotEngine).ofOpened(row)).toMatchObject({
      ok: true,
      agent: "antigravity",
      hostLogin: true,
    });
  });

  it("says so when the picked agent signs out later, rather than falling back to the bot's own", async ({
    expect,
  }) => {
    const { roomId } = await pick();
    await answer(roomId, "One.");
    await setTestRunners(
      w.alepha,
      w.machineId,
      runners(claude, { ...antigravity, signedIn: false }),
    );
    expect((await session({ roomId })).unavailable?.code).toBe(
      "agent_signed_out",
    );
    await expect(send({ roomId, body: "Second" })).rejects.toThrow(
      /Antigravity is signed out on "agent-1"/,
    );
    expect((await rowOf(roomId)).agentCli).toBe("antigravity");
  });

  it("refuses an agent signed out, missing or unable to chat, another agent's model, and a pick with no machine or on an open session", async ({
    expect,
  }) => {
    const refused = async (
      tools: Array<typeof claude | typeof antigravity>,
      why: RegExp,
    ) => {
      await setTestRunners(w.alepha, w.machineId, runners(...tools));
      await expect(pick()).rejects.toThrow(why);
    };
    await refused([claude, { ...antigravity, signedIn: false }], /signed out/);
    await refused([claude], /does not have antigravity installed/);
    await refused(
      [claude, { ...antigravity, messages: false }],
      /does not support chat messages/,
    );
    await setTestRunners(w.alepha, w.machineId, runners(claude, antigravity));
    await expect(
      send({
        body: "First",
        hostOverride: w.machineId,
        agentOverride: "antigravity",
        modelOverride: "deepseek-9",
      }),
    ).rejects.toThrow(/does not belong to antigravity/);
    await expect(
      send({ body: "First", agentOverride: "antigravity" }),
    ).rejects.toThrow(/pick the machine too/);
    expect(await w.repos.chatSessions.findMany({})).toEqual([]);

    const { roomId } = await send({ body: "First" });
    await expect(
      send({ roomId, body: "Second", agentOverride: "antigravity" }),
    ).rejects.toThrow(/keeps the agent it started with/);
  });
});
