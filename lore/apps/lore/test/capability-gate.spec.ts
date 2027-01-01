import {
  CodeBrowserController,
  CodeReadAccess,
  GitRepositoryService,
} from "@lore/build/api";
import {
  ProjectCacheSync,
  ProjectCapabilityController,
  ProjectController,
  ProjectSecurityService,
  QualityController,
  BuildReportController,
} from "@lore/core/api";
import { QuestController } from "@lore/plan/api";
import { QuestTools } from "@lore/plan/mcp";
import { FolioController } from "@lore/remember/api";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm, DatabaseProvider, DbCacheProvider } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import {
  MemoryTopicProvider,
  type SubscribeCallback,
  TopicProvider,
} from "alepha/topic";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

/**
 * The capability gate, from all three sides it is reached from.
 *
 * The refusal is a **400 naming the capability and the fix**, not a 403 and
 * not a 404. A page under a disabled capability does not exist, so the router
 * answers 404; an API call into one is a request the project understands and
 * declines. Both shapes already existed in this tree, and what was missing was
 * writing down which applies where — so this file pins it, because a refusal
 * an agent cannot act on is a refusal it will retry forever.
 *
 * ⚠️ The machine-writer exemption is the case worth the most here. Sigil
 * ingest, artifact push and quality push are accepted whatever the switches
 * say, because a toggle in somebody's project settings must never turn
 * somebody else's build red. They are exempt by construction rather than by an
 * exception in the gate — none of the three goes through `$ownsProject`, each
 * holds its own credential — and construction is exactly the kind of guarantee
 * that quietly stops being true.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaFake);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);

  const projectApi = alepha.inject(ProjectController);
  const questApi = alepha.inject(QuestController);
  const folioApi = alepha.inject(FolioController);
  const qualityApi = alepha.inject(QualityController);
  const questTools = alepha.inject(QuestTools);
  const users = alepha.inject(UserService);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, {
        id: userId,
        roles: ["user"],
      });
      return fn();
    });

  return {
    alepha,
    projectApi,
    questApi,
    folioApi,
    qualityApi,
    questTools,
    owner,
    asUser,
  };
};

describe("the capability gate", () => {
  it("refuses a quest write with a 400 naming the capability and the fix", async ({
    expect,
  }) => {
    const ctx = await setup();
    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({
        body: { title: "NoWork", capabilities: [{ key: "remember" }] },
      }),
    );

    await expect(
      ctx.asUser(ctx.owner.id, () =>
        ctx.questApi.createQuest({
          body: {
            projectId: project.id,
            title: "Should not exist",
            description: "",
            area: "general",
            priority: "medium",
          },
        }),
      ),
    ).rejects.toThrow(/Plan.*Turn it on in Settings/s);

    await ctx.alepha.stop();
  });

  it("lets the same write through once the capability is on", async ({
    expect,
  }) => {
    const ctx = await setup();
    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({
        body: { title: "HasWork", capabilities: [{ key: "plan" }] },
      }),
    );

    const quest = await ctx.asUser(ctx.owner.id, () =>
      ctx.questApi.createQuest({
        body: {
          projectId: project.id,
          title: "Real quest",
          description: "",
          area: "general",
          priority: "medium",
        },
      }),
    );

    expect(quest.title).toBe("Real quest");
    await ctx.alepha.stop();
  });

  it("leaves reads open, because disabling hides and never deletes", async ({
    expect,
  }) => {
    const ctx = await setup();
    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({
        body: { title: "Hidden", capabilities: [{ key: "plan" }] },
      }),
    );
    await ctx.asUser(ctx.owner.id, () =>
      ctx.questApi.createQuest({
        body: {
          projectId: project.id,
          title: "Still here",
          description: "",
          area: "general",
          priority: "medium",
        },
      }),
    );

    // Turn Work off the way Settings does: the row goes, and nothing else.
    const security = ctx.alepha.inject(ProjectSecurityService);
    const row = await security.capabilities.findOne({
      where: { projectId: { eq: project.id }, key: { eq: "plan" } },
    });
    await security.capabilities.deleteById(row!.id);

    const quests = await ctx.asUser(ctx.owner.id, () =>
      ctx.questApi.getQuests({
        params: { projectId: project.id },
        query: {},
      }),
    );

    // The whole "hides, never deletes" rule in one assertion: the read still
    // answers, and it answers with the quest. A project that turns Work back
    // on finds it exactly where it left it.
    expect(quests.content.map((q) => q.title)).toContain("Still here");

    await ctx.alepha.stop();
  });

  it("refuses a folio write on a project without Knowledge", async ({
    expect,
  }) => {
    const ctx = await setup();
    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({
        body: { title: "NoKnowledge", capabilities: [{ key: "plan" }] },
      }),
    );

    await expect(
      ctx.asUser(ctx.owner.id, () =>
        ctx.folioApi.create({
          body: { projectId: project.id, title: "Nope", content: "" },
        }),
      ),
    ).rejects.toThrow(/Remember/);

    await ctx.alepha.stop();
  });

  it("refuses an MCP call into a disabled capability", async ({ expect }) => {
    const ctx = await setup();
    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({
        body: { title: "McpNoWork", capabilities: [{ key: "remember" }] },
      }),
    );

    // The question this case exists to settle: whether a tool calling a
    // controller action IN PROCESS still runs the action's `use:` chain. If it
    // did not, every MCP write would be an unguarded door beside a guarded
    // one, and the tools would each need the gate by hand.
    await expect(
      ctx.asUser(ctx.owner.id, () =>
        ctx.questTools.quest_create.execute({
          project: project.id,
          title: "Should not exist",
          area: "general",
          description: "",
          priority: "medium",
        }),
      ),
    ).rejects.toThrow(/Plan/);

    await ctx.alepha.stop();
  });

  it("accepts a quality push whatever the switches say", async ({ expect }) => {
    const ctx = await setup();
    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({ body: { title: "CiPush" } }),
    );

    // No capabilities at all, Reports off included, and CI still gets its
    // 200. A switch in the UI must never be able to turn someone's build red
    // - the same rule artifact push and sigil ingest already hold. What
    // Reports' `quality` option gates is the tab, the tiles, the event and
    // the permission group, never the push (#E162, #Q4217).
    const pushed = await ctx.asUser(ctx.owner.id, () =>
      ctx.qualityApi.pushQualityRun({
        params: { projectId: project.id },
        body: {
          branch: "main",
          commitSha: "abc1234",
          coverage: {
            lines: 80,
            statements: 80,
            functions: 80,
            branches: 80,
          },
          tests: { total: 10, passed: 10, failed: 0, skipped: 0 },
          durationMs: 1234,
        },
      }),
    );

    expect(pushed).toBeTruthy();
    await ctx.alepha.stop();
  });

  it("accepts a build report whatever the switches say (#Q6817)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({ body: { title: "CiReport" } }),
    );

    const pushed = await ctx.asUser(ctx.owner.id, () =>
      ctx.alepha.inject(BuildReportController).pushBuildReport({
        params: { projectId: project.id },
        body: {
          branch: "main",
          commitSha: "abc1234",
          durationMs: 1234,
          steps: [],
          apps: [],
        },
      }),
    );

    expect(pushed).toBeTruthy();
    await ctx.alepha.stop();
  });

  it("refreshes stale cross-process project_capabilities cache on CodeReadAccess.assertRepositories and GitRepositoryService.assertBuildEnabled (#Q5631)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const security = ctx.alepha.inject(ProjectSecurityService);
    const codeReadAccess = ctx.alepha.inject(CodeReadAccess);
    const gitRepos = ctx.alepha.inject(GitRepositoryService);
    const database = ctx.alepha.inject(DatabaseProvider);

    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({
        body: { title: "StaleBuild", capabilities: [{ key: "remember" }] },
      }),
    );

    // Warm this process's 30s DbCacheProvider with rows lacking "build".
    expect("build" in (await security.capabilitiesOf(project.id))).toBe(false);
    await expect(codeReadAccess.assertRepositories(project.id)).rejects.toThrow(
      /Build is not enabled/,
    );

    // Simulate another replica enabling Build directly in the DB without
    // invalidating this process's in-memory DbCacheProvider.
    await database.execute(
      `INSERT INTO "project_capabilities" ("project_id", "key", "options") VALUES (${project.id}, 'build', '{}')`,
    );

    // Negative check re-reads uncached DB rows, refreshes cache, and passes.
    await expect(
      codeReadAccess.assertRepositories(project.id),
    ).resolves.toBeUndefined();
    await expect(
      gitRepos.assertBuildEnabled(project.id),
    ).resolves.toBeUndefined();
    expect("build" in (await security.capabilitiesOf(project.id))).toBe(true);

    await ctx.alepha.stop();
  });

  it("refreshes stale cross-process project_capabilities cache on ProjectSecurityService.assertCapability (#Q5631)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const security = ctx.alepha.inject(ProjectSecurityService);
    const database = ctx.alepha.inject(DatabaseProvider);

    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({
        body: { title: "StalePlan", capabilities: [{ key: "remember" }] },
      }),
    );

    // Warm the 30s cache without "plan".
    expect("plan" in (await security.capabilitiesOf(project.id))).toBe(false);
    await expect(security.assertCapability(project.id, "plan")).rejects.toThrow(
      /Plan.*Turn it on in Settings/s,
    );

    // Simulate another replica enabling Plan with epics directly in the DB.
    await database.execute(
      `INSERT INTO "project_capabilities" ("project_id", "key", "options") VALUES (${project.id}, 'plan', '{"epics":true}')`,
    );

    await expect(
      security.assertCapability(project.id, "plan", { option: "epics" }),
    ).resolves.toBeUndefined();
    expect((await security.capabilitiesOf(project.id)).plan?.epics).toBe(true);

    await ctx.alepha.stop();
  });

  it("broadcasts project_capabilities DbCacheProvider invalidation across replicas via ProjectCacheSync (#Q5631)", async ({
    expect,
  }) => {
    const sharedSubscriptions: Record<string, SubscribeCallback[]> = {};
    const sharedRetained: Record<string, string> = {};
    class BusTopicProvider extends MemoryTopicProvider {
      protected override readonly subscriptions = sharedSubscriptions;
      protected override readonly retained = sharedRetained;
    }

    const replicaA = Alepha.create({
      env: { LOG_LEVEL: "error" },
    })
      .with(AlephaOrm)
      .with({ provide: TopicProvider, use: BusTopicProvider })
      .with(ProjectCacheSync);
    const replicaB = Alepha.create({
      env: { LOG_LEVEL: "error" },
    })
      .with(AlephaOrm)
      .with({ provide: TopicProvider, use: BusTopicProvider })
      .with(ProjectCacheSync);

    const syncA = replicaA.inject(ProjectCacheSync);
    const cacheB = replicaB.inject(DbCacheProvider);

    await replicaA.start();
    await replicaB.start();

    try {
      await cacheB.set(
        "project_capabilities",
        "project:1",
        [{ key: "plan" }],
        30_000,
      );
      expect(await cacheB.get("project_capabilities", "project:1")).toEqual([
        { key: "plan" },
      ]);

      await syncA.broadcastTableInvalidation("project_capabilities");

      expect(
        await cacheB.get("project_capabilities", "project:1"),
      ).toBeUndefined();
    } finally {
      await replicaA.stop();
      await replicaB.stop();
    }
  });

  it("enabling Build via setCapability immediately grants code:read and lets listGitRepositories succeed without 404 (#Q5631)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const capabilityApi = ctx.alepha.inject(ProjectCapabilityController);
    const codeApi = ctx.alepha.inject(CodeBrowserController);
    const security = ctx.alepha.inject(ProjectSecurityService);

    const project = await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.createProject({
        body: { title: "EnableBuild", capabilities: [{ key: "plan" }] },
      }),
    );

    // Warm the 30s cache before enabling Build.
    expect("build" in (await security.capabilitiesOf(project.id))).toBe(false);

    const updated = await ctx.asUser(ctx.owner.id, () =>
      capabilityApi.setCapability({
        params: { projectId: project.id, key: "build" },
        body: { enabled: true, options: {} },
      }),
    );

    expect(updated.capabilities.some((it) => it.key === "build")).toBe(true);
    expect(updated.permissions).toContain("code:read");

    const repo = await ctx.asUser(ctx.owner.id, () =>
      codeApi.getGitRepository({
        params: { projectId: project.id },
      }),
    );
    expect(repo.repository.slug).toBe(project.slug);

    await ctx.alepha.stop();
  });
});
