import { ProjectController, ProjectSecurityService } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { organizationMembers as members } from "alepha/api/organizations";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";
import { createTestMemberByProjectId } from "../src/testing/index.ts";

/**
 * Regression guards for the reads that moved onto `$relations`.
 *
 * Each one used to fetch a table, map out ids, and fetch a second table with
 * `inArray`. That shape carried a silent guarantee — `inArray` de-duplicates —
 * which a relation does not. Here that guarantee comes from a unique index
 * instead, so the index is pinned alongside the endpoints that now lean on it.
 */
const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

interface TestContext {
  alepha: Alepha;
  adminUserController: AdminUserController;
  projectController: ProjectController;
  fakeProvider: FakeProvider;
  projectSecurity: ProjectSecurityService;
}

class MemberProbe {
  repository = $repository(members);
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
  alepha.with(LoreCoreApi);

  alepha.inject(MemberProbe);
  await alepha.start();

  return {
    alepha,
    adminUserController: alepha.inject(AdminUserController),
    projectController: alepha.inject(ProjectController),
    fakeProvider: alepha.inject(FakeProvider),
    projectSecurity: alepha.inject(ProjectSecurityService),
  };
};

const createTestUser = async (
  ctx: TestContext,
): Promise<{ id: string; roles: string[] }> => {
  const fakeUser = ctx.fakeProvider.generate(userDataSchema);
  const response = await ctx.adminUserController.createUser.fetch(
    { body: { ...fakeUser, roles: ["user"] } },
    { user: adminUser },
  );
  return { id: response.data.id, roles: response.data.roles };
};

describe("ProjectController reads through relations", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  /**
   * The invariant the `members` and `projects` relations rest on.
   *
   * Both hop through `characters`. If a user could hold two characters in one
   * project, both relations would start returning duplicates — the project
   * twice on the home page, the member twice in the roster — and nothing in
   * the response schemas would catch it. Remove this index and those two
   * endpoints regress silently, so it is pinned here rather than left to the
   * migration that created it.
   */
  it("allows only one membership per user per project", async ({ expect }) => {
    const owner = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "One membership each" } },
      { user: owner },
    );

    const repository = ctx.alepha.inject(MemberProbe).repository;

    // The owner already holds one from project creation.
    const existing = await repository.findMany({
      where: {
        organizationId: {
          eq: await ctx.projectSecurity.organizationIdOf(created.data.id),
        },
      },
    });
    expect(existing).toHaveLength(1);

    await expect(
      repository.create({
        userId: owner.id,
        organizationId: await ctx.projectSecurity.organizationIdOf(
          created.data.id,
        ),
      }),
    ).rejects.toThrow();
  });

  it("getProjectUsers returns every member exactly once with joinedAt", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const member = await createTestUser(ctx);

    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Two members" } },
      { user: owner },
    );

    await createTestMemberByProjectId(ctx.alepha, created.data.id, member.id);

    const response = await ctx.projectController.getProjectUsers.fetch(
      { params: { id: created.data.id }, query: { ranks: true } },
      { user: owner },
    );

    const ids = response.data.map((u) => u.id).sort();
    expect(ids).toEqual([owner.id, member.id].sort());
    for (const user of response.data) {
      expect(user.joinedAt).toBeTypeOf("string");
      expect(Number.isNaN(Date.parse(user.joinedAt!))).toBe(false);
    }
  });

  it("getProjectUsers lists only the creator when nobody else is a member", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Solo" } },
      { user: owner },
    );

    // ⚠️ Every row but the creator's. A project with NO membership rows at all
    // stopped being a reachable state in epic #E39: `projects.createdBy` is no
    // longer an authorization input, so the creator's own row is what admits
    // them, and #Q1927's backfill wrote one for every project that lacked it.
    // Deleting the lot now locks the owner out of their own project, which is
    // the failure that whole quest exists to prevent - so the shape under test
    // is "nobody but the creator".
    const repository = ctx.alepha.inject(MemberProbe).repository;
    const existing = await repository.findMany({
      where: {
        organizationId: {
          eq: await ctx.projectSecurity.organizationIdOf(created.data.id),
        },
      },
    });
    for (const member of existing) {
      if (member.userId !== owner.id) {
        await repository.deleteById(member.id);
      }
    }

    const response = await ctx.projectController.getProjectUsers.fetch(
      { params: { id: created.data.id } },
      { user: owner },
    );

    expect(response.data.map((it: { id: string }) => it.id)).toEqual([
      owner.id,
    ]);
  });

  it("getHomeOverview lists the user's projects, newest first", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);

    const first = await ctx.projectController.createProject.fetch(
      { body: { title: "First" } },
      { user: owner },
    );
    const second = await ctx.projectController.createProject.fetch(
      { body: { title: "Second" } },
      { user: owner },
    );

    const response = await ctx.projectController.getHomeOverview.fetch(
      {},
      { user: owner },
    );

    expect(response.data.totalCount).toBe(2);
    expect(response.data.ownedCount).toBe(2);
    expect(
      response.data.projects.map((c) => c.id).sort((a, b) => a - b),
    ).toEqual([first.data.id, second.data.id].sort((a, b) => a - b));
  });

  it("getHomeOverview shows nothing to a user with no projects", async ({
    expect,
  }) => {
    const stranger = await createTestUser(ctx);

    const response = await ctx.projectController.getHomeOverview.fetch(
      {},
      { user: stranger },
    );

    expect(response.data.projects).toEqual([]);
    expect(response.data.totalCount).toBe(0);
    expect(response.data.ownedCount).toBe(0);
    expect(response.data.canCreate).toBe(true);
  });

  /**
   * A member sees the project they joined, and only that one — the relation
   * hops through their own character, so someone else's project must not
   * come back with it.
   */
  it("getMyProjects shows a member their project and no other", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const member = await createTestUser(ctx);

    const joined = await ctx.projectController.createProject.fetch(
      { body: { title: "Joined" } },
      { user: owner },
    );
    await ctx.projectController.createProject.fetch(
      { body: { title: "Not joined" } },
      { user: owner },
    );

    await createTestMemberByProjectId(ctx.alepha, joined.data.id, member.id);

    const response = await ctx.projectController.getMyProjects.fetch(
      { query: {} },
      { user: member },
    );

    expect(response.data.map((c) => c.title)).toEqual(["Joined"]);
  });
});
