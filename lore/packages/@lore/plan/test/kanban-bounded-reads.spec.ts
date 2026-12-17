import { ProjectController } from "@lore/core/api";
import { Alepha, RuntimeViolationRecorder, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  KanbanController,
  LorePlanApi,
  QuestController,
} from "../src/api/index.ts";
import { WorkTestEntities } from "../src/testing/index.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

/**
 * Guards `KanbanController.getBoard` and `KanbanController.moveQuestOnBoard`
 * against `db.unbounded-read` and `response.too-large` on projects with more
 * than 1,000 completed quests (#Q5499).
 */
describe("kanban bounded reads (#Q5499)", () => {
  let alepha: Alepha;
  let admin: AdminUserController;
  let projects: ProjectController;
  let quests: QuestController;
  let kanban: KanbanController;
  let fake: FakeProvider;
  let repos: WorkTestEntities;
  let violations: RuntimeViolationRecorder;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(LorePlanApi);

    repos = alepha.inject(WorkTestEntities);
    violations = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();

    admin = alepha.inject(AdminUserController);
    projects = alepha.inject(ProjectController);
    quests = alepha.inject(QuestController);
    kanban = alepha.inject(KanbanController);
    fake = alepha.inject(FakeProvider);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const seedLargeProject = async () => {
    const created = await admin.createUser.fetch(
      { body: { ...fake.generate(userDataSchema), roles: ["user"] } },
      { user: adminUser },
    );
    const owner = { id: created.data.id, roles: created.data.roles };
    const project = await projects.createProject.fetch(
      { body: { title: "Large board" } },
      { user: owner },
    );
    const projectId = project.data.id;

    // 1,050 historical completed quests — past the 1,000-row `db.unbounded-read`
    // limit, with distinct `updatedAt` timestamps so we can assert recency.
    const baseMs = Date.parse("2026-01-01T00:00:00.000Z");
    const completedBatch = Array.from({ length: 1050 }, (_, index) => {
      const ts = new Date(baseMs + index * 60_000).toISOString();
      return {
        shortId: index + 1,
        projectId,
        title: `Done ${index + 1}`,
        description: "Historical completed quest.",
        area: "core",
        priority: "low" as const,
        createdBy: owner.id,
        history: [],
        completedAt: ts,
        updatedAt: ts,
      };
    });
    const completedRows: { id: number; shortId: number }[] = [];
    for (let i = 0; i < completedBatch.length; i += 250) {
      const created = await repos.quests.createMany(
        completedBatch.slice(i, i + 250),
      );
      completedRows.push(...created);
    }
    const oldDependency = completedRows.find((q) => q.shortId === 2)!;

    // An older landing quest whose `updatedAt` predates all 1,050 completed
    // quests, proving the completed cap never clips active landing cards.
    const oldLandingTs = new Date(baseMs - 60_000).toISOString();
    const landingQuest = await repos.quests.create({
      shortId: 1051,
      projectId,
      title: "Landing PR",
      description: "Waiting for merge.",
      area: "core",
      priority: "high",
      createdBy: owner.id,
      history: [],
      completedAt: oldLandingTs,
      landingAt: oldLandingTs,
      updatedAt: oldLandingTs,
    });

    // Active lanes: draft, two todo quests, two in_progress quests, one shelved.
    const draftQuest = await repos.quests.create({
      shortId: 1052,
      projectId,
      title: "Draft item",
      description: "",
      area: "core",
      priority: "medium",
      createdBy: owner.id,
      history: [],
      draftAt: new Date(baseMs + 2_000_000_000).toISOString(),
    });
    const todoA = await repos.quests.create({
      shortId: 1053,
      projectId,
      title: "Todo A",
      description: "",
      area: "core",
      priority: "medium",
      createdBy: owner.id,
      dependsOn: oldDependency.id,
      history: [],
    });
    const todoB = await repos.quests.create({
      shortId: 1054,
      projectId,
      title: "Todo B",
      description: "",
      area: "core",
      priority: "medium",
      createdBy: owner.id,
      history: [],
    });
    const activeA = await repos.quests.create({
      shortId: 1055,
      projectId,
      title: "In progress A",
      description: "",
      area: "core",
      priority: "medium",
      createdBy: owner.id,
      history: [],
      acceptedAt: new Date(baseMs + 2_000_000_000).toISOString(),
      kanbanColumn: "Review",
    });
    const activeB = await repos.quests.create({
      shortId: 1056,
      projectId,
      title: "In progress B",
      description: "",
      area: "core",
      priority: "medium",
      createdBy: owner.id,
      history: [],
      acceptedAt: new Date(baseMs + 2_000_000_000).toISOString(),
      kanbanColumn: "Review",
    });
    const shelvedQuest = await repos.quests.create({
      shortId: 1057,
      projectId,
      title: "Shelved item",
      description: "",
      area: "core",
      priority: "low",
      createdBy: owner.id,
      history: [],
      shelvedAt: new Date(baseMs + 2_000_000_000).toISOString(),
    });

    return {
      owner,
      projectId,
      oldDependency,
      landingQuest,
      draftQuest,
      todoA,
      todoB,
      activeA,
      activeB,
      shelvedQuest,
    };
  };

  it("bounds getBoard on a project with >1,000 completed quests without tripping db.unbounded-read or response.too-large", async ({
    expect,
  }) => {
    const {
      owner,
      projectId,
      oldDependency,
      landingQuest,
      draftQuest,
      todoA,
      todoB,
      activeA,
      activeB,
      shelvedQuest,
    } = await seedLargeProject();

    violations.clear();

    const board = await kanban.getBoard.fetch(
      { params: { projectId } },
      { user: owner },
    );

    violations.expectNone("db.unbounded-read");
    violations.expectNone("response.too-large");

    const ids = new Set(board.data.quests.map((q) => q.id));
    expect(ids.has(landingQuest.id)).toBe(true);
    expect(ids.has(draftQuest.id)).toBe(true);
    expect(ids.has(todoA.id)).toBe(true);
    expect(ids.has(todoB.id)).toBe(true);
    expect(ids.has(activeA.id)).toBe(true);
    expect(ids.has(activeB.id)).toBe(true);
    expect(ids.has(shelvedQuest.id)).toBe(false);
    // An older completed predecessor referenced by an active todo quest is
    // still returned so the board does not falsely mark todoA as blocked.
    expect(ids.has(oldDependency.id)).toBe(true);

    const completed = board.data.quests.filter(
      (q) => q.metadata.status === "completed",
    );
    expect(completed).toHaveLength(101);
    // Most recent 100 completed quests (shortId 951..1050) plus oldDependency
    // (shortId 2) are present; unreferenced oldest (shortId 1) is clipped.
    const completedShortIds = new Set(completed.map((q) => q.shortId));
    expect(completedShortIds.has(1050)).toBe(true);
    expect(completedShortIds.has(951)).toBe(true);
    expect(completedShortIds.has(2)).toBe(true);
    expect(completedShortIds.has(1)).toBe(false);
  });

  it("scopes columnOf in moveQuestOnBoard to the target lane without tripping db.unbounded-read", async ({
    expect,
  }) => {
    const { owner, todoA, todoB, activeA, activeB } = await seedLargeProject();

    violations.clear();

    await kanban.moveQuestOnBoard.fetch(
      { params: { id: todoB.id }, body: { afterQuestId: todoA.id } },
      { user: owner },
    );
    await kanban.moveQuestOnBoard.fetch(
      { params: { id: activeB.id }, body: { afterQuestId: activeA.id } },
      { user: owner },
    );

    violations.expectNone("db.unbounded-read");

    const movedTodoA = await quests.getQuestById.fetch(
      { params: { id: todoA.id } },
      { user: owner },
    );
    const movedTodoB = await quests.getQuestById.fetch(
      { params: { id: todoB.id } },
      { user: owner },
    );
    expect(movedTodoA.data.boardRank).toBeTruthy();
    expect(movedTodoB.data.boardRank).toBeTruthy();
    expect(movedTodoB.data.boardRank! < movedTodoA.data.boardRank!).toBe(true);

    const movedActiveA = await quests.getQuestById.fetch(
      { params: { id: activeA.id } },
      { user: owner },
    );
    const movedActiveB = await quests.getQuestById.fetch(
      { params: { id: activeB.id } },
      { user: owner },
    );
    expect(movedActiveA.data.boardRank).toBeTruthy();
    expect(movedActiveB.data.boardRank).toBeTruthy();
    expect(movedActiveB.data.boardRank! < movedActiveA.data.boardRank!).toBe(
      true,
    );
  });
});
