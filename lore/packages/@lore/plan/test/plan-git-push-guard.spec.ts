import {
  batchBranchOf,
  GitPushGuardRegistry,
  parseQuestFlowBranch,
  questFlowBranchOf,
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
} from "../src/api/index.ts";
import { createTestProject, WorkTestEntities } from "../src/testing/index.ts";

const SHA = "a".repeat(40);
const ZERO = "0".repeat(40);

describe("Quest Flow: 1:1 branch ownership & Lore Git push guard (#E241, #Q5713)", () => {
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

  it("parses and formats canonical q/<id> and e/<n> branches", ({ expect }) => {
    expect(parseQuestFlowBranch("refs/heads/q/42")).toEqual({
      kind: "quest",
      number: 42,
      branch: "q/42",
    });
    expect(parseQuestFlowBranch("e/7")).toEqual({
      kind: "epic",
      number: 7,
      branch: "e/7",
    });
    expect(parseQuestFlowBranch("refs/heads/feat/other")).toBeUndefined();
    expect(questFlowBranchOf({ kind: "quest", shortId: 42 })).toBe("q/42");
    expect(questFlowBranchOf({ kind: "epic", number: 7 })).toBe("e/7");
    // A run's one branch (#Q5816).
    expect(batchBranchOf("28ae8ade-1111-4222-8333-944445555666")).toBe(
      "b/28ae8ade",
    );
    expect(parseQuestFlowBranch("refs/heads/b/28ae8ade")).toEqual({
      kind: "batch",
      job: "28ae8ade",
      branch: "b/28ae8ade",
    });
    expect(parseQuestFlowBranch("b/not-a-job")).toBeUndefined();
  });

  it("never refuses a push to a run's b/<job> branch, a deletion included (#Q5816)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const guards = alepha.inject(GitPushGuardRegistry);
    const push = (newId: string) =>
      guards.check({
        projectId: project.id,
        repositoryId: "repo-1",
        defaultBranch: "main",
        commands: [{ ref: "refs/heads/b/28ae8ade", oldId: ZERO, newId }],
      });
    expect(await push(SHA)).toBeUndefined();
    expect(await push(ZERO)).toBeUndefined();
  });

  it("allows pushing to q/<id> only while in_progress and freezes on review", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const quests = alepha.inject(QuestController);
    const guards = alepha.inject(GitPushGuardRegistry);

    const quest = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Loose branch quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    expect(quest.metadata.branch).toBe(`q/${quest.shortId}`);

    const push = (ref: string, newId = SHA) =>
      guards.check({
        projectId: project.id,
        repositoryId: "repo-1",
        defaultBranch: "main",
        commands: [{ ref, oldId: ZERO, newId }],
      });

    // todo -> refused
    expect(await push(`refs/heads/q/${quest.shortId}`)).toMatch(
      /expected in_progress/i,
    );

    // in_progress -> allowed
    await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
    expect(await push(`refs/heads/q/${quest.shortId}`)).toBeUndefined();

    // review -> frozen
    await quests.requestQuestReview.run(
      { params: { id: quest.id }, body: {} },
      { user: owner },
    );
    expect(await push(`refs/heads/q/${quest.shortId}`)).toMatch(/frozen/i);

    // deletion -> always allowed
    expect(await push(`refs/heads/q/${quest.shortId}`, ZERO)).toBeUndefined();

    // non-quest-flow branch -> untouched
    expect(await push("refs/heads/feat/custom")).toBeUndefined();
  });

  it("enforces e/<n> ownership for epics and refuses q/<id> for epic quests", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const epics = alepha.inject(EpicController);
    const quests = alepha.inject(QuestController);
    const guards = alepha.inject(GitPushGuardRegistry);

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
    const quest = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Epic child quest",
          area: "general",
          priority: "medium",
          epicId: epic.id,
        },
      },
      { user: owner },
    );

    const push = (ref: string) =>
      guards.check({
        projectId: project.id,
        repositoryId: "repo-1",
        defaultBranch: "main",
        commands: [{ ref, oldId: ZERO, newId: SHA }],
      });

    // ready epic -> refused
    expect(await push(`refs/heads/e/${epic.number}`)).toMatch(
      /expected in_progress/i,
    );

    // accept quest starts epic -> e/<n> allowed, q/<id> redirected to e/<n>
    await quests.acceptQuest({ params: { id: quest.id } }, { user: owner });
    expect(await push(`refs/heads/e/${epic.number}`)).toBeUndefined();
    expect(await push(`refs/heads/q/${quest.shortId}`)).toMatch(
      new RegExp(`push to branch e/${epic.number}`),
    );
  });

  it("lets a landing fix push to a frozen q/<id> or e/<n> only once tagged needs-answer (#Q5829)", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const owner = ownerToken(project);
    const epics = alepha.inject(EpicController);
    const quests = alepha.inject(QuestController);
    const guards = alepha.inject(GitPushGuardRegistry);
    const repos = alepha.inject(WorkTestEntities);
    const now = new Date().toISOString();

    const push = (ref: string) =>
      guards.check({
        projectId: project.id,
        repositoryId: "repo-1",
        defaultBranch: "main",
        commands: [{ ref, oldId: ZERO, newId: SHA }],
      });

    // A loose quest landing: frozen, until a landing run tags it.
    const loose = await quests.createQuest(
      {
        body: {
          projectId: project.id,
          title: "Landing loose quest",
          area: "general",
          priority: "medium",
        },
      },
      { user: owner },
    );
    await repos.quests.updateById(loose.id, {
      acceptedAt: now,
      completedAt: now,
      landingAt: now,
    });
    expect(await push(`refs/heads/q/${loose.shortId}`)).toMatch(
      /frozen while .* is landing/i,
    );
    await repos.quests.updateById(loose.id, { tags: ["bug", "needs-answer"] });
    expect(await push(`refs/heads/q/${loose.shortId}`)).toBeUndefined();

    // A landed quest keeps refusing, tag or not.
    await repos.quests.updateById(loose.id, { landingAt: null });
    expect(await push(`refs/heads/q/${loose.shortId}`)).toMatch(
      /expected in_progress/i,
    );

    // An epic landing: frozen, until one of its landing quests is tagged.
    const epic = await epics.createEpic(
      { params: { projectId: project.id }, body: { title: "Landing epic" } },
      { user: owner },
    );
    await epics.setEpicStatus(
      { params: { id: epic.id }, body: { status: "ready" } },
      { user: owner },
    );
    const make = (title: string) =>
      quests.createQuest(
        {
          body: {
            projectId: project.id,
            title,
            area: "general",
            priority: "medium",
            epicId: epic.id,
          },
        },
        { user: owner },
      );
    const first = await make("First epic quest");
    const second = await make("Second epic quest");
    for (const quest of [first, second]) {
      await repos.quests.updateById(quest.id, {
        acceptedAt: now,
        completedAt: now,
        landingAt: now,
      });
    }
    await repos.epics.updateById(epic.id, { status: "landing" });
    expect(await push(`refs/heads/e/${epic.number}`)).toMatch(
      /frozen while .* is landing/i,
    );
    // A tag on a quest no longer landing does not open the branch.
    await repos.quests.updateById(first.id, {
      landingAt: null,
      tags: ["needs-answer"],
    });
    expect(await push(`refs/heads/e/${epic.number}`)).toMatch(/frozen/i);
    await repos.quests.updateById(second.id, { tags: ["needs-answer"] });
    expect(await push(`refs/heads/e/${epic.number}`)).toBeUndefined();
  });
});
