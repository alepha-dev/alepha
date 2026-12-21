import { BotController, ChatAssistantController } from "@lore/chat/api";
import {
  BuiltinBotRegistry,
  ProjectCapabilityController,
} from "@lore/core/api";
import { PromptController } from "@lore/prompts/api";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * `@triage` (#Q5704, #E240): Plan's built-in triage and briefing bot, a
 * job-mode bot needing Plan (and Prompts, as every job-mode bot). `triage`,
 * `weekly-status` and Chat's `daily-brief` run as its sessions; a prompt
 * whose bot the project cannot use runs as `@job`; `daily-brief` runs with
 * Chat off and no room, posting nothing.
 */
describe("@triage built-in bot", () => {
  let w: AutomationWorld;

  beforeEach(async () => {
    w = await automationWorld();
  });

  afterEach(async () => {
    await w.stop();
  });

  const prompts = () => w.alepha.inject(PromptController);
  const setCapability = (key: string, enabled: boolean) =>
    w.alepha.inject(ProjectCapabilityController).setCapability.run(
      {
        params: { projectId: w.projectId, key: key as never },
        body: { enabled },
      },
      { user: w.owner },
    );
  const listedBots = async () =>
    (
      await w.alepha
        .inject(BotController)
        .listBots.run({ params: { projectId: w.projectId } }, { user: w.owner })
    ).items
      .filter((it) => it.builtin)
      .map((it) => it.handle);
  const botsOf = async () =>
    new Map(
      (
        await prompts().listPrompts.run(
          { params: { projectId: w.projectId } },
          { user: w.owner },
        )
      ).items.map((it) => [it.name, it.bot]),
    );

  it("is registered by Plan as a job-mode bot with its sprite and playbook, gated on Plan and Prompts", async ({
    expect,
  }) => {
    const registry = w.alepha.inject(BuiltinBotRegistry);
    expect(registry.get("triage")).toMatchObject({
      handle: "triage",
      name: "Triage",
      sprite: "triage",
      mode: "job",
      needs: { capability: "plan" },
    });
    expect(registry.get("triage")?.defaultPlaybook).toContain("Search first");
    expect(await listedBots()).toContain("triage");

    await setCapability("plan", false);
    expect(await registry.usableIn(w.projectId, "triage")).toBe(false);
    expect(await listedBots()).not.toContain("triage");

    await setCapability("plan", true);
    await setCapability("prompts", false);
    // Plan on, Prompts off: a job-mode bot cannot run, so it is not listed.
    expect(await registry.usableIn(w.projectId, "triage")).toBe(false);
    expect(await registry.usableIn(w.projectId, "job")).toBe(false);
  });

  it("routes triage, weekly-status and daily-brief to @triage, and leaves investigate-error to @job", async ({
    expect,
  }) => {
    const bots = await botsOf();
    expect(bots.get("triage")).toBe("triage");
    expect(bots.get("weekly-status")).toBe("triage");
    expect(bots.get("daily-brief")).toBe("triage");
    expect(bots.get("investigate-error")).toBeUndefined();
    expect(bots.get("work-quest")).toBeUndefined();

    await w.file();
    const run = await prompts().runPrompt.run(
      { params: { projectId: w.projectId, name: "triage" }, body: {} },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("triage");
    expect(job.input.prompt).toContain("You are @triage");
    // It still triages both the inbox and the errors.
    expect(job.input.prompt).toContain("Triage the whole feedback inbox");
    expect(job.input.prompt).toContain("## The errors");
    const room = await w.repos.chatRooms.getById(run.roomId!);
    expect(room.agent).toBe("triage");
    const sessions = await w.alepha
      .inject(ChatAssistantController)
      .listAssistantConversations.run(
        { params: { projectId: w.projectId }, query: { agentId: "triage" } },
        { user: w.owner },
      );
    expect(sessions.items.map((it) => it.id)).toEqual([room.id]);
  });

  it("runs weekly-status as @job when the project cannot use @triage", async ({
    expect,
  }) => {
    await setCapability("plan", false);
    expect((await botsOf()).get("weekly-status")).toBeUndefined();
    const run = await prompts().runPrompt.run(
      { params: { projectId: w.projectId, name: "weekly-status" }, body: {} },
      { user: w.owner },
    );
    expect((await w.repos.jobs.getById(run.jobId!)).bot).toBe("job");
    expect((await w.repos.chatRooms.getById(run.roomId!)).agent).toBe("job");
  });

  it("runs daily-brief with Chat off and no room, as @triage, and posts nothing", async ({
    expect,
  }) => {
    await setCapability("chat", false);
    const run = await prompts().runPrompt.run(
      { params: { projectId: w.projectId, name: "daily-brief" }, body: {} },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("triage");
    expect(job.args ?? []).toEqual([]);
    expect(job.input.prompt).toContain("Write the daily brief");
    expect(job.input.prompt).not.toContain("{{room");
    expect((await w.repos.chatRooms.getById(run.roomId!)).agent).toBe("triage");

    await w.finish(run.jobId);
    const ended = await w.repos.jobs.getById(run.jobId!);
    expect(ended.status).toBe("succeeded");
    expect(ended.warning ?? "").not.toContain("not posted");

    // A room given while Chat is off (a schedule that stored one) is left
    // out: the brief still runs, and posts nothing.
    const stored = await prompts().runPrompt.run(
      {
        params: { projectId: w.projectId, name: "daily-brief" },
        body: { args: { room: "general" } },
      },
      { user: w.owner },
    );
    const storedJob = await w.repos.jobs.getById(stored.jobId!);
    expect(storedJob.bot).toBe("triage");
    expect(storedJob.args ?? []).toEqual([]);
  });
});
