import { CommitReferenceRegistry } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  EpicController,
  LorePlanApi,
  QuestController,
  QuestLandingService,
} from "../src/api/index.ts";
import {
  createTestProject,
  WorkTestEntities,
} from "../src/testing/index.ts";

describe("Quest Flow: branch-native Lander discovery & commit-based landing completion (#E241, #Q5714)", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    alepha.inject(WorkTestEntities);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const ownerToken = (project: { createdBy: string }): UserAccountToken => ({
    id: project.createdBy,
    roles: ["user"],
  });

  it("discovers landing e/<n> and q/<id> branches and completes them when commits land on main", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const epics = alepha.inject(EpicController);
    const repos = alepha.inject(WorkTestEntities);
    const landing = alepha.inject(QuestLandingService);
    const commitRefs = alepha.inject(CommitReferenceRegistry);

    const loose = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Loose landing quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    const now = new Date().toISOString();
    await repos.quests.updateById(loose.id, {
      acceptedAt: now,
      completedAt: now,
      landingAt: now,
    });

    const epic = await epics.createEpic(
      {
        params: { projectId: project.id },
        body: { title: "Landing Epic" },
      },
      { user: owner },
    );
    await epics.setEpicStatus(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: owner },
    );
    const epicQuest = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Epic child landing quest",
          area: "general",
          priority: "medium",
          epicId: epic.id,
        },
      },
      { user: owner },
    );
    await repos.quests.updateById(epicQuest.id, {
      acceptedAt: now,
      completedAt: now,
      landingAt: now,
    });
    await repos.epics.updateById(epic.id, { status: "landing" });

    // Discover both branches without any PR rows.
    const discovered = await landing.discoverLandingBranches(project.id);
    expect(discovered).toEqual([
      {
        kind: "epic",
        id: epic.id,
        number: epic.number,
        branch: `e/${epic.number}`,
        title: "Landing Epic",
      },
      {
        kind: "quest",
        id: loose.id,
        shortId: loose.shortId,
        branch: `q/${loose.shortId}`,
        title: "Loose landing quest",
      },
    ]);

    // Simulate Lander fast-forwarding lore/land -> main with commits naming both quests.
    await commitRefs.landed({
      projectId: project.id,
      commitSha: "b".repeat(40),
      branch: "main",
      numbers: [loose.shortId, epicQuest.shortId],
    });

    const updatedLoose = await quests.getQuestByShortId(
      { params: { projectId: project.id, shortId: loose.shortId } },
      { user: owner },
    );
    expect(updatedLoose.metadata.status).toBe("completed");
    expect(updatedLoose.landingAt).toBeUndefined();

    const updatedEpic = await epics.getEpicByNumber(
      { params: { projectId: project.id, number: epic.number } },
      { user: owner },
    );
    expect(updatedEpic.status).toBe("completed");

    // Nothing left to land.
    expect(await landing.discoverLandingBranches(project.id)).toEqual([]);
  });
});
