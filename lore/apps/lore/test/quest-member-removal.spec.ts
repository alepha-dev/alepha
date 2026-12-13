import { ackMachineCommand, endTestJob } from "@lore/core/testing/machines";
import { createTestQuest } from "@lore/plan/testing";
import { PromptRunService } from "@lore/prompts/api";
import { DateTimeProvider } from "alepha/datetime";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  type AutomationWorld,
  automationWorld,
} from "./fixtures/automationWorld.ts";

/**
 * A member removed from a project frees their quests with an `unassigned`
 * history line (#Q4871), so the discussion says why, and a later hand-back
 * reading the assignment moves sees the quest was freed.
 */
describe("a member removed from a project", () => {
  let w: AutomationWorld;
  beforeEach(async () => {
    w = await automationWorld();
  });
  afterEach(async () => {
    await w.stop();
  });

  const iso = (offset: number) =>
    new Date(
      w.alepha.inject(DateTimeProvider).nowMillis() + offset,
    ).toISOString();

  it("frees their quest with an unassigned line by the remover, and a re-added member's job no longer reads as assigned before its start", async ({
    expect,
  }) => {
    const project = await w.entities.projects.getOne({
      where: { id: { eq: w.projectId } },
    });
    const member = w.owner.id;
    const remover = "00000000-0000-4000-8000-0000000000aa";
    // Planned for the member before anybody started it.
    const quest = await createTestQuest(w.alepha, project, {
      acceptedBy: member,
      history: [
        {
          at: iso(-60_000),
          by: remover,
          action: "assigned",
          targetUserId: member,
        },
      ],
    } as never);

    await w.alepha.events.emit("organization:member:removed", {
      organizationId: project.organizationId!,
      userId: member,
      actor: { id: remover },
      leave: false,
    });

    const freed = await w.repos.quests.getOne({
      where: { id: { eq: quest.id } },
    });
    expect(freed.acceptedBy).toBeUndefined();
    expect(freed.history.at(-1)).toMatchObject({
      by: remover,
      action: "unassigned",
    });

    // Re-added, the member starts a job that takes the now unassigned
    // quest: its accept writes the assignee, the start and its own line.
    const { jobId } = await w.alepha
      .inject(PromptRunService)
      .run(w.projectId, w.owner, "work-loose-quests", {});
    const job = await w.repos.jobs.getOne({ where: { id: { eq: jobId } } });
    await ackMachineCommand(w.alepha, job.machineId!, {
      id: job.commandId!,
      status: "running",
    });
    const startedAt = iso(60_000);
    await w.repos.quests.updateById(quest.id, {
      acceptedBy: member,
      acceptedAt: startedAt,
      agentJobId: jobId,
      history: [
        ...freed.history,
        { at: startedAt, by: member, action: "assigned" },
      ],
    } as never);

    // The job times out: the hand-back frees the quest, rather than keep the
    // member from the `assigned` line written before the removal.
    await endTestJob(w.alepha, job.machineId!, job.commandId!, {
      status: "timed_out",
    });
    const handedBack = await w.repos.quests.getOne({
      where: { id: { eq: quest.id } },
    });
    expect(handedBack.acceptedAt).toBeUndefined();
    expect(handedBack.acceptedBy).toBeUndefined();
    expect(handedBack.history.at(-1)).toMatchObject({
      action: "unassigned",
      jobId,
    });
  });
});
