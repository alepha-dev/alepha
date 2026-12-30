import { ProjectCapabilityController, ProjectController } from "@lore/core/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreCoreApi } from "../src/api/index.ts";
import { createTestMemberByProjectId } from "../src/testing/index.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };

const userDataSchema = z.object({
  username: z.string(),
  email: z.email(),
});

interface TestContext {
  alepha: Alepha;
  adminUserController: AdminUserController;
  projectController: ProjectController;
  capabilityController: ProjectCapabilityController;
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
  alepha.with(LoreCoreApi);

  await alepha.start();

  return {
    alepha,
    adminUserController: alepha.inject(AdminUserController),
    projectController: alepha.inject(ProjectController),
    capabilityController: alepha.inject(ProjectCapabilityController),
    fakeProvider: alepha.inject(FakeProvider),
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

describe("Project capabilities", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("starts a project with exactly the capabilities it was given", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      {
        body: {
          title: "Test Project",
          capabilities: [
            { key: "plan", options: { releases: true } },
            { key: "remember" },
          ],
        },
      },
      { user },
    );

    expect(created.data.capabilities.map((it) => it.key).sort()).toEqual([
      "plan",
      "remember",
    ]);
    // Options come back complete, defaults filled in, so no client ever has
    // to decide what an absent key means.
    expect(
      created.data.capabilities.find((it) => it.key === "plan")?.options,
    ).toStrictEqual({
      epics: false,
      releases: true,
      estimate: false,
      chrono: false,
      reminder: false,
      cost: false,
      questLog: false,
      feedback: false,
      requirements: false,
      blockFailingMust: false,
    });
  });

  it("falls back to the wizard's own set when the field is absent", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Default Project" } },
      { user },
    );

    // The same shape `features` had: an absent body fell back to
    // `defaultProjectFeatures`. A caller who did not think about the field
    // means "what the wizard would have made", not "a project with no
    // surfaces and nothing on the way in to say so".
    expect(created.data.capabilities.map((it) => it.key).sort()).toEqual([
      "activity",
      "plan",
      "prompts",
      "remember",
      "reports",
    ]);
    // A stored `automations` option (#Q3594) never comes back (#Q3896).
    expect(
      created.data.capabilities.find((it) => it.key === "plan")?.options,
    ).not.toHaveProperty("automations");
  });

  it("creates a project with no capability at all", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Bare Project", capabilities: [] } },
      { user },
    );

    // The modularity test, and the reason an explicit `[]` has to be
    // distinguishable from an absent field. A project with nothing turned on
    // is a legal state, not an error, and every core read still answers.
    expect(created.data.capabilities).toEqual([]);

    const fetched = await ctx.projectController.getProjectById.fetch(
      { params: { id: created.data.id } },
      { user },
    );
    expect(fetched.data.capabilities).toEqual([]);
    expect(fetched.data.title).toBe("Bare Project");
  });

  it("refuses an option key it does not know", async ({ expect }) => {
    const user = await createTestUser(ctx);

    // `features` was `.partial()`, so a typo has been accepted and silently
    // dropped for as long as this endpoint has existed. Closing that is most
    // of the point of a closed enum on the way in.
    await expect(
      ctx.projectController.createProject.fetch(
        {
          body: {
            title: "Typo Project",
            capabilities: [{ key: "ship", options: { trakc: true } }],
          },
        },
        { user },
      ),
      // A 400 naming the key, not the ZodError's 500 (#Q4194).
    ).rejects.toThrow('unknown option "trakc" for ship');
  });

  it("refuses an unknown option on a capability write, naming it (#Q4194)", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Typo Write", capabilities: [{ key: "plan" }] } },
      { user },
    );

    const refused = ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: created.data.id, key: "plan" },
        body: { enabled: true, options: { board: true } },
      },
      { user },
    );

    await expect(refused).rejects.toThrow('unknown option "board" for plan');
    await expect(refused).rejects.toMatchObject({ status: 400 });
  });

  it("turns one on, and answers the whole project back", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Toggle Project", capabilities: [{ key: "plan" }] } },
      { user },
    );

    const updated = await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: created.data.id, key: "ship" },
        body: { enabled: true },
      },
      { user },
    );

    // The full resource, so one round-trip refreshes both project atoms.
    expect(updated.data.title).toBe("Toggle Project");
    expect(updated.data.capabilities.map((it) => it.key).sort()).toEqual([
      "plan",
      "ship",
    ]);
  });

  it("deletes the row when a capability is turned off", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      {
        body: {
          title: "Off Project",
          capabilities: [{ key: "plan" }, { key: "remember" }],
        },
      },
      { user },
    );

    const updated = await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: created.data.id, key: "remember" },
        body: { enabled: false },
      },
      { user },
    );

    // Absence IS disabled. There is no `enabled: false` row for a reader to
    // get the wrong way round.
    expect(updated.data.capabilities.map((it) => it.key)).toEqual(["plan"]);
  });

  it("turns the last one off, and the project still reads", async ({
    expect,
  }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Empty Project", capabilities: [{ key: "plan" }] } },
      { user },
    );

    // No floor in Settings, deliberately: the owner asked for everything-off
    // to work, as the proof that the modularity is real. The wizard keeps its
    // at-least-one rule, because a wizard is asking a question.
    const updated = await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: created.data.id, key: "plan" },
        body: { enabled: false },
      },
      { user },
    );
    expect(updated.data.capabilities).toEqual([]);

    const fetched = await ctx.projectController.getProjectBySlug.fetch(
      { params: { slug: updated.data.slug } },
      { user },
    );
    expect(fetched.data.capabilities).toEqual([]);
  });

  it("replaces options rather than merging them", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      {
        body: {
          title: "Options Project",
          capabilities: [
            { key: "plan", options: { releases: true, epics: true } },
          ],
        },
      },
      { user },
    );

    const updated = await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: created.data.id, key: "plan" },
        body: { enabled: true, options: { releases: true } },
      },
      { user },
    );

    // Sent whole, the rule `kanbanColumnConfig` and `tagColors` already
    // follow: omitting a key is how it is cleared, and a merge cannot say so.
    const work = updated.data.capabilities.find((it) => it.key === "plan");
    expect(work?.options.releases).toBe(true);
    expect(work?.options.epics).toBe(false);
  });

  it("persists a capability across a later read", async ({ expect }) => {
    const user = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Persisted", capabilities: [{ key: "ship" }] } },
      { user },
    );

    await ctx.capabilityController.setCapability.fetch(
      {
        params: { projectId: created.data.id, key: "ship" },
        body: { enabled: true, options: { track: true } },
      },
      { user },
    );

    // Through `getProjectBySlug`, which is the read the whole web app boots
    // from and the one served from a 30s cache.
    const fetched = await ctx.projectController.getProjectBySlug.fetch(
      { params: { slug: created.data.slug } },
      { user },
    );
    const apps = fetched.data.capabilities.find((it) => it.key === "ship");
    expect(apps?.options).toStrictEqual({
      track: true,
      deploy: false,
      uptime: false,
      stacks: false,
    });
  });

  it("refuses a capability write from someone who is not the owner", async ({
    expect,
  }) => {
    const owner = await createTestUser(ctx);
    const stranger = await createTestUser(ctx);
    const created = await ctx.projectController.createProject.fetch(
      { body: { title: "Guarded", capabilities: [{ key: "plan" }] } },
      { user: owner },
    );

    await expect(
      ctx.capabilityController.setCapability.fetch(
        {
          params: { projectId: created.data.id, key: "ship" },
          body: { enabled: true },
        },
        { user: stranger },
      ),
    ).rejects.toThrow();
  });

  describe("listCapabilities (#Q3141)", () => {
    it("lists every registry capability with its options, on or off", async ({
      expect,
    }) => {
      const user = await createTestUser(ctx);
      const created = await ctx.projectController.createProject.fetch(
        { body: { title: "Listed", capabilities: [{ key: "plan" }] } },
        { user },
      );
      await ctx.capabilityController.setCapability.fetch(
        {
          params: { projectId: created.data.id, key: "ship" },
          body: { enabled: true, options: { deploy: true } },
        },
        { user },
      );

      const { items } = (
        await ctx.capabilityController.listCapabilities.fetch(
          { params: { projectId: created.data.id } },
          { user },
        )
      ).data;

      expect(items.map((it) => it.key)).toEqual(
        expect.arrayContaining(["plan", "remember", "ship"]),
      );
      const apps = items.find((it) => it.key === "ship")!;
      expect(apps.enabled).toBe(true);
      expect(apps.options).toEqual(
        expect.arrayContaining([
          { key: "deploy", enabled: true, preselected: false },
          { key: "track", enabled: false, preselected: true },
        ]),
      );
      expect(items.map((it) => it.key)).not.toContain("support");
      expect(items.find((it) => it.key === "remember")!.enabled).toBe(false);
      expect(items.find((it) => it.key === "plan")!.options).toContainEqual({
        key: "feedback",
        enabled: false,
        preselected: false,
      });
    });

    it("lets a member read the list, and refuses their write naming capability:manage", async ({
      expect,
    }) => {
      const owner = await createTestUser(ctx);
      const member = await createTestUser(ctx);
      const created = await ctx.projectController.createProject.fetch(
        { body: { title: "Member list", capabilities: [{ key: "plan" }] } },
        { user: owner },
      );
      await createTestMemberByProjectId(ctx.alepha, created.data.id, member.id);

      const listed = await ctx.capabilityController.listCapabilities.fetch(
        { params: { projectId: created.data.id } },
        { user: member },
      );
      expect(listed.data.items.length).toBeGreaterThan(0);
      await expect(
        ctx.capabilityController.setCapability.fetch(
          {
            params: { projectId: created.data.id, key: "ship" },
            body: { enabled: true },
          },
          { user: member },
        ),
      ).rejects.toThrow(/capability:manage/);
    });

    it("refuses a stranger the list", async ({ expect }) => {
      const owner = await createTestUser(ctx);
      const stranger = await createTestUser(ctx);
      const created = await ctx.projectController.createProject.fetch(
        { body: { title: "Guarded list", capabilities: [{ key: "plan" }] } },
        { user: owner },
      );
      await expect(
        ctx.capabilityController.listCapabilities.fetch(
          { params: { projectId: created.data.id } },
          { user: stranger },
        ),
      ).rejects.toThrow();
    });
  });
});
