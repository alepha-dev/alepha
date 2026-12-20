import {
  CommitReferenceRegistry,
  GitBranchRegistry,
  PromptRegistry,
} from "@lore/core/api";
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
import { landPromptText } from "../src/api/prompts/landPrompt.ts";
import { createTestProject, WorkTestEntities } from "../src/testing/index.ts";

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

  it("moves completed quests with unmerged Quest Flow branches into landing or review, while non-code quests complete directly (#E243, #Q5739)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const epics = alepha.inject(EpicController);
    const repos = alepha.inject(WorkTestEntities);
    const gitBranches = alepha.inject(GitBranchRegistry);

    await repos.projects.updateById(project.id, { repositoryProvider: "lore" });

    const unmergedBranches = new Set<string>();
    gitBranches.register(async (projectId, branch) => {
      return projectId === project.id && unmergedBranches.has(branch);
    });

    // 1. Non-code loose quest (no branch) -> completes directly
    const nonCode = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Non-code task",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: nonCode.id } }, { user: owner });
    const completedNonCode = await quests.completeQuest(
      { params: { id: nonCode.id }, body: {} },
      { user: owner },
    );
    expect(completedNonCode.metadata.status).toBe("completed");
    expect(completedNonCode.landingAt).toBeUndefined();

    // 2. Code loose quest with unmerged q/<id> -> enters landing
    const codeLoose = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Code loose quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: codeLoose.id } }, { user: owner });
    unmergedBranches.add(`q/${codeLoose.shortId}`);
    const landingLoose = await quests.completeQuest(
      { params: { id: codeLoose.id }, body: {} },
      { user: owner },
    );
    expect(landingLoose.metadata.status).toBe("landing");
    expect(landingLoose.landingAt).toBeDefined();

    // 3. Epic quest with unmerged e/<n> -> quest & epic enter landing
    const epic = await epics.createEpic(
      {
        params: { projectId: project.id },
        body: { title: "Branch Epic" },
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
          title: "Epic code quest",
          area: "general",
          priority: "medium",
          epicId: epic.id,
        },
      },
      { user: owner },
    );
    await quests.acceptQuest({ params: { id: epicQuest.id } }, { user: owner });
    unmergedBranches.add(`e/${epic.number}`);
    const landingEpicQuest = await quests.completeQuest(
      { params: { id: epicQuest.id }, body: {} },
      { user: owner },
    );
    expect(landingEpicQuest.metadata.status).toBe("landing");
    const updatedEpic = await epics.getEpicByNumber(
      { params: { projectId: project.id, number: epic.number } },
      { user: owner },
    );
    expect(updatedEpic.status).toBe("landing");

    // 4. With reviewPolicy="always", unmerged q/<id> enters review first
    await repos.projects.updateById(project.id, { reviewPolicy: "always" });
    const reviewedQuest = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Reviewed code quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await quests.acceptQuest(
      { params: { id: reviewedQuest.id } },
      { user: owner },
    );
    unmergedBranches.add(`q/${reviewedQuest.shortId}`);
    const inReview = await quests.completeQuest(
      { params: { id: reviewedQuest.id }, body: {} },
      { user: owner },
    );
    expect(inReview.metadata.status).toBe("review");
    expect(inReview.reviewAt).toBeDefined();
  });

  it("dispatches every landing run on lore/land resumed, so a worktree an earlier run kept never wedges the next (#Q5745)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const repos = alepha.inject(WorkTestEntities);
    const prepare = alepha.inject(PromptRegistry).get("land")?.prepare;
    expect(prepare).toBeDefined();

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

    const plan = await prepare!({
      projectId: project.id,
      startedBy: owner.id,
      text: "Land the batch.",
      items: [],
      options: {},
      source: { mode: "write" },
    } as never);
    expect(plan.workspace).toBe("land");
    expect(plan.source).toEqual({
      mode: "write",
      branch: QuestLandingService.LANDING_BRANCH,
      resume: true,
    });
    expect(plan.prompt).toContain(`q/${loose.shortId}`);
    // The prompt discards what a kept worktree holds, and never ends a run
    // that still waits on its checks.
    expect(landPromptText).toContain("git reset --hard origin/<base>");
    expect(landPromptText).toContain(
      "Never end your turn while a verification or a CI run is still running",
    );
  });
});
