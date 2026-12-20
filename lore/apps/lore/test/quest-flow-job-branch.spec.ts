import { AgentJobs, MachineCommandTransport } from "@lore/core/api";
import { hostJobs, projects } from "@lore/core/schemas";
import {
  ConnectedMachineTransport,
  createTestMachine,
} from "@lore/core/testing/machines";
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

class JobBranchProbe {
  public readonly projects = $repository(projects);
  public readonly jobs = $repository(hostJobs);
}

describe("Quest Flow: Lore Git agent write-job branch naming (#E243, #Q5738)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  it("names write-job branches q/<id> and e/<n> on Lore Git repos, and keeps lore/* on GitHub", async ({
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
    const probe = alepha.inject(JobBranchProbe);
    const entities = alepha.inject(TestEntityRepositories);
    await registerTestMachines(alepha);
    await alepha.start();
    cleanups.push(() => alepha.stop());

    const user = await entities.users.create({});
    const machine = await createTestMachine(alepha, {
      slug: "runner-1",
      createdBy: user.id,
    });
    const project = { id: machine.projectId };

    const jobs = alepha.inject(AgentJobs);

    // 1. Lore Git -> q/42 and e/7
    await probe.projects.updateById(project.id, {
      repositoryProvider: "lore",
      repositoryUrl: "https://lore.example/p/app.git",
    });
    const loreQuest = await jobs.start({
      projectId: project.id,
      subjectType: "quest",
      subjectId: "42",
      prompt: "Work on Q42",
      questNumber: 42,
      source: { mode: "write" },
      agent: "claude",
      startedBy: user.id,
    });
    const loreQuestRow = await probe.jobs.getById(loreQuest.id);
    expect(loreQuestRow.input.source).toMatchObject({
      mode: "write",
      branch: "q/42",
    });

    const loreEpic = await jobs.start({
      projectId: project.id,
      subjectType: "epic",
      subjectId: "7",
      prompt: "Work on E7",
      epicNumber: 7,
      source: { mode: "write" },
      agent: "claude",
      startedBy: user.id,
    });
    const loreEpicRow = await probe.jobs.getById(loreEpic.id);
    expect(loreEpicRow.input.source).toMatchObject({
      mode: "write",
      branch: "e/7",
    });

    // 2. GitHub -> keeps lore/q42
    await probe.projects.updateById(project.id, {
      repositoryProvider: "github",
      repositoryUrl: "https://github.com/acme/app",
    });
    const ghQuest = await jobs.start({
      projectId: project.id,
      subjectType: "quest",
      subjectId: "42",
      prompt: "Work on Q42",
      questNumber: 42,
      source: { mode: "write" },
      agent: "claude",
      startedBy: user.id,
    });
    const ghQuestRow = await probe.jobs.getById(ghQuest.id);
    expect(ghQuestRow.input.source).toMatchObject({
      mode: "write",
      branch: "lore/q42",
    });

    // 3. GitHub with landingMode="quest" -> q/42 and e/7 (#E244, #Q5750)
    await probe.projects.updateById(project.id, {
      repositoryProvider: "github",
      repositoryUrl: "https://github.com/acme/app",
      landingMode: "quest",
    });
    const ghQuestFlow = await jobs.start({
      projectId: project.id,
      subjectType: "quest",
      subjectId: "42",
      prompt: "Work on Q42 in Quest Flow",
      questNumber: 42,
      source: { mode: "write" },
      agent: "claude",
      startedBy: user.id,
    });
    const ghQuestFlowRow = await probe.jobs.getById(ghQuestFlow.id);
    expect(ghQuestFlowRow.input.source).toMatchObject({
      mode: "write",
      branch: "q/42",
    });
  });
});
