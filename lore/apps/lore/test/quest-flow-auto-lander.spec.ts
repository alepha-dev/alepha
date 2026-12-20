import {
  GitBranchRegistry,
  JobPullRequestLander,
  MachineCommandTransport,
} from "@lore/core/api";
import { hostJobs, projects } from "@lore/core/schemas";
import {
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
import { QuestController } from "@lore/plan/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { registerTestMachines } from "./fixtures/automationWorld.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import { TestEntityRepositories } from "./fixtures/entities.ts";

class AutoLanderProbe {
  public readonly projects = $repository(projects);
  public readonly jobs = $repository(hostJobs);
}

describe("Quest Flow: auto-trigger Lander for Lore Git landing branches (#E243, #Q5740)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  it("arms Lander on quest_complete and starts land-pull-requests without PR rows, deduping concurrent runs", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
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
    bootLore(alepha, ["api"]);
    const probe = alepha.inject(AutoLanderProbe);
    const entities = alepha.inject(TestEntityRepositories);
    await registerTestMachines(alepha);
    await alepha.start();
    cleanups.push(() => alepha.stop());

    const user = await entities.users.create({});
    const owner = { id: user.id, roles: ["user"] };
    const machine = await createTestMachine(alepha, {
      slug: "runner-lander-1",
      createdBy: user.id,
    });
    const projectId = machine.projectId;
    await probe.projects.updateById(projectId, {
      repositoryProvider: "lore",
      repositoryUrl: "https://lore.example/p/app.git",
    });

    // Stub branch checker so q/1 is treated as an unmerged Quest Flow branch
    const gitBranches = alepha.inject(GitBranchRegistry);
    gitBranches.register(async (p, b) => p === projectId && b === "q/1");

    const quests = alepha.inject(QuestController);
    const lander = alepha.inject(JobPullRequestLander);

    const quest = await quests.createQuest(
      {
        body: {
          projectId,
          title: "Auto-landed Lore Git quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
    const completed = await quests.completeQuest(
      { params: { id: quest.id }, body: {} },
      { user: owner },
    );
    expect(completed.metadata.status).toBe("landing");

    // Lander wait should now be armed automatically with zero PR rows.
    const projectAfter = await probe.projects.getById(projectId);
    expect(projectAfter.landingDueAt).toBeDefined();

    // Executing land() starts land-pull-requests in Quest Flow mode on lore/land.
    const result = await lander.land(projectId);
    expect(result.outcome).toBe("landing");
    expect(result.jobId).toBeDefined();

    const landingJob = await probe.jobs.getById(result.jobId!);
    expect(landingJob.input.source).toMatchObject({
      mode: "write",
      branch: JobPullRequestLander.LANDING_BRANCH,
    });
    expect(landingJob.input.prompt).toContain("Mode: Quest Flow");
    expect(landingJob.input.prompt).toContain("q/1");

    // A second land() call while the job is active does not start a duplicate.
    const second = await lander.land(projectId);
    expect(second.outcome).toBe("nothing");

    // With jobMergePolicy="review", Lander does not arm.
    await probe.projects.updateById(projectId, {
      jobMergePolicy: "review",
      landingDueAt: null as never,
    });
    expect(await lander.arm(projectId)).toBe(false);

    // GitHub project with landingMode="quest" also arms Lander for Quest Flow branches (#E244, #Q5750).
    await probe.projects.updateById(projectId, {
      repositoryProvider: "github",
      repositoryUrl: "https://github.com/acme/app",
      landingMode: "quest",
      jobMergePolicy: null as never,
      landingDueAt: null as never,
    });
    expect(await lander.arm(projectId)).toBe(true);
  });
});
