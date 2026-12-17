import {
  ChatAgentController,
  ChatAgentEngine,
  ChatAgentService,
  ChatAssistantController,
  ChatHostSessions,
  ChatMessageController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import { agentSupportsChat } from "@lore/core/schemas";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

describe("host-signed-in chat runners including Antigravity (#Q5418)", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-host-login-0123456789",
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

  it("supports Antigravity via zero-account fallback, defaultAgent, and ChatAgentService.available without accounts", async ({
    expect,
  }) => {
    expect(agentSupportsChat("antigravity")).toBe(true);

    const engine = w.alepha.inject(ChatAgentEngine);
    const agentService = w.alepha.inject(ChatAgentService);

    // Host with signed-in Antigravity, zero project agent accounts.
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "antigravity",
          kind: "agent",
          found: true,
          version: "1.0.0",
          messages: true,
          signedIn: true,
          models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }],
        },
      ],
    });

    // Bots settings tab is available even with zero agent accounts.
    expect(await agentService.available(w.projectId)).toBe(true);

    // Zero-account fallback resolves @lore to host-signed-in Antigravity.
    const resolved = await engine.of(w.projectId);
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.agent).toBe("antigravity");
      expect(resolved.hostLogin).toBe(true);
      expect(resolved.account).toBeUndefined();
    }

    // Signed-out Antigravity returns agent_signed_out when selected explicitly.
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "antigravity",
          kind: "agent",
          found: true,
          version: "1.0.0",
          messages: true,
          signedIn: false,
        },
      ],
    });
    await w.alepha
      .inject(AgentAccountService)
      .setDefaultAgent(w.projectId, "antigravity");
    const signedOut = await engine.of(w.projectId);
    expect(signedOut.ok).toBe(false);
    if (!signedOut.ok) {
      expect(signedOut.code).toBe("agent_signed_out");
    }

    // projects.defaultAgent takes precedence over a project agent account.
    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "antigravity",
          kind: "agent",
          found: true,
          version: "1.0.0",
          messages: true,
          signedIn: true,
        },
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
    const withDefaultAgent = await engine.of(w.projectId);
    expect(withDefaultAgent.ok).toBe(true);
    if (withDefaultAgent.ok) {
      expect(withDefaultAgent.agent).toBe("antigravity");
      expect(withDefaultAgent.hostLogin).toBe(true);
    }
  });

  it("creates a host-signed-in chat agent and runs an Antigravity ACP chat turn with usage folding", async ({
    expect,
  }) => {
    const agents = w.alepha.inject(ChatAgentController);
    const assistant = w.alepha.inject(ChatAssistantController);
    const messages = w.alepha.inject(ChatMessageController);
    const hostJobs = w.alepha.inject(HostJobService);
    const hostSessions = w.alepha.inject(ChatHostSessions);

    await setTestRunners(w.alepha, w.machineId, {
      lanes: { write: 1, read: 1, chat: 4 },
      tools: [
        {
          name: "antigravity",
          kind: "agent",
          found: true,
          version: "1.0.0",
          messages: true,
          signedIn: true,
          models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }],
        },
      ],
    });

    const bot = await agents.createChatAgent.run(
      {
        params: { projectId: w.projectId },
        body: {
          handle: "agybot",
          name: "Agy Bot",
          agent: "antigravity",
          model: "gemini-4-neon",
          source: "none",
        },
      },
      { user: w.owner },
    );
    expect(bot.agent).toBe("antigravity");
    expect(bot.agentAccountId).toBeUndefined();

    // Send a turn via the assistant to the Antigravity bot.
    const sent = await assistant.sendAssistantMessage.run(
      {
        params: { projectId: w.projectId },
        body: {
          agentId: bot.id,
          body: "Run a quick check",
        },
      },
      { user: w.owner },
    );
    const jobId = sent.answer!.agentRun!.jobId!;
    const job = await w.repos.jobs.getById(jobId);
    expect(job.input.agent).toBe("antigravity");
    expect(job.input.agentAccount).toBeUndefined();

    await ackMachineCommand(w.alepha, w.machineId, {
      id: job.commandId!,
      status: "running",
      step: "running",
    });

    const acpLines = [
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/set_model",
        params: { modelId: "gemini-4-neon" },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "agy_call_1",
            name: "run_command",
            kind: "execute",
            title: "echo ok",
            status: "in_progress",
            rawInput: { CommandLine: "echo ok" },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "agy_call_1",
            status: "completed",
            content: [
              { type: "content", content: { type: "text", text: "ok\n" } },
            ],
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "All good." },
          },
        },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        result: {
          stopReason: "end_turn",
          usage: {
            inputTokens: 800,
            cachedReadTokens: 300,
            outputTokens: 150,
            thoughtTokens: 50,
            totalTokens: 1250,
          },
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
        data: `${acpLines.join("\n")}\n`,
      },
    );
    await hostSessions.settled();

    const list = await messages.listChatMessages.run(
      {
        params: { projectId: w.projectId, roomId: sent.roomId },
        query: {},
      },
      { user: w.owner },
    );
    const answerMsg = list.items.find((m) => m.id === sent.answer!.id)!;
    expect(answerMsg.body).toBe("All good.");
    expect(answerMsg.agentRun?.status).toBe("done");
    expect(answerMsg.agentRun?.tools?.[0]).toMatchObject({
      id: "agy_call_1",
      kind: "shell",
      target: "echo ok",
      preview: "ok",
      state: "done",
    });

    const session = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId: sent.roomId } },
      { user: w.owner },
    );
    expect(session.runner).toBe("antigravity");
    expect(session.accountName).toBeUndefined();
    expect(session.model).toBe("gemini-4-neon");
    expect(session.contextTokens).toBe(1100);
  });
});
