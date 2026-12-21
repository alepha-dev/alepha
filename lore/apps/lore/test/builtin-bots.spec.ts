import {
  BotController,
  BotEngine,
  ChatAssistantController,
  ChatMessageService,
  ChatRoomController,
} from "@lore/chat/api";
import {
  AgentAccountService,
  BuiltinBotRegistry,
  JobKeyService,
  ProjectCapabilityController,
  PromptRegistry,
} from "@lore/core/api";
import { AGENT_MODELS } from "@lore/core/schemas";
import { setTestRunners } from "@lore/core/testing/machines";
import { AgentRunService } from "@lore/prompts/api";
import { PromptController } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Built-in bots (#E240): the registry's bots listed and reserved, lazy
 * per-project overrides (created by the first edit, reset by deleting
 * them, never deleted), a prompt routed to the job-mode bot it names, the
 * bot stamped on its job and its key, and that bot owning the job's
 * project-shared session room, listed and unread-excluded like `runner`'s.
 *
 * `auditor` and its prompt are registered by the spec itself: the bots a
 * later module ships are not this quest's.
 */
describe("built-in bots", () => {
  let w: AutomationWorld;
  const claudeModels = AGENT_MODELS.claude ?? [];
  const overrideModel = claudeModels[0]!.model;
  const bodyModel = (claudeModels[1] ?? claudeModels[0])!.model;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-builtin-bots-0123456789abcdef",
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
    w.alepha.inject(BuiltinBotRegistry).register({
      handle: "auditor",
      name: "Auditor",
      sprite: "reviewer",
      mode: "job",
      needs: { capability: "prompts" },
    });
    w.alepha.inject(BuiltinBotRegistry).register({
      handle: "chat-only",
      name: "Chat only",
      sprite: "runner",
      mode: "job",
      needs: { capability: "chat", option: "no-such-option" },
    });
    w.alepha.inject(PromptRegistry).register({
      name: "review-something",
      title: "Review something",
      description: "A prompt the auditor runs.",
      args: [],
      source: "none",
      permission: "machine:read",
      text: "Review what changed in {{project}}.",
      bot: "auditor",
      oneShot: true,
    });
  });

  afterEach(async () => {
    await w.alepha.stop();
  });

  const bots = () => w.alepha.inject(BotController);

  it("lists usable built-ins with their mode and sprite, and reserves every registered handle", async ({
    expect,
  }) => {
    const page = await bots().listBots.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    const builtins = page.items.filter((it) => it.builtin);
    expect(builtins.map((it) => it.handle)).toEqual(
      expect.arrayContaining(["runner", "auditor"]),
    );
    // Its `needs` (an option the project lacks) keeps it out.
    expect(builtins.some((it) => it.handle === "chat-only")).toBe(false);
    expect(builtins.find((it) => it.handle === "auditor")).toMatchObject({
      id: "auditor",
      mode: "job",
      sprite: "reviewer",
      overridden: false,
    });
    expect(builtins.find((it) => it.handle === "runner")).toMatchObject({
      mode: "job",
      sprite: "runner",
    });

    for (const handle of ["auditor", "chat-only", "runner", "lore"]) {
      await expect(
        bots().createBot.run(
          {
            params: { projectId: w.projectId },
            body: { name: handle, prePrompt: "" },
          },
          { user: w.owner },
        ),
      ).rejects.toThrow(/built-in/);
    }
  });

  it("creates an override on a built-in's first edit, refuses its handle, name and delete, and resets it", async ({
    expect,
  }) => {
    const edited = await bots().updateBot.run(
      {
        params: { projectId: w.projectId, botId: "auditor" },
        body: {
          agentAccount: "Work Claude",
          model: overrideModel,
          prePrompt: "Be terse.",
          tools: ["quest_get"],
        },
      },
      { user: w.owner },
    );
    expect(edited).toMatchObject({
      id: "auditor",
      handle: "auditor",
      builtin: true,
      overridden: true,
      agentAccountName: "Work Claude",
      model: overrideModel,
      prePrompt: "Be terse.",
      tools: ["quest_get"],
    });
    const read = await bots().getBot.run(
      { params: { projectId: w.projectId, botId: "auditor" } },
      { user: w.owner },
    );
    expect(read.prePrompt).toBe("Be terse.");

    // The override row is no project bot: the list keeps one `auditor`.
    const page = await bots().listBots.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(page.items.filter((it) => it.handle === "auditor")).toHaveLength(1);

    await expect(
      bots().updateBot.run(
        {
          params: { projectId: w.projectId, botId: "auditor" },
          body: { name: "Critic" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/name stays/);
    await expect(
      bots().updateBot.run(
        {
          params: { projectId: w.projectId, botId: "auditor" },
          body: { name: "Critic" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/name stays/);
    await expect(
      bots().deleteBot.run(
        { params: { projectId: w.projectId, botId: "auditor" } },
        { user: w.owner },
      ),
    ).rejects.toThrow(/cannot be deleted/);

    const reset = await bots().resetBot.run(
      { params: { projectId: w.projectId, botId: "auditor" } },
      { user: w.owner },
    );
    expect(reset.overridden).toBe(false);
    expect(reset.model).toBeUndefined();
    expect(reset.prePrompt).toBe("");
    expect(
      await w.alepha
        .inject(BuiltinBotRegistry)
        .overrideOf(w.projectId, "auditor"),
    ).toBeUndefined();
  });

  it("refuses to reset a project bot", async ({ expect }) => {
    const mine = await bots().createBot.run(
      {
        params: { projectId: w.projectId },
        body: { name: "Jarvis", prePrompt: "" },
      },
      { user: w.owner },
    );
    await expect(
      bots().resetBot.run(
        { params: { projectId: w.projectId, botId: mine.id } },
        { user: w.owner },
      ),
    ).rejects.toThrow(/Only a built-in/);
  });

  it("leaves no override behind when a built-in's first edit is refused", async ({
    expect,
  }) => {
    await expect(
      bots().updateBot.run(
        {
          params: { projectId: w.projectId, botId: "runner" },
          body: { host: "no-such-host" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow();
    const job = await bots().getBot.run(
      { params: { projectId: w.projectId, botId: "runner" } },
      { user: w.owner },
    );
    expect(job.overridden).toBe(false);
  });

  it("applies @lore's override where it runs: engine model and playbook", async ({
    expect,
  }) => {
    await bots().updateBot.run(
      {
        params: { projectId: w.projectId, botId: "lore" },
        body: { model: overrideModel, prePrompt: "Answer in haiku." },
      },
      { user: w.owner },
    );
    const resolved = await w.alepha.inject(BotEngine).of(w.projectId);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.model).toBe(overrideModel);
    expect(resolved.playbook).toBe("Answer in haiku.");
  });

  it("routes a prompt to its bot: the bot's override under the run body, stamped on the job and its key, owning its session room", async ({
    expect,
  }) => {
    await bots().updateBot.run(
      {
        params: { projectId: w.projectId, botId: "auditor" },
        body: { model: overrideModel, prePrompt: "Check every file." },
      },
      { user: w.owner },
    );
    const prompts = w.alepha.inject(PromptController);
    const listed = await prompts.listPrompts.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(listed.items.find((it) => it.name === "review-something")?.bot).toBe(
      "auditor",
    );

    const run = await prompts.runPrompt.run(
      {
        params: { projectId: w.projectId, name: "review-something" },
        body: { args: {} },
      },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("auditor");
    expect(job.input.model).toBe(overrideModel);
    expect(job.input.prompt).toContain(
      "<persona-and-playbook>\nCheck every file.\n</persona-and-playbook>",
    );

    // The key its machine pulls names the bot.
    await w.keyOf(job.id);
    const key = await w.alepha
      .inject(JobKeyService)
      ["rows"].findOne({ where: { jobId: { eq: job.id } } });
    expect(key?.bot).toBe("auditor");

    // The room is the bot's, listed under it alone, never as a Chat room.
    const room = await w.repos.chatRooms.getById(run.roomId!);
    expect(room.agent).toBe("auditor");
    expect(room.personalOf).toBeFalsy();
    const assistant = w.alepha.inject(ChatAssistantController);
    const mine = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: "auditor" } },
      { user: w.owner },
    );
    expect(mine.items.map((it) => it.id)).toEqual([room.id]);
    expect(mine.items[0]?.agent).toBe("auditor");
    const jobs = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: "runner" } },
      { user: w.owner },
    );
    expect(jobs.items.some((it) => it.id === room.id)).toBe(false);
    const session = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { roomId: room.id } },
      { user: w.owner },
    );
    expect(session.agent).toBe("auditor");
    const fresh = await assistant.getAssistantSession.run(
      { params: { projectId: w.projectId }, query: { agentId: "auditor" } },
      { user: w.owner },
    );
    expect(fresh.agent).toBe("auditor");

    const chatRooms = await w.alepha
      .inject(ChatRoomController)
      .listChatRooms.run(
        { params: { projectId: w.projectId } },
        { user: w.owner },
      );
    expect(chatRooms.items.some((it) => it.id === room.id)).toBe(false);
    // Even a member row in it never counts as an unread Chat room.
    await w.alepha
      .inject(ChatMessageService)
      ["roomMembers"].create({ roomId: room.id, userId: w.owner.id });
    const unread = await w.alepha
      .inject(ChatMessageService)
      .unreadCounts(w.projectId, w.owner.id);
    expect(unread.some((it) => it.roomId === room.id)).toBe(false);
    const byProject = await w.alepha
      .inject(ChatMessageService)
      .unreadCountsByProjects([w.projectId], w.owner.id);
    expect(byProject.get(w.projectId) ?? 0).toBe(0);
  });

  it("lets the run body's model win over the bot's override", async ({
    expect,
  }) => {
    await bots().updateBot.run(
      {
        params: { projectId: w.projectId, botId: "auditor" },
        body: { model: overrideModel },
      },
      { user: w.owner },
    );
    const run = await w.alepha.inject(PromptController).runPrompt.run(
      {
        params: { projectId: w.projectId, name: "review-something" },
        body: { args: {}, model: bodyModel },
      },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.input.model).toBe(bodyModel);
    expect(job.bot).toBe("auditor");
  });

  it("runs a custom prompt and free text as runner", async ({ expect }) => {
    const prompts = w.alepha.inject(PromptController);
    await prompts.createPrompt.run(
      {
        params: { projectId: w.projectId },
        body: {
          name: "look-around",
          title: "Look around",
          text: "Look around {{project}}.",
          source: "none",
          args: [],
        },
      },
      { user: w.owner },
    );
    const run = await prompts.runPrompt.run(
      { params: { projectId: w.projectId, name: "look-around" }, body: {} },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("runner");
    expect((await w.repos.chatRooms.getById(run.roomId!)).agent).toBe("runner");

    const free = await w.alepha
      .inject(AgentRunService)
      .run(w.projectId, w.owner, { text: "Say hello." });
    expect((await w.repos.jobs.getById(free.jobId)).bot).toBe("runner");
  });
});
