import {
  BotRunner,
  ChatCredentials,
  ChatHostSessions,
  ChatMessageController,
  ChatRoomController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  AgentJobs,
  HostJobController,
  HostJobService,
  ProjectCapabilityController,
} from "@lore/core/api";
import {
  createTestMemberByProjectId,
  createTestProject,
} from "@lore/core/testing";
import { ackMachineCommand, setTestRunners } from "@lore/core/testing/machines";
import { PromptController } from "@lore/prompts/api";
import { DateTimeProvider } from "alepha/datetime";
import type { UserAccountToken } from "alepha/security";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A chat bot may call every MCP tool its member's rank allows, a delete
 * waits for the member's card, and a credential a tool answers never shows
 * in the room (#Q5896).
 */
describe("a chat bot calls every MCP tool (#Q5896)", () => {
  let w: AutomationWorld;
  let generalRoomId: string;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-chat-every-tool-0123456789",
    });
    for (const key of ["chat", "plan", "prompts", "ship"] as const) {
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
        secret: "sk-ant-oat01-chat-every-tool-token-0123456789",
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
    await w.alepha.inject(HostJobService).pump(w.hostId);
    const job = await w.repos.jobs.getById(session!.jobId!);
    await ackMachineCommand(w.alepha, w.machineId, {
      id: job.commandId!,
      status: "running",
    });
    const token = await w.keyOf(job.id);
    return { session: session!, job, token };
  };

  const startOtherJob = async () => {
    const job = await w.alepha.inject(AgentJobs).start({
      projectId: w.projectId,
      prompt: "Not a chat",
      source: { mode: "none" },
      startedBy: w.owner.id,
      subjectType: "manual",
      subjectId: "every-tool",
    });
    // Picked up: a freeze cancels one no machine has (#Q6539).
    await ackMachineCommand(w.alepha, w.machineId, {
      id: (await w.repos.jobs.getById(job.id)).commandId!,
      status: "running",
    });
    return w.keyOf(job.id);
  };

  /**
   * Writes lines of the agent's log, as its machine sends them.
   */
  const logOf = (commandId: string) => {
    let offset = 0;
    return async (...events: unknown[]) => {
      const data = events.map((it) => `${JSON.stringify(it)}\n`).join("");
      const machine = await w.repos.machines.getById(w.machineId);
      await w.alepha.inject(HostJobService).appendLog(machine, {
        type: "log",
        id: commandId,
        stream: "stdout",
        data,
        offset,
      });
      offset += Buffer.byteLength(data, "utf8");
      await w.alepha.inject(BotRunner).settled();
    };
  };

  const createPrompt = (name: string) =>
    w.alepha.inject(PromptController).createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: { name, text: "Say hello.", source: "none" },
      },
      { user: w.owner },
    );

  const promptNames = async () =>
    (
      await w.alepha
        .inject(PromptController)
        .listPrompts.run(
          { params: { projectId: w.projectId } },
          { user: w.owner },
        )
    ).items.map((it) => it.name);

  const pendingTools = async () =>
    (
      await w.repos.chatPendingCalls.findMany({
        where: { projectId: { eq: w.projectId } },
      })
    ).map((it) => it.tool);

  const textOf = (answer: { result?: { content?: { text?: string }[] } }) =>
    answer.result?.content?.[0]?.text ?? "";

  it("updates a prompt at once and holds its delete on the member's card", async ({
    expect,
  }) => {
    await createPrompt("greeting");
    const { token } = await startLiveChatJob("@lore change the greeting");

    const updated = await w.mcp(token, "prompt_update", {
      project: w.projectId,
      name: "greeting",
      text: "Say good morning.",
    });
    expect(updated.result?.isError, textOf(updated)).not.toBe(true);
    expect(await pendingTools()).toEqual([]);
    const read = await w.alepha
      .inject(PromptController)
      .getPrompt.run(
        { params: { projectId: w.projectId, name: "greeting" } },
        { user: w.owner },
      );
    expect(read.text).toBe("Say good morning.");

    const held = await w.mcp(token, "prompt_delete", {
      project: w.projectId,
      name: "greeting",
    });
    expect(held.result?.isError).not.toBe(true);
    expect(textOf(held)).toContain("approval on the confirmation card in Lore");
    expect(await promptNames()).toContain("greeting");
    expect(await pendingTools()).toEqual(["prompt_delete"]);
  });

  it("refuses what the member's rank does not grant, with no card to approve", async ({
    expect,
  }) => {
    await createPrompt("greeting");
    const row = await w.entities.users.create({ roles: ["user"] });
    const member: UserAccountToken = { id: row.id, roles: ["user"] };
    await createTestMemberByProjectId(w.alepha, w.projectId, member.id, {
      rank: "member",
    });
    const { token } = await startLiveChatJob("@lore change it", member);
    const refused = await w.mcp(token, "prompt_update", {
      project: w.projectId,
      name: "greeting",
      text: "Mine now.",
    });
    expect(refused.result?.isError).toBe(true);
    expect(textOf(refused)).toContain("prompt:manage");
    expect(await pendingTools()).toEqual([]);
  });

  it("lets a chat through every guard that still refuses an agent job", async ({
    expect,
  }) => {
    await createPrompt("greeting");
    const other = await startOtherJob();
    const { token } = await startLiveChatJob("@lore steer the project");
    const project = w.projectId;
    const calls: [string, object, string][] = [
      ["prompt_update", { project, name: "greeting", title: "Hi" }, "cannot"],
      [
        "prompt_duplicate",
        { project, name: "greeting", new_name: "greeting-2" },
        "cannot manage or run prompts",
      ],
      ["job_freeze", { project }, "cannot freeze jobs"],
      ["job_unfreeze", { project }, "cannot freeze jobs"],
      ["job_poke", { id: crypto.randomUUID() }, "cannot poke a job"],
    ];
    for (const [tool, args, refusal] of calls) {
      const refused = await w.mcp(other, tool, args);
      expect(refused.result?.isError, tool).toBe(true);
      expect(textOf(refused), tool).toContain(refusal);
      expect(textOf(refused), tool).toContain("agent job");

      const passed = await w.mcp(token, tool, args);
      expect(textOf(passed), tool).not.toContain("agent job cannot");
    }
    // Reads that were kept from a chat until now.
    for (const tool of ["account_list", "machine_list", "sigil_list"]) {
      const read = await w.mcp(token, tool, { project });
      expect(read.result?.isError, `${tool}: ${textOf(read)}`).not.toBe(true);
    }
  });

  it("holds the removing verb of subscription_set, and none of its others", async ({
    expect,
  }) => {
    const { token } = await startLiveChatJob("@lore unsubscribe me");
    const muted = await w.mcp(token, "subscription_set", {
      project: w.projectId,
      verb: "mute",
      id: crypto.randomUUID(),
    });
    expect(textOf(muted)).not.toContain("confirmation card");
    const removed = await w.mcp(token, "subscription_set", {
      project: w.projectId,
      verb: "remove",
      id: crypto.randomUUID(),
    });
    expect(textOf(removed)).toContain("confirmation card");
    expect(await pendingTools()).toEqual(["subscription_set"]);
  });

  it("answers the bot a sigil's token, and hides it in its text, its trace and what it posts", async ({
    expect,
  }) => {
    const { session, job, token } = await startLiveChatJob(
      "@lore mint a sigil for web",
    );
    const log = logOf(job.commandId!);
    const minted = await w.mcp(token, "sigil_create", {
      project: w.projectId,
      app: "web",
    });
    expect(minted.result?.isError, textOf(minted)).not.toBe(true);
    const secret = (JSON.parse(textOf(minted)) as { token: string }).token;
    expect(secret).toMatch(/^sg_/);

    const answer = () => w.repos.chatMessages.getById(session.activeAnswerId!);
    const answerId = session.activeAnswerId;
    expect(answerId).toBeTruthy();
    // Past the prefix the sigil shows on its own page, so half is a secret.
    const half = secret.length - 8;
    const delta = (text: string) => ({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text },
      },
    });

    // The tool's result, a shell command using the value, then the text
    // the bot streams, cut in the middle of the value.
    await log(
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "t1",
              name: "mcp__lore__sigil_create",
              input: { app: "web" },
            },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [{ type: "text", text: textOf(minted) }],
            },
          ],
        },
      },
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "t2",
              name: "Bash",
              input: { command: `SIGIL_KEY=${secret} ./deploy` },
            },
          ],
        },
      },
      delta(`Your key: ${secret.slice(0, half)}`),
    );
    const streaming = await answer();
    expect(JSON.stringify(streaming)).not.toContain(secret.slice(0, half));
    expect(streaming.body).toContain("Your key: [hidden credential]");
    expect(streaming.agentRun?.tools).toHaveLength(2);
    expect(JSON.stringify(streaming.agentRun?.tools)).toContain(
      "[hidden credential]",
    );

    // Past the pause between two writes of the streamed text.
    await w.alepha
      .inject(DateTimeProvider)
      .travel([ChatHostSessions.FLUSH_MS + 50, "milliseconds"]);
    await log(delta(`${secret.slice(half)}. Keep it.`));
    const whole = await answer();
    expect(JSON.stringify(whole)).not.toContain(secret);
    expect(whole.body).toContain("Your key: [hidden credential]. Keep it.");

    // A message it posts itself.
    const posted = await w.mcp(token, "chat_message_send", {
      project: w.projectId,
      room: "general",
      body: `The key is ${secret}`,
    });
    expect(posted.result?.isError, textOf(posted)).not.toBe(true);

    await log({
      type: "result",
      subtype: "success",
      result: `Done: ${secret}`,
    });
    const done = await answer();
    expect(done.agentRun?.status).toBe("done");
    expect(done.body).toBe("Done: [hidden credential]");

    const messages = await w.repos.chatMessages.findMany({
      where: { roomId: { eq: generalRoomId } },
    });
    expect(JSON.stringify(messages)).not.toContain(secret);
    expect(messages.map((it) => it.body)).toContain(
      "The key is [hidden credential]",
    );
    // Kept sealed, never as it is.
    const kept = await w.repos.chatCredentials.findMany({
      where: { roomId: { eq: generalRoomId } },
    });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.sealed).not.toContain(secret);

    // The same one answered again is kept once.
    const credentials = w.alepha.inject(ChatCredentials);
    await credentials.hold(session.sessionId, [secret, secret]);
    expect(
      await w.repos.chatCredentials.count({ roomId: { eq: generalRoomId } }),
    ).toBe(1);

    // The job's raw log holds it, so the room's members do not read it.
    const readLog = () =>
      w.alepha
        .inject(HostJobController)
        .getJobLog.fetch(
          { params: { jobId: job.id }, query: {} },
          { user: w.owner },
        );
    await expect(readLog()).rejects.toMatchObject({ status: 403 });
    const own = await w.mcp(token, "job_get", { id: job.id, log: true });
    expect(textOf(own)).not.toContain(secret);
    // A member's own session is theirs alone, and so is its log.
    await w.repos.chatRooms.updateById(generalRoomId, {
      personalOf: w.owner.id,
    });
    expect((await readLog()).data.stdout).toContain(secret);
  });

  it("answers for the project the session is pinned to, not the member's others", async ({
    expect,
  }) => {
    const other = await createTestProject(w.alepha, {
      createdBy: w.owner.id,
      title: "Elsewhere",
    });
    const { token } = await startLiveChatJob("@lore what is new");
    for (const id of [w.projectId, other.id]) {
      await w.repos.inbox.create({
        userId: w.owner.id,
        scope: `project:${id}`,
        title: `News of project ${id}.`,
        href: "/acme",
        template: "lore:project-event:inbox",
      });
    }
    const listed = await w.mcp(token, "inbox_list", {});
    expect(textOf(listed)).toContain(`News of project ${w.projectId}.`);
    expect(textOf(listed)).not.toContain(`News of project ${other.id}.`);

    const projects = await w.mcp(token, "project_list", {});
    expect(projects.result?.isError, textOf(projects)).not.toBe(true);
    expect(textOf(projects)).not.toContain("Elsewhere");
  });
});
