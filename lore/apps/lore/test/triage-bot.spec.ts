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
 * `@triager` (#Q5704, #E240): Plan's built-in triage and briefing bot, a
 * job-mode bot needing Plan (and Prompts, as every job-mode bot). `triage`,
 * `weekly-status` and Chat's `daily-brief` run as its sessions; a prompt
 * whose bot the project cannot use runs as `@runner`; `daily-brief` runs with
 * Chat off and no room, posting nothing.
 */
describe("@triager built-in bot", () => {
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
    expect(registry.get("triager")).toMatchObject({
      handle: "triager",
      name: "Triager",
      sprite: "triager",
      mode: "job",
      needs: { capability: "plan" },
    });
    expect(registry.get("triager")?.defaultPlaybook).toContain("Search first");
    expect(await listedBots()).toContain("triager");

    await setCapability("plan", false);
    expect(await registry.usableIn(w.projectId, "triager")).toBe(false);
    expect(await listedBots()).not.toContain("triager");

    await setCapability("plan", true);
    await setCapability("prompts", false);
    // Plan on, Prompts off: a job-mode bot cannot run, so it is not listed.
    expect(await registry.usableIn(w.projectId, "triager")).toBe(false);
    expect(await registry.usableIn(w.projectId, "runner")).toBe(false);
  });

  it("routes triage, weekly-status and daily-brief to @triager, and leaves investigate-error to @runner", async ({
    expect,
  }) => {
    const bots = await botsOf();
    expect(bots.get("triage")).toBe("triager");
    expect(bots.get("weekly-status")).toBe("triager");
    expect(bots.get("daily-brief")).toBe("triager");
    expect(bots.get("investigate-error")).toBeUndefined();
    expect(bots.get("work-quest")).toBe("worker");

    await w.file();
    const run = await prompts().runPrompt.run(
      { params: { projectId: w.projectId, name: "triage" }, body: {} },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("triager");
    expect(job.input.prompt).toContain("You are @triager");
    // It still triages both the inbox and the errors.
    expect(job.input.prompt).toContain("Triage the whole feedback inbox");
    expect(job.input.prompt).toContain("## The errors");
    const room = await w.repos.chatRooms.getById(run.roomId!);
    expect(room.agent).toBe("triager");
    const sessions = await w.alepha
      .inject(ChatAssistantController)
      .listAssistantConversations.run(
        { params: { projectId: w.projectId }, query: { agentId: "triager" } },
        { user: w.owner },
      );
    expect(sessions.items.map((it) => it.id)).toEqual([room.id]);
  });

  it("runs weekly-status as @runner when the project cannot use @triager", async ({
    expect,
  }) => {
    await setCapability("plan", false);
    expect((await botsOf()).get("weekly-status")).toBeUndefined();
    const run = await prompts().runPrompt.run(
      { params: { projectId: w.projectId, name: "weekly-status" }, body: {} },
      { user: w.owner },
    );
    expect((await w.repos.jobs.getById(run.jobId!)).bot).toBe("runner");
    expect((await w.repos.chatRooms.getById(run.roomId!)).agent).toBe("runner");
  });

  it("runs daily-brief with Chat off and no room, as @triager, and posts nothing", async ({
    expect,
  }) => {
    await setCapability("chat", false);
    const run = await prompts().runPrompt.run(
      { params: { projectId: w.projectId, name: "daily-brief" }, body: {} },
      { user: w.owner },
    );
    const job = await w.repos.jobs.getById(run.jobId!);
    expect(job.bot).toBe("triager");
    expect(job.args ?? []).toEqual([]);
    expect(job.input.prompt).toContain("Write the daily brief");
    expect(job.input.prompt).not.toContain("{{room");
    expect((await w.repos.chatRooms.getById(run.roomId!)).agent).toBe(
      "triager",
    );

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
    expect(storedJob.bot).toBe("triager");
    expect(storedJob.args ?? []).toEqual([]);
  });
});
