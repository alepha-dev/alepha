import { ProjectController } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LorePlanApi, QuestController } from "../src/api/index.ts";
import { QuestLifecycleService } from "../src/api/services/QuestLifecycleService.ts";
import {
  createTestProject,
  WorkTestEntities,
} from "../src/testing/index.ts";

describe("Quest Flow: optional Review state and project reviewPolicy (#E241, #Q5712)", () => {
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

  it("transitions in_progress -> review -> in_progress (request changes) -> review -> completed (approve)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);

    const created = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Reviewable quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: created.id } }, { user: owner });

    const inReview = await quests.requestQuestReview.run(
      { params: { id: created.id }, body: { message: "Ready for review" } },
      { user: owner },
    );
    expect(inReview.metadata.status).toBe("review");
    expect(inReview.reviewAt).toBeDefined();

    const bounced = await quests.requestQuestChanges.run(
      { params: { id: created.id }, body: { reason: "Please add a test" } },
      { user: owner },
    );
    expect(bounced.metadata.status).toBe("in_progress");
    expect(bounced.reviewAt).toBeUndefined();

    await quests.requestQuestReview.run(
      { params: { id: created.id }, body: {} },
      { user: owner },
    );
    const approved = await quests.approveQuest.run(
      { params: { id: created.id }, body: { message: "LGTM" } },
      { user: owner },
    );
    expect(approved.metadata.status).toBe("completed");
    expect(approved.reviewedAt).toBeDefined();
    expect(approved.reviewedBy).toBe(owner.id);
    expect(approved.reviewAt).toBeUndefined();
  });

  it("evaluates reviewPolicy: none, always, and risk", async ({ expect }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const projects = alepha.inject(ProjectController);
    const lifecycle = alepha.inject(QuestLifecycleService);

    expect(lifecycle.requiresReview({ tags: ["feat"] }, project)).toBe(false);

    const always = await projects.updateProjectById.run(
      { params: { id: project.id }, body: { reviewPolicy: "always" } },
      { user: owner },
    );
    expect(always.reviewPolicy).toBe("always");
    expect(lifecycle.requiresReview({ tags: ["feat"] }, always)).toBe(true);

    const risk = await projects.updateProjectById.run(
      { params: { id: project.id }, body: { reviewPolicy: "risk" } },
      { user: owner },
    );
    expect(risk.reviewPolicy).toBe("risk");
    expect(lifecycle.requiresReview({ tags: ["feat"] }, risk)).toBe(false);
    expect(lifecycle.requiresReview({ tags: ["migration"] }, risk)).toBe(true);
    expect(lifecycle.requiresReview({ tags: ["security"] }, risk)).toBe(true);
  });
});
