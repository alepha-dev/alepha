import { ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, HttpError } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { FolioController } from "../src/api/index.ts";
import { LoreRememberApi } from "../src/api/index.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

interface TestContext {
  alepha: Alepha;
  admin: AdminUserController;
  projects: ProjectController;
  folios: FolioController;
  fake: FakeProvider;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(LoreRememberApi);
  await alepha.start();
  return {
    alepha,
    admin: alepha.inject(AdminUserController),
    projects: alepha.inject(ProjectController),
    folios: alepha.inject(FolioController),
    fake: alepha.inject(FakeProvider),
  };
};

const createUser = async (ctx: TestContext) => {
  const fake = ctx.fake.generate(userDataSchema);
  const response = await ctx.admin.createUser.fetch(
    { body: { ...fake, roles: ["user"] } },
    { user: adminUser },
  );
  return {
    id: response.data.id,
    roles: response.data.roles,
    username: fake.username,
  };
};

describe("FolioController.listProjectActivity", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("returns recent revisions newest-first, includes author username", async ({
    expect,
  }) => {
    const owner = await createUser(ctx);
    const project = await ctx.projects.createProject.fetch(
      { body: { title: "Activity probe" } },
      { user: owner },
    );
    const cid = project.data.id;

    const a = await ctx.folios.create.fetch(
      { body: { projectId: cid, title: "A", content: "" } },
      { user: owner },
    );
    // Edit to push a second revision. Past the coalescing window, or it
    // folds into A's `create` and the feed shows two items, not three.
    await ctx.alepha.inject(DateTimeProvider).travel(2, "hours");
    await ctx.folios.update.fetch(
      { params: { id: a.data.id }, body: { content: "first edit" } },
      { user: owner },
    );
    // Again, so B is strictly newer than A's edit — the feed is ordered by
    // timestamp and a tie makes the assertion order-dependent.
    await ctx.alepha.inject(DateTimeProvider).travel(2, "hours");
    await ctx.folios.create.fetch(
      { body: { projectId: cid, title: "B", content: "" } },
      { user: owner },
    );

    const feed = await ctx.folios.listProjectActivity.fetch(
      { query: { projectId: cid } },
      { user: owner },
    );

    // 3 revisions: A.create, A.edit, B.create — newest first.
    expect(feed.data.items.map((i) => i.action)).toEqual([
      "create",
      "edit",
      "create",
    ]);
    expect(feed.data.items[0].folioTitle).toBe("B");
    expect(feed.data.items[2].folioTitle).toBe("A");
    expect(feed.data.items.every((i) => i.byUsername === owner.username)).toBe(
      true,
    );
  });

  it("honors limit (caps to the most recent N)", async ({ expect }) => {
    const owner = await createUser(ctx);
    const project = await ctx.projects.createProject.fetch(
      { body: { title: "Limit probe" } },
      { user: owner },
    );
    const cid = project.data.id;
    for (let i = 0; i < 5; i++) {
      await ctx.folios.create.fetch(
        { body: { projectId: cid, title: `F${i}`, content: "" } },
        { user: owner },
      );
    }

    const feed = await ctx.folios.listProjectActivity.fetch(
      { query: { projectId: cid, limit: 3 } },
      { user: owner },
    );
    expect(feed.data.items).toHaveLength(3);
    // 3 most-recent creates — F4, F3, F2.
    expect(feed.data.items.map((i) => i.folioTitle)).toEqual([
      "F4",
      "F3",
      "F2",
    ]);
  });

  it("rejects non-members with 403", async ({ expect }) => {
    const owner = await createUser(ctx);
    const stranger = await createUser(ctx);
    const project = await ctx.projects.createProject.fetch(
      { body: { title: "Members only" } },
      { user: owner },
    );
    await ctx.folios.create.fetch(
      { body: { projectId: project.data.id, title: "Hidden", content: "" } },
      { user: owner },
    );
    await expect(
      ctx.folios.listProjectActivity.fetch(
        { query: { projectId: project.data.id } },
        { user: stranger },
      ),
    ).rejects.toThrow(HttpError);
  });

  it("returns empty array when the project has no folios", async ({
    expect,
  }) => {
    const owner = await createUser(ctx);
    const project = await ctx.projects.createProject.fetch(
      { body: { title: "Empty project" } },
      { user: owner },
    );
    const feed = await ctx.folios.listProjectActivity.fetch(
      { query: { projectId: project.data.id } },
      { user: owner },
    );
    expect(feed.data.items).toEqual([]);
  });
});

describe("FolioController.listRecentFolios", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("answers each folio once, the last changed first, with its writer", async ({
    expect,
  }) => {
    const owner = await createUser(ctx);
    const project = await ctx.projects.createProject.fetch(
      { body: { title: "Recent probe" } },
      { user: owner },
    );
    const projectId = project.data.id;
    const time = ctx.alepha.inject(DateTimeProvider);
    const make = async (title: string) => {
      const folio = await ctx.folios.create.fetch(
        { body: { projectId, title, content: "" } },
        { user: owner },
      );
      await time.travel(2, "hours");
      return folio.data;
    };
    const a = await make("A");
    const b = await make("B");
    const c = await make("C");
    await ctx.folios.update.fetch(
      { params: { id: a.id }, body: { content: "edited" } },
      { user: owner },
    );
    await time.travel(2, "hours");
    // A pin moves `updatedAt` and is nobody's edit: B stays where it was.
    await ctx.folios.update.fetch(
      { params: { id: b.id }, body: { pinned: true } },
      { user: owner },
    );

    const recent = await ctx.folios.listRecentFolios.fetch(
      { params: { projectId }, query: { limit: 2 } },
      { user: owner },
    );

    expect(recent.data.map((entry) => entry.folioId)).toEqual([a.id, c.id]);
    expect(recent.data[0].write).toMatchObject({
      userId: owner.id,
      name: owner.username,
    });
    expect(recent.data[0].write.source).toBeUndefined();
  });

  it("refuses a member of nothing", async ({ expect }) => {
    const owner = await createUser(ctx);
    const stranger = await createUser(ctx);
    const project = await ctx.projects.createProject.fetch(
      { body: { title: "Closed" } },
      { user: owner },
    );
    await expect(
      ctx.folios.listRecentFolios.fetch(
        { params: { projectId: project.data.id }, query: {} },
        { user: stranger },
      ),
    ).rejects.toBeInstanceOf(HttpError);
  });
});
