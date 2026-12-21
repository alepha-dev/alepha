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

  describe("a job session's title (#Q5887)", () => {
    const titlesOf = async (agentId: string) =>
      (
        await w.alepha
          .inject(ChatAssistantController)
          .listAssistantConversations.run(
            { params: { projectId: w.projectId }, query: { agentId } },
            { user: w.owner },
          )
      ).items.map((it) => it.title);
    const run = async (name: string, args?: Record<string, string>) =>
      prompts().runPrompt.run(
        {
          params: { projectId: w.projectId, name },
          body: args ? { args } : {},
        },
        { user: w.owner },
      );
    const fileError = (over: Record<string, unknown> = {}) =>
      w.repos.errors.create({
        projectId: w.projectId,
        fingerprint: `fp-${crypto.randomUUID()}`,
        name: "TypeError",
        message: "cart is undefined",
        origin: "server",
        count: 1,
        firstSeenAt: "2026-08-01T10:00:00.000Z",
        lastSeenAt: "2026-08-01T10:05:00.000Z",
        trustedAt: "2026-08-01T10:00:00.000Z",
        ...over,
      } as never);

    it("counts what a run with no args was given: trusted feedback and open errors", async ({
      expect,
    }) => {
      await w.file("The save button fails");
      await w.file("The cart is empty");
      await fileError();
      // Neither reaches the agent, so neither is counted.
      await fileError({ trustedAt: undefined, origin: "client" });
      await fileError({ status: "resolved" });

      const out = await run("triage");
      const job = await w.repos.jobs.getById(out.jobId!);
      expect(job.input.about).toEqual({
        title: "Triage feedback and errors",
        feedback: 2,
        errors: 1,
      });
      expect(await titlesOf("triager")).toEqual([
        "Triage feedback and errors · 2 feedback, 1 error",
      ]);
      // The session's own page says the same.
      const session = await w.alepha
        .inject(ChatAssistantController)
        .getAssistantSession.run(
          {
            params: { projectId: w.projectId },
            query: { roomId: out.roomId! },
          },
          { user: w.owner },
        );
      expect(session.hostJob?.title).toBe(
        "Triage feedback and errors · 2 feedback, 1 error",
      );
    });

    it("names the args of a run that has some, cut at the title's length", async ({
      expect,
    }) => {
      const item = await w.file(`The save button ${"really ".repeat(12)}fails`);
      const out = await run("work-feedback", {
        feedback: String(item.shortId),
      });
      const job = await w.repos.jobs.getById(out.jobId!);
      const [title] = await titlesOf(job.bot ?? "runner");
      expect(title).toMatch(
        new RegExp(`^${job.input.about?.title} · #P${item.shortId} The save`),
      );
      expect(title).toHaveLength(80);
    });

    it("reads a built-in's title for a job that recorded none, and shows the key of a prompt nobody can name", async ({
      expect,
    }) => {
      await w.file();
      const out = await run("triage");
      const job = await w.repos.jobs.getById(out.jobId!);
      const { about: _about, ...input } = job.input;
      await w.repos.jobs.updateById(job.id, { input });
      expect(await titlesOf("triager")).toEqual(["Triage feedback and errors"]);

      await w.repos.jobs.updateById(job.id, { prompt: "gone-prompt" });
      expect(await titlesOf("triager")).toEqual(["gone-prompt"]);
    });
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
