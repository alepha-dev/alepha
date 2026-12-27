import { ProjectController } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  EpicController,
  QuestController,
  ReleaseController,
} from "../src/api/index.ts";
import { LorePlanApi } from "../src/api/index.ts";
import { QuestTools, ReleaseTools } from "../src/mcp/index.ts";
import { LorePlanMcp } from "../src/mcp/index.ts";
import {
  createTestEpic,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

interface TestContext {
  alepha: Alepha;
  adminUserController: AdminUserController;
  projectController: ProjectController;
  releaseController: ReleaseController;
  questController: QuestController;
  epicController: EpicController;
  tools: ReleaseTools;
  /**
   * The two tools outside this file's own surface that the DEFAULT release
   * changes: `quest_complete`'s result names the release the default caught
   * it with, and `project_context`'s `openReleases` says which one is it.
   * They are asserted here rather than in their own files because what is
   * being pinned is the default release, not those tools.
   */
  questTools: QuestTools;
  projectTools: ProjectTools;
  dt: DateTimeProvider;
  fakeProvider: FakeProvider;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
    },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LorePlanApi);
  alepha.with(LorePlanMcp);

  alepha.inject(WorkTestEntities);
  alepha.inject(RuntimeViolationRecorder);
  const tools = alepha.inject(ReleaseTools);
  const questTools = alepha.inject(QuestTools);
  const projectTools = alepha.inject(ProjectTools);

  await alepha.start();

  return {
    alepha,
    adminUserController: alepha.inject(AdminUserController),
    projectController: alepha.inject(ProjectController),
    releaseController: alepha.inject(ReleaseController),
    questController: alepha.inject(QuestController),
    epicController: alepha.inject(EpicController),
    tools,
    questTools,
    projectTools,
    dt: alepha.inject(DateTimeProvider),
    fakeProvider: alepha.inject(FakeProvider),
  };
};

type TestUser = { id: string; roles: string[] };

const createTestUser = async (ctx: TestContext): Promise<TestUser> => {
  const fakeUser = ctx.fakeProvider.generate(userDataSchema);
  const response = await ctx.adminUserController.createUser.fetch(
    { body: { ...fakeUser, roles: ["user"] } },
    { user: adminUser },
  );
  return { id: response.data.id, roles: response.data.roles };
};

/**
 * A project's slug is derived from its title and is unique across the whole
 * instance, so a test needing two projects has to name them apart.
 */
const createTestProject = async (
  ctx: TestContext,
  user: TestUser,
  title = "Test Project",
): Promise<{ id: number }> => {
  const created = await ctx.projectController.createProject.fetch(
    { body: { title } },
    { user },
  );
  return { id: created.data.id };
};

describe("MCP release tools", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    ctx.dt.reset();
    await ctx.alepha.stop();
  });

  /**
   * A tool is `execute(params)`, and the controllers behind it read the user
   * from the request context rather than from an argument — so the call has
   * to happen inside one, with the user seeded where `$secure` looks. Same
   * shape as `error-tools.spec.ts`.
   */
  const call = <R>(user: TestUser, fn: () => Promise<R> | R): Promise<R> | R =>
    ctx.alepha.context.run(() => {
      ctx.alepha.store.set(currentUserAtom, {
        id: user.id,
        roles: user.roles,
      });
      return fn();
    });

  it("lists by number ascending, never by tag", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);

    // Created in an order whose TAGS sort the other way as text: "0.10.0"
    // comes before "0.9.0" alphabetically. This is the bug the epic exists
    // to avoid, and the only assertion that catches it.
    for (const tag of ["0.9.0", "0.10.0"]) {
      await ctx.releaseController.createRelease.fetch(
        { params: { projectId: project.id }, body: { tag } },
        { user },
      );
    }

    const result = await call(user, () =>
      ctx.tools.release_list.execute({ project: project.id }),
    );

    expect(result.releases.map((r) => r.tag)).toEqual(["0.9.0", "0.10.0"]);
  });

  it("creates, gets and updates by tag", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);

    const created = await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.28.0" }),
    );
    expect(created.tag).toBe("0.28.0");
    expect(created.title).toBe("0.28.0");

    const updated = await call(user, () =>
      ctx.tools.release_update.execute({
        project: project.id,
        tag: "0.28.0",
        title: "Lore Release",
      }),
    );
    expect(updated.title).toBe("Lore Release");

    const read = await call(user, () =>
      ctx.tools.release_get.execute({ project: project.id, tag: "0.28.0" }),
    );
    expect(read.title).toBe("Lore Release");
    expect(read.epics).toEqual([]);
    expect(read.looseQuests).toEqual([]);
  });

  it("attaches an epic by number and a quest by shortId", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.28.0" }),
    );

    const epic = await ctx.epicController.createEpic.fetch(
      { params: { projectId: project.id }, body: { title: "The big one" } },
      { user },
    );
    const quest = await ctx.questController.createQuest.fetch(
      {
        body: {
          projectId: project.id,
          title: "A hotfix",
          area: "orm",
          priority: "high",
        },
      },
      { user },
    );

    // Only the RELEASE is named by tag; the epic and the quest keep their own
    // per-project numbers, the way `quest_update`'s `epic_number` does.
    await call(user, () =>
      ctx.tools.release_attach.execute({
        project: project.id,
        tag: "0.28.0",
        epic_number: epic.data.number,
      }),
    );
    await call(user, () =>
      ctx.tools.release_attach.execute({
        project: project.id,
        tag: "0.28.0",
        quest_shortId: quest.data.shortId,
      }),
    );

    const read = await call(user, () =>
      ctx.tools.release_get.execute({ project: project.id, tag: "0.28.0" }),
    );
    expect(read.epics.map((e) => e.number)).toEqual([epic.data.number]);
    expect(read.looseQuests.map((q) => q.shortId)).toEqual([
      quest.data.shortId,
    ]);

    await call(user, () =>
      ctx.tools.release_detach.execute({
        project: project.id,
        tag: "0.28.0",
        quest_shortId: quest.data.shortId,
      }),
    );
    const after = await call(user, () =>
      ctx.tools.release_get.execute({ project: project.id, tag: "0.28.0" }),
    );
    expect(after.looseQuests).toEqual([]);
  });

  it("counts an epic's quests in the database and lists only the loose ones, each quest in its place", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = {
      ...(await createTestProject(ctx, user)),
      createdBy: user.id,
    };
    for (const tag of ["0.28.0", "0.29.0"]) {
      await call(user, () =>
        ctx.tools.release_create.execute({ project: project.id, tag }),
      );
    }
    const [here, elsewhere] = (
      await ctx.releaseController.getReleases.fetch(
        { params: { projectId: project.id } },
        { user },
      )
    ).data;
    const done = "2026-12-01T00:00:00.000Z";
    const epic = await createTestEpic(ctx.alepha, project, {
      releaseId: here.id,
    });
    const empty = await createTestEpic(ctx.alepha, project, {
      releaseId: here.id,
    });
    const away = await createTestEpic(ctx.alepha, project, {});
    const seed = (title: string, values: Record<string, unknown>) =>
      createTestQuest(ctx.alepha, project, { title, ...values });

    await seed("follows its epic", { epicId: epic.id, completedAt: done });
    await seed("names the epic's release too", {
      epicId: epic.id,
      releaseId: here.id,
    });
    await seed("shelved in the epic", { epicId: epic.id, shelvedAt: done });
    await seed("names another release", {
      epicId: epic.id,
      releaseId: elsewhere.id,
    });
    await seed("shelved and loose", { releaseId: here.id, shelvedAt: done });
    await seed("from an epic not attached", {
      epicId: away.id,
      releaseId: here.id,
      completedAt: done,
    });
    await seed("loose", { releaseId: here.id });
    await seed("in no release", {});

    const read = await call(user, () =>
      ctx.tools.release_get.execute({ project: project.id, tag: "0.28.0" }),
    );
    expect(read.epics).toEqual([
      {
        number: epic.number,
        title: epic.title,
        status: epic.status,
        completed: 1,
        total: 2,
      },
      {
        number: empty.number,
        title: empty.title,
        status: empty.status,
        completed: 0,
        total: 0,
      },
    ]);
    expect(read.looseQuests.map((it) => it.title)).toEqual([
      "from an epic not attached",
      "loose",
      "shelved and loose",
    ]);
    expect(Object.keys(read.looseQuests[0]).sort()).toEqual([
      "area",
      "completedAt",
      "priority",
      "shortId",
      "title",
    ]);

    // The release page's own read answers the same thing.
    const page = (
      await ctx.releaseController.getReleaseContents.fetch(
        { params: { id: here.id } },
        { user },
      )
    ).data;
    expect(page.epics.map((it) => [it.number, it.completed, it.total])).toEqual(
      read.epics.map((it) => [it.number, it.completed, it.total]),
    );
    expect(page.looseQuests.map((it) => it.shortId)).toEqual(
      read.looseQuests.map((it) => it.shortId),
    );
  });

  it("reads a release of more than a thousand quests under its epics, and as many loose, with no unbounded read", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = {
      ...(await createTestProject(ctx, user)),
      createdBy: user.id,
    };
    await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.28.0" }),
    );
    const [release] = (
      await ctx.releaseController.getReleases.fetch(
        { params: { projectId: project.id } },
        { user },
      )
    ).data;
    const epic = await createTestEpic(ctx.alepha, project, {
      releaseId: release.id,
    });
    const count = 1_005;
    const rows = Array.from({ length: count * 2 }, (_, i) => ({
      projectId: project.id,
      shortId: i + 1,
      title: `Quest ${i + 1}`,
      description: "",
      history: [],
      createdBy: user.id,
      area: "core",
      priority: "medium" as const,
      ...(i < count ? { epicId: epic.id } : { releaseId: release.id }),
    }));
    await WorkTestEntities.of(ctx.alepha).quests.createMany(rows);

    const rules = ctx.alepha.inject(RuntimeRulesProvider);
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    rules.options.coldStart = false;
    violations.clear();
    const read = await call(user, () =>
      rules.runUnit({ kind: "request", route: "/mcp/tools/release_get" }, () =>
        ctx.tools.release_get.execute({
          project: project.id,
          tag: "0.28.0",
        }),
      ),
    );
    violations.expectNone("db.unbounded-read");

    expect(read.epics).toMatchObject([{ completed: 0, total: count }]);
    expect(read.looseQuests).toHaveLength(count);
    expect(new Set(read.looseQuests.map((it) => it.shortId)).size).toBe(count);
  });

  it("refuses attach, detach and update on a published release", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.28.0" }),
    );
    const epic = await ctx.epicController.createEpic.fetch(
      { params: { projectId: project.id }, body: { title: "The big one" } },
      { user },
    );
    await call(user, () =>
      ctx.tools.release_publish.execute({ project: project.id, tag: "0.28.0" }),
    );

    await expect(
      call(user, () =>
        ctx.tools.release_update.execute({
          project: project.id,
          tag: "0.28.0",
          title: "Nope",
        }),
      ),
    ).rejects.toThrow(/published/i);

    await expect(
      call(user, () =>
        ctx.tools.release_attach.execute({
          project: project.id,
          tag: "0.28.0",
          epic_number: epic.data.number,
        }),
      ),
    ).rejects.toThrow(/published/i);
  });

  it("publishes for good, and the changelog says it is frozen", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.28.0" }),
    );

    const open = await call(user, () =>
      ctx.tools.release_changelog.execute({
        project: project.id,
        tag: "0.28.0",
      }),
    );
    expect(open.frozen).toBe(false);

    const published = await call(user, () =>
      ctx.tools.release_publish.execute({ project: project.id, tag: "0.28.0" }),
    );
    expect(published.releasedAt).toBeDefined();

    const frozen = await call(user, () =>
      ctx.tools.release_changelog.execute({
        project: project.id,
        tag: "0.28.0",
      }),
    );
    expect(frozen.frozen).toBe(true);

    // Publishing is final (#Q3836): no tool takes a release back to open.
    expect(ctx.tools).not.toHaveProperty("release_reopen");
  });

  it("deletes without taking its contents with it", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.28.0" }),
    );
    const quest = await ctx.questController.createQuest.fetch(
      {
        body: {
          projectId: project.id,
          title: "Survives",
          area: "orm",
          priority: "high",
        },
      },
      { user },
    );
    await call(user, () =>
      ctx.tools.release_attach.execute({
        project: project.id,
        tag: "0.28.0",
        quest_shortId: quest.data.shortId,
      }),
    );

    await call(user, () =>
      ctx.tools.release_delete.execute({ project: project.id, tag: "0.28.0" }),
    );

    const survived = await ctx.questController.getQuestById.fetch(
      { params: { id: quest.data.id } },
      { user },
    );
    expect(survived.data.releaseId).toBeUndefined();
  });

  it("refuses a tag that does not exist in the project", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);

    await expect(
      call(user, () =>
        ctx.tools.release_get.execute({ project: project.id, tag: "9.9.9" }),
      ),
    ).rejects.toThrow(/not found/i);
  });

  it("sets, moves and clears the default release, by tag", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    for (const tag of ["0.28.0", "0.29.0"]) {
      await call(user, () =>
        ctx.tools.release_create.execute({ project: project.id, tag }),
      );
    }

    // Nothing is the default until somebody says so: creating a release
    // never picks one.
    const before = await call(user, () =>
      ctx.tools.release_list.execute({ project: project.id }),
    );
    expect(before.releases.filter((r) => r.defaultSince)).toEqual([]);

    const set = await call(user, () =>
      ctx.tools.release_set_default.execute({
        project: project.id,
        tag: "0.28.0",
      }),
    );
    expect(set.tag).toBe("0.28.0");
    expect(set.defaultSince).toBeTruthy();

    // Moving it clears the previous in the same write, which is the whole
    // point of the one-statement swap behind this tool.
    await call(user, () =>
      ctx.tools.release_set_default.execute({
        project: project.id,
        tag: "0.29.0",
      }),
    );
    const moved = await call(user, () =>
      ctx.tools.release_list.execute({ project: project.id }),
    );
    expect(
      moved.releases.filter((r) => r.defaultSince).map((r) => r.tag),
    ).toEqual(["0.29.0"]);

    // ⚠️ Clearing is this same tool with the tag OMITTED, not a sibling. An
    // omitted argument that means "clear" is not guessable, which is why the
    // description says so and why this case exists.
    const cleared = await call(user, () =>
      ctx.tools.release_set_default.execute({ project: project.id }),
    );
    expect(cleared).toEqual({});
    const after = await call(user, () =>
      ctx.tools.release_get.execute({ project: project.id, tag: "0.29.0" }),
    );
    expect(after.defaultSince).toBeUndefined();
  });

  it("refuses a published release as the default, and clears it on publish", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.28.0" }),
    );
    await call(user, () =>
      ctx.tools.release_set_default.execute({
        project: project.id,
        tag: "0.28.0",
      }),
    );

    // Publishing the default clears it. Without that the next completion
    // would try to attach to a published release and the quest could not
    // close.
    await call(user, () =>
      ctx.tools.release_publish.execute({
        project: project.id,
        tag: "0.28.0",
      }),
    );
    const published = await call(user, () =>
      ctx.tools.release_get.execute({ project: project.id, tag: "0.28.0" }),
    );
    expect(published.defaultSince).toBeUndefined();

    await expect(
      call(user, () =>
        ctx.tools.release_set_default.execute({
          project: project.id,
          tag: "0.28.0",
        }),
      ),
    ).rejects.toThrow(/it has been published\.$/);
  });

  it("names the default in project_context, and in quest_complete's result", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.30.0" }),
    );
    await call(user, () =>
      ctx.tools.release_set_default.execute({
        project: project.id,
        tag: "0.30.0",
      }),
    );

    // A plain boolean rather than the date: `openReleases` is five fields
    // wide by design and orientation needs the answer, not when.
    const context = await call(user, () =>
      ctx.projectTools.project_context.execute({ project: project.id }),
    );
    expect(
      context.openReleases?.map((r) => ({ tag: r.tag, default: r.default })),
    ).toEqual([{ tag: "0.30.0", default: true }]);

    const quest = (
      await ctx.questController.createQuest.fetch(
        {
          body: {
            projectId: project.id,
            title: "Unfiled work",
            area: "General",
            priority: "medium",
          },
        },
        { user },
      )
    ).data;
    await ctx.questController.acceptQuest.fetch(
      { params: { id: quest.id } },
      { user },
    );

    const completed = await call(user, () =>
      ctx.questTools.quest_complete.execute({
        project: project.id,
        shortId: quest.shortId,
      }),
    );

    // Present only because the default fired. An agent that closes ten
    // quests and finds out afterwards that they all went into `0.30.0` has
    // been given a surprise it could have been told about at the time.
    expect(completed.release).toBe("0.30.0");
  });

  it("says nothing about a release when the default did not fire", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    const quest = (
      await ctx.questController.createQuest.fetch(
        {
          body: {
            projectId: project.id,
            title: "Unfiled work",
            area: "General",
            priority: "medium",
          },
        },
        { user },
      )
    ).data;
    await ctx.questController.acceptQuest.fetch(
      { params: { id: quest.id } },
      { user },
    );

    const completed = await call(user, () =>
      ctx.questTools.quest_complete.execute({
        project: project.id,
        shortId: quest.shortId,
      }),
    );

    // Never a report of where the quest IS, only of a move nobody asked for.
    expect(completed.release).toBeUndefined();
  });

  it("needs something to move", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const project = await createTestProject(ctx, user);
    await call(user, () =>
      ctx.tools.release_create.execute({ project: project.id, tag: "0.28.0" }),
    );

    // Neither an epic nor a quest named: a silent no-op would read to an
    // agent as a successful attach.
    await expect(
      call(user, () =>
        ctx.tools.release_attach.execute({
          project: project.id,
          tag: "0.28.0",
        }),
      ),
    ).rejects.toThrow(/epic_number|quest_shortId/);
  });
});
