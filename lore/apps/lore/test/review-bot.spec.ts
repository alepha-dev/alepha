import { BotController, ChatAssistantController } from "@lore/chat/api";
import {
  AgentAccountService,
  BuiltinBotRegistry,
  ProjectCapabilityController,
} from "@lore/core/api";
import { AGENT_MODELS } from "@lore/core/schemas";
import { setTestRunners } from "@lore/core/testing/machines";
import { createTestEpic } from "@lore/plan/testing";
import { PromptController } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * `@review` (#Q5700, #E240): Plan's built-in reviewer, a job-mode bot apart
 * from `@job`. It is listed while Prompts is on, `review-epic` runs as
 * its sessions, and its project override (Settings >
 * Bots) applies to them.
 */
describe("@review built-in bot", () => {
  let w: AutomationWorld;
  const claudeModels = AGENT_MODELS.claude ?? [];
  const overrideModel = claudeModels[0]!.model;

  beforeEach(async () => {
    w = await automationWorld({
      APP_SECRET: "test-secret-for-sealing-review-bot-0123456789abcdef",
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

  const bots = () => w.alepha.inject(BotController);
  const prompts = () => w.alepha.inject(PromptController);
  const project = () =>
    w.entities.projects.getOne({ where: { id: { eq: w.projectId } } });
  const setCapability = (key: string, enabled: boolean) =>
    w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: key as never },
        body: { enabled },
      },
      { user: w.owner },
    );

  it("is registered by Plan as a job-mode bot with its icon and playbook, listed while Prompts is on", async ({
    expect,
  }) => {
    const registry = w.alepha.inject(BuiltinBotRegistry);
    expect(registry.get("review")).toMatchObject({
      handle: "review",
      name: "Review",
      icon: "search-check",
      mode: "job",
      needs: { capability: "prompts" },
    });
    expect(registry.get("review")?.defaultPlaybook).toContain(
      "Never review or grade work you wrote yourself",
    );

    const page = await bots().listBots.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    expect(page.items.find((it) => it.handle === "review")).toMatchObject({
      id: "review",
      builtin: true,
      mode: "job",
      icon: "search-check",
      overridden: false,
    });

    // A project bot never takes its handle.
    await expect(
      bots().createBot.run(
        {
          params: { projectId: w.projectId },
          body: { handle: "review", name: "Mine", prePrompt: "" },
        },
        { user: w.owner },
      ),
    ).rejects.toThrow(/built-in/);

    await setCapability("prompts", false);
    expect(await registry.usableIn(w.projectId, "review")).toBe(false);
  });

  it("routes review-epic to @review, whose session room is its own and whose playbook leads the job", async ({
    expect,
  }) => {
    const listed = await prompts().listPrompts.run(
      { params: { projectId: w.projectId } },
      { user: w.owner },
    );
    const byName = new Map(listed.items.map((it) => [it.name, it]));
    expect(byName.get("review-epic")?.bot).toBe("review");
    // The author's prompts stay `@job`'s.
    expect(byName.get("work-epic")?.bot ?? "job").toBe("job");
    expect(byName.get("investigate-error")?.bot ?? "job").toBe("job");

    const epic = await createTestEpic(w.alepha, await project(), {
      status: "draft",
    });
    const run = await prompts().runPrompt.run(
      {
        params: { projectId: w.projectId, name: "review-epic" },
        body: { args: { epic: String(epic.number) } },
      },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("review");
    expect(job.input.prompt).toContain("You are @review");
    const room = await w.repos.chatRooms.getById(run.roomId!);
    expect(room.agent).toBe("review");

    const assistant = w.alepha.inject(ChatAssistantController);
    const sessions = await assistant.listAssistantConversations.run(
      { params: { projectId: w.projectId }, query: { agentId: "review" } },
      { user: w.owner },
    );
    expect(sessions.items.map((it) => it.id)).toEqual([room.id]);
  });

  it("applies the project's @review override to its runs", async ({
    expect,
  }) => {
    const edited = await bots().updateBot.run(
      {
        params: { projectId: w.projectId, botId: "review" },
        body: { model: overrideModel, prePrompt: "Check the migrations." },
      },
      { user: w.owner },
    );
    expect(edited).toMatchObject({ handle: "review", overridden: true });

    const epic = await createTestEpic(w.alepha, await project(), {
      status: "ready",
    });
    const run = await prompts().runPrompt.run(
      {
        params: { projectId: w.projectId, name: "review-epic" },
        body: { args: { epic: String(epic.number) } },
      },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("review");
    expect(job.input.model).toBe(overrideModel);
    expect(job.input.prompt).toContain("Check the migrations.");
    expect(job.input.prompt).not.toContain("You are @review");
  });
});
