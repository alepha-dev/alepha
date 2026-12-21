import { EpicController, QuestController } from "@lore/plan/api";
import { PromptController } from "@lore/prompts/api";
import { AlephaError } from "alepha";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * Loop until done (#Q5818): a `work-loose-quests` or `work-epic` run that
 * succeeded, completed a quest and leaves work behind starts the next run
 * at once, through its prompt's enabled trigger row, with no new event.
 */
describe("loop until done", () => {
  let w: AutomationWorld;
  let prompts: PromptController;
  beforeEach(async () => {
    w = await automationWorld();
    prompts = w.alepha.inject(PromptController);
  });
  afterEach(async () => {
    await w.stop();
  });

  const set = (name: string, body: Record<string, unknown>) =>
    prompts.updatePrompt.run(
      { params: { projectId: w.projectId, name }, body: body as never },
      { user: w.owner },
    );
  const run = (name: string, body: Record<string, unknown> = {}) =>
    prompts.runPrompt.run(
      { params: { projectId: w.projectId, name }, body: body as never },
      { user: w.owner },
    );
  const agentJobs = () =>
    w.repos.jobs.findMany({
      where: { kind: { eq: "agent" } },
      orderBy: [{ column: "queuedAt", direction: "asc" }],
    });
  const fileQuest = async (
    title: string,
    extra: Record<string, unknown> = {},
  ) =>
    (
      await w.alepha.inject(QuestController).createQuest.run(
        {
          body: {
            projectId: w.projectId,
            title,
            description: title,
            area: "general",
            priority: "medium",
            ...extra,
          } as never,
        },
        { user: w.owner },
      )
    ).shortId;
  // What a run does with its own key: accept, then complete.
  const work = async (jobId: string, shortIds: number[]) => {
    const key = await w.keyOf(jobId);
    for (const shortId of shortIds) {
      const accepted = await w.mcp(key, "quest_accept", {
        project: w.projectId,
        shortId,
      });
      if (accepted.result?.isError || accepted.error) {
        throw new AlephaError(`accept: ${JSON.stringify(accepted)}`);
      }
      const completed = await w.mcp(key, "quest_complete", {
        project: w.projectId,
        shortId,
        message: "Done.",
      });
      if (completed.result?.isError || completed.error) {
        throw new AlephaError(`complete: ${JSON.stringify(completed)}`);
      }
    }
  };
  const looseTrigger = () =>
    set("work-loose-quests", {
      on: "event:quest.created",
      check: ["quests"],
      settleSeconds: 0,
    });

  it("works 7 loose quests in two chained runs, with no new quest.created", async ({
    expect,
  }) => {
    const quests: number[] = [];
    for (let i = 1; i <= 7; i++) quests.push(await fileQuest(`Quest ${i}`));
    await w.drain();
    await looseTrigger();

    const first = await run("work-loose-quests");
    await work(first.jobId!, quests.slice(0, 6));
    await w.finish(first.jobId);
    await w.drain();

    const jobs = await agentJobs();
    expect(jobs).toHaveLength(2);
    expect(jobs[1]).toMatchObject({
      prompt: "work-loose-quests",
      cause: { kind: "chain", parentJobId: first.jobId, origin: "hand" },
    });

    // The second run takes the last one: nothing is left, no third run.
    await work(jobs[1]!.id, quests.slice(6));
    await w.finish(jobs[1]!.id);
    await w.drain();
    expect(await agentJobs()).toHaveLength(2);
  });

  it("does not chain after a run that completed nothing, nor after a failed run", async ({
    expect,
  }) => {
    const a = await fileQuest("Quest A");
    await fileQuest("Quest B");
    await w.drain();
    await looseTrigger();

    // Every quest left with a question: a stuck list does not loop.
    const idle = await run("work-loose-quests");
    await w.finish(idle.jobId);
    await w.drain();
    expect(await agentJobs()).toHaveLength(1);

    // Completed one, but failed: no chain either.
    const failed = await run("work-loose-quests");
    await work(failed.jobId!, [a]);
    await w.finish(failed.jobId, "failed");
    await w.drain();
    expect(await agentJobs()).toHaveLength(2);
  });

  it("does not chain a run whose prompt has no trigger, nor one whose row is manual", async ({
    expect,
  }) => {
    const a = await fileQuest("Quest A");
    const b = await fileQuest("Quest B");
    await fileQuest("Quest C");
    await w.drain();

    const hand = await run("work-loose-quests");
    await work(hand.jobId!, [a]);
    await w.finish(hand.jobId);
    await w.drain();
    expect(await agentJobs()).toHaveLength(1);

    // A row saved with a manual trigger is enabled, and still no trigger.
    await set("work-loose-quests", { on: "manual" });
    expect(
      await w.repos.prompts.findOne({
        where: {
          projectId: { eq: w.projectId },
          name: { eq: "work-loose-quests" },
        },
      }),
    ).toMatchObject({ enabled: true });
    const again = await run("work-loose-quests");
    await work(again.jobId!, [b]);
    await w.finish(again.jobId);
    await w.drain();
    expect(await agentJobs()).toHaveLength(2);
  });

  it("chains work-epic on the same epic while it holds a quest to do, and stops when it holds none", async ({
    expect,
  }) => {
    const epics = w.alepha.inject(EpicController);
    const epic = await epics.createEpic.run(
      {
        params: { projectId: w.projectId },
        body: { title: "An epic", description: "Two quests." },
      },
      { user: w.owner },
    );
    const a = await fileQuest("Epic quest A");
    const b = await fileQuest("Epic quest B");
    for (const shortId of [a, b]) {
      const quest = await w.repos.quests.getOne({
        where: { projectId: { eq: w.projectId }, shortId: { eq: shortId } },
      });
      await epics.attachQuest.run(
        { params: { id: epic.id }, body: { questId: quest.id } },
        { user: w.owner },
      );
    }
    await epics.setEpicStatus.run(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: w.owner },
    );
    await w.drain();
    await set("work-epic", { on: "event:epic.ready" });

    const first = await run("work-epic", {
      args: { epic: String(epic.number) },
    });
    await work(first.jobId!, [a]);
    await w.finish(first.jobId);
    await w.drain();

    const jobs = await agentJobs();
    expect(jobs).toHaveLength(2);
    expect(jobs[1]).toMatchObject({
      prompt: "work-epic",
      cause: { kind: "chain", parentJobId: first.jobId },
    });
    expect(jobs[1]!.args).toEqual(jobs[0]!.args);

    await work(jobs[1]!.id, [b]);
    await w.finish(jobs[1]!.id);
    await w.drain();
    expect(await agentJobs()).toHaveLength(2);
  });
});
