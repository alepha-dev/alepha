import {
  HostJobs,
  HostJobService,
  MachineCommandTransport,
  PromptRegistry,
} from "@lore/core/api";
import { hostJobs, machineCommands } from "@lore/core/schemas";
import {
  ackMachineCommand,
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LorePlanApi, QuestLandingService } from "../src/api/index.ts";
import {
  createTestProject,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

class JobRows {
  public readonly jobs = $repository(hostJobs);
  public readonly commands = $repository(machineCommands);
}

describe("The landing batch is the one that waits when the job starts (#Q6234)", () => {
  let alepha: Alepha;
  let project: Awaited<ReturnType<typeof createTestProject>>;
  let machineId: string;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with({
      provide: MachineCommandTransport,
      use: ConnectedMachineTransport,
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    alepha.inject(WorkTestEntities);
    alepha.inject(JobRows);
    alepha.inject(HostJobService);
    await alepha.start();
    project = await createTestProject(alepha);
    machineId = (await createTestMachine(alepha, { projectId: project.id })).id;
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const landingQuest = async (title: string) => {
    const quest = await createTestQuest(alepha, project, { title });
    const now = new Date().toISOString();
    await alepha.inject(WorkTestEntities).quests.updateById(quest.id, {
      acceptedAt: now,
      completedAt: now,
      landingAt: now,
    });
    return quest;
  };

  /**
   * A write job, on its own workspace: the machine's one write lane.
   */
  const start = async (
    prompt: string,
    input: { workspace: string; branch: string; name?: string },
  ) =>
    await alepha.inject(HostJobs).start({
      projectId: project.id,
      machineId,
      kind: "agent",
      startedBy: project.createdBy,
      byHand: true,
      ...(input.name ? { prompt: input.name } : {}),
      input: {
        agent: "claude",
        hostLogin: true,
        prompt,
        timeoutSeconds: 600,
        workspace: input.workspace,
        source: { mode: "write", branch: input.branch },
      },
    } as never);

  const preparedLand = async () => {
    const plan = await alepha.inject(PromptRegistry).get("land")!.prepare!({
      projectId: project.id,
      startedBy: project.createdBy,
      text: "Land the batch.",
      items: [],
      options: {},
      source: { mode: "write" },
    } as never);
    return plan.prompt!;
  };

  const land = (prompt: string) =>
    start(prompt, {
      name: "land",
      workspace: "land",
      branch: QuestLandingService.LANDING_BRANCH,
    });

  const rowOf = (id: string) => alepha.inject(JobRows).jobs.getById(id);

  /**
   * Ends the job holding the lane, as its machine does.
   */
  const finish = async (id: string) => {
    const { commandId } = await rowOf(id);
    for (const status of ["running", "done"] as const) {
      await ackMachineCommand(alepha, machineId, { id: commandId!, status });
    }
  };

  it("lands a quest completed while the job waited for its machine", async ({
    expect,
  }) => {
    const busy = await start("Work.", { workspace: "q1", branch: "q/9001" });
    const first = await landingQuest("First");
    const job = await land(await preparedLand());
    expect(job.status).toBe("queued");

    const second = await landingQuest("Second");
    expect((await rowOf(job.id)).input.prompt).not.toContain(
      `q/${second.shortId}`,
    );

    await finish(busy.id);
    const started = await rowOf(job.id);
    expect(started.status).toBe("running");
    // The same prompt, with today's batch.
    expect(started.input.prompt).toBe(await preparedLand());
    expect(started.input.prompt).toContain(`q/${first.shortId}`);
    expect(started.input.prompt).toContain(`q/${second.shortId}`);
    expect(started.input.source?.branch).toBe("lore/land");
    expect(started.input.prompt?.match(/^## The batch$/gm)).toHaveLength(1);
  });

  it("has nothing to land once every quest landed another way", async ({
    expect,
  }) => {
    const busy = await start("Work.", { workspace: "q1", branch: "q/9001" });
    const quest = await landingQuest("Only");
    const job = await land(await preparedLand());
    await alepha.inject(WorkTestEntities).quests.updateById(quest.id, {
      landingAt: null as never,
    });

    await finish(busy.id);
    const { prompt } = (await rowOf(job.id)).input;
    expect(prompt).toContain("No branch waits to land");
    expect(prompt).not.toContain(`q/${quest.shortId}`);
  });

  it("leaves a job sent at once, a reply to a landing job and every other job as they were", async ({
    expect,
  }) => {
    await landingQuest("First");
    const prompt = await preparedLand();
    const direct = await land(prompt);
    expect((await rowOf(direct.id)).status).toBe("running");
    expect((await rowOf(direct.id)).input.prompt).toBe(prompt);
    await finish(direct.id);

    const reply = await land("Why was the last one dropped?");
    expect((await rowOf(reply.id)).input.prompt).toBe(
      "Why was the last one dropped?",
    );
    await finish(reply.id);

    const text = "Read this:\n\n## The batch\n\nNothing.";
    const other = await start(text, { workspace: "q2", branch: "q/9002" });
    expect((await rowOf(other.id)).input.prompt).toBe(text);
  });
});
