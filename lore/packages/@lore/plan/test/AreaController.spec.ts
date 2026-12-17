import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, BadRequestError, ForbiddenError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { AreaService, AreaController } from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import {
  createTestProject,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

interface TestContext {
  alepha: Alepha;
  controller: AreaController;
  service: AreaService;
  repos: WorkTestEntities;
  violations: RuntimeViolationRecorder;
}

/**
 * Pinned, like every other lore spec: the ROOT vitest config — the one CI
 * runs — sets `DATABASE_URL` to a Postgres URL, which this app's SQLite
 * provider rejects outright. A bare `Alepha.create()` passes under
 * `yarn w lore test` and fails under `yarn test`.
 */
const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LorePlanApi);

  // Registered before `start()` — the exact instance later `inject()` calls
  // must hit, so the FK closure `AreaController`'s fixtures reach (projects,
  // users, quests, ...) is known to the schema sync before boot. See the
  // comment on `WorkTestEntities`.
  const repos = alepha.inject(WorkTestEntities);
  const violations = alepha.inject(RuntimeViolationRecorder);

  await alepha.start();

  return {
    alepha,
    controller: alepha.inject(AreaController),
    service: alepha.inject(AreaService),
    repos,
    violations,
  };
};

/**
 * A plain, non-DB-backed token is enough: `$secure`'s `action.run()` path
 * reads `options.user` straight off the object (no DB lookup), and the
 * default "user" role grants every non-`admin:*` permission with
 * `ownership: true` — which is what makes `ProjectSecurityService`'s
 * `assertOwner`/`assertMember` actually compare `project.createdBy` to
 * `user.id` instead of bypassing the check.
 */
const ownerToken = (project: { createdBy: string }): UserAccountToken => ({
  id: project.createdBy,
  roles: ["user"],
});

const strangerToken = (): UserAccountToken => ({
  id: crypto.randomUUID(),
  roles: ["user"],
});

describe("AreaController", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("lists a project's areas with open and total counts", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    await ctx.service.ensureArea(project.id, "alepha/orm");
    await createTestQuest(ctx.alepha, project, {
      area: "alepha/orm",
    });

    const result = await ctx.controller.getAreas(
      { params: { projectId: project.id } },
      { user },
    );

    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("alepha/orm");
    expect(result[0].openQuestCount).toBe(1);
  });

  it("refuses to list areas of a project you are not a member of", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);

    await expect(
      ctx.controller.getAreas(
        { params: { projectId: project.id } },
        { user: strangerToken() },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("refuses to get an area's detail for a non-member", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const area = await ctx.service.ensureArea(project.id, "alepha/orm");

    await expect(
      ctx.controller.getArea(
        { params: { id: area!.id } },
        { user: strangerToken() },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("saves a description", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const area = await ctx.service.ensureArea(project.id, "alepha/orm");

    const updated = await ctx.controller.updateArea(
      {
        params: { id: area!.id },
        body: { description: "Entities, repositories, queries, migrations." },
      },
      { user },
    );

    expect(updated.description).toBe(
      "Entities, repositories, queries, migrations.",
    );
  });

  it("refuses a description write from a non-owner", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const area = await ctx.service.ensureArea(project.id, "alepha/orm");

    await expect(
      ctx.controller.updateArea(
        { params: { id: area!.id }, body: { description: "nope" } },
        { user: strangerToken() },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("reports a plain rename as not merged", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const area = await ctx.service.ensureArea(project.id, "ui");

    const result = await ctx.controller.renameArea(
      { params: { id: area!.id }, body: { name: "@alepha/ui" } },
      { user },
    );

    expect(result.merged).toBe(false);
    // Without a merge, the surviving area IS the one addressed in the
    // path — the detail page must navigate right back to itself.
    expect(result.areaId).toBe(area!.id);
  });

  it("refuses a rename from a non-owner", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const area = await ctx.service.ensureArea(project.id, "ui");

    await expect(
      ctx.controller.renameArea(
        { params: { id: area!.id }, body: { name: "@alepha/ui" } },
        { user: strangerToken() },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("reports a rename onto an existing name as a merge, with the count", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const source = await ctx.service.ensureArea(project.id, "folio");
    const target = await ctx.service.ensureArea(project.id, "Folio");
    await createTestQuest(ctx.alepha, project, {
      area: "folio",
    });

    const result = await ctx.controller.renameArea(
      { params: { id: source!.id }, body: { name: "Folio" } },
      { user },
    );

    expect(result.merged).toBe(true);
    expect(result.movedQuests).toBe(1);
    // After a merge the survivor is the TARGET, not the area addressed
    // in the path — the detail page navigates to `result.areaId`, and a
    // regression here would land it on a deleted row.
    expect(result.areaId).toBe(target!.id);
  });

  it("deletes an area that holds no quest", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const area = await ctx.service.ensureArea(project.id, "deck");

    await ctx.controller.deleteArea({ params: { id: area!.id } }, { user });

    expect(await ctx.service.listWithStats(project.id)).toHaveLength(0);
  });

  it("refuses to delete an area that still holds quests", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const area = await ctx.service.ensureArea(project.id, "alepha/orm");
    await createTestQuest(ctx.alepha, project, {
      area: "alepha/orm",
    });

    await expect(
      ctx.controller.deleteArea({ params: { id: area!.id } }, { user }),
    ).rejects.toThrow(BadRequestError);
    await expect(
      ctx.controller.deleteArea({ params: { id: area!.id } }, { user }),
    ).rejects.toThrow(
      'Area "alepha/orm" still holds 1 quest. Merge it into another area instead.',
    );
  });

  it("refuses to delete an area for a non-owner", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const area = await ctx.service.ensureArea(project.id, "deck");

    await expect(
      ctx.controller.deleteArea(
        { params: { id: area!.id } },
        { user: strangerToken() },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("refuses to bulk-merge areas for a non-owner", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const a = await ctx.service.ensureArea(project.id, "cli");
    const target = await ctx.service.ensureArea(project.id, "alepha/cli");

    await expect(
      ctx.controller.mergeAreas(
        {
          params: { projectId: project.id },
          body: { sourceIds: [a!.id], targetId: target!.id },
        },
        { user: strangerToken() },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("bulk-merges several areas into one", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const a = await ctx.service.ensureArea(project.id, "cli");
    const b = await ctx.service.ensureArea(project.id, "CLI");
    const target = await ctx.service.ensureArea(project.id, "alepha/cli");
    await createTestQuest(ctx.alepha, project, { area: "cli" });
    await createTestQuest(ctx.alepha, project, { area: "CLI" });

    const result = await ctx.controller.mergeAreas(
      {
        params: { projectId: project.id },
        body: { sourceIds: [a!.id, b!.id], targetId: target!.id },
      },
      { user },
    );

    expect(result.movedQuests).toBe(2);
    expect(await ctx.service.listWithStats(project.id)).toHaveLength(1);
  });

  it("computes per-area stats with a grouped aggregate on >1000 quests with no runtime violations, and getArea aggregates one area only (#Q5357)", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const user = ownerToken(project);
    const ormArea = (await ctx.service.ensureArea(project.id, "alepha/orm"))!;
    await ctx.service.ensureArea(project.id, "lore/plan");
    await ctx.service.ensureArea(project.id, "empty");

    const t1 = "2026-01-01T00:00:00.000Z";
    const t2 = "2026-06-15T12:00:00.000Z";
    const t3 = "2026-12-01T18:30:00.000Z";
    const batchSize = 100;
    const totalQuests = 1050;
    let shortId = 1;
    for (let offset = 0; offset < totalQuests; offset += batchSize) {
      const batch = Array.from(
        { length: Math.min(batchSize, totalQuests - offset) },
        (_, i) => {
          const index = offset + i;
          const isOrm = index < 600;
          const completed = index % 3 === 0;
          const shelved = index % 5 === 0 && !completed;
          const createdAt =
            index === 0 || index === 600
              ? t1
              : index === 599 || index === totalQuests - 1
                ? t3
                : t2;
          return {
            projectId: project.id,
            createdBy: project.createdBy,
            shortId: shortId++,
            title: `Quest ${index}`,
            description: "",
            area: isOrm ? "alepha/orm" : "lore/plan",
            priority: "medium" as const,
            tags: [],
            objectives: [],
            history: [],
            createdAt,
            ...(completed ? { completedAt: t2 } : {}),
            ...(shelved ? { shelvedAt: t2 } : {}),
          };
        },
      );
      await ctx.repos.quests.createMany(batch);
    }

    const expectedOpen = (start: number, end: number) => {
      let open = 0;
      for (let i = start; i < end; i++) {
        if (i % 3 !== 0 && i % 5 !== 0) open++;
      }
      return open;
    };

    const rules = ctx.alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;
    ctx.violations.clear();

    const areasList = await rules.runUnit(
      { kind: "request", route: "/api/getAreas/:projectId" },
      () =>
        ctx.controller.getAreas(
          { params: { projectId: project.id } },
          { user },
        ),
    );
    ctx.violations.expectNone();

    expect(areasList.map((a) => a.name)).toEqual([
      "alepha/orm",
      "empty",
      "lore/plan",
    ]);
    const ormStats = areasList.find((a) => a.name === "alepha/orm")!;
    const planStats = areasList.find((a) => a.name === "lore/plan")!;
    const emptyStats = areasList.find((a) => a.name === "empty")!;

    expect(ormStats).toMatchObject({
      questCount: 600,
      openQuestCount: expectedOpen(0, 600),
      firstQuestAt: t1,
      lastQuestAt: t3,
    });
    expect(planStats).toMatchObject({
      questCount: 450,
      openQuestCount: expectedOpen(600, 1050),
      firstQuestAt: t1,
      lastQuestAt: t3,
    });
    expect(emptyStats).toMatchObject({
      questCount: 0,
      openQuestCount: 0,
    });
    expect(emptyStats.firstQuestAt).toBeUndefined();
    expect(emptyStats.lastQuestAt).toBeUndefined();

    // AreaController.getArea / resource aggregates only the requested area.
    const questReads: string[] = [];
    ctx.alepha.events.on("repository:read:before", ({ tableName, query }) => {
      if (tableName === "quests") {
        questReads.push(JSON.stringify(query));
      }
    });
    const detail = await rules.runUnit(
      { kind: "request", route: "/api/areas/:id" },
      () => ctx.controller.getArea({ params: { id: ormArea.id } }, { user }),
    );
    ctx.violations.expectNone();
    expect(detail).toMatchObject({
      id: ormArea.id,
      name: "alepha/orm",
      questCount: 600,
      openQuestCount: expectedOpen(0, 600),
      firstQuestAt: t1,
      lastQuestAt: t3,
    });
    // Every quests read for getArea is scoped to that single area (never a full-project read).
    expect(questReads.length).toBeGreaterThan(0);
    for (const q of questReads) {
      expect(q).toContain("alepha/orm");
    }
  });
});
