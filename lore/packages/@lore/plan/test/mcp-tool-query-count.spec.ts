import { ProjectCapabilityController, ProjectController } from "@lore/core/api";
import { ReadCounter } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm, DatabaseProvider, DbCacheProvider } from "alepha/orm";
import {
  AlephaSecurity,
  ResourceGateMemoProvider,
  currentUserAtom,
} from "alepha/security";
import { AlephaServer, NotFoundError } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import { LorePlanApi, ReleaseController } from "../src/api/index.ts";
import { FeedbackTools, QuestTools } from "../src/mcp/index.ts";
import { LorePlanMcp } from "../src/mcp/index.ts";
import {
  createTestEpic,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * The number this file exists for.
 *
 * Every project-scoped MCP tool starts by turning `project` into a project
 * id, and that resolution used to call `getMyProjects()` - a relational read
 * of the caller plus every project they belong to, mapped through
 * `projectMapper.toResource` - only to hand back the numeric id it was given.
 * On `feedback_list` that was three of the call's five reads, spent before
 * the tool did any of its own work.
 *
 * An MCP call is one operation per HTTP request, so unlike `POST /api/_batch`
 * there is no sibling to amortize that cost against: it is paid in full on
 * every tool call. Nothing else in the pipeline measures it, which is how it
 * survived this long.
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
  alepha.with(LorePlanApi);
  alepha.with(LorePlanMcp);
  alepha.with(ReadCounter);

  const counter = alepha.inject(ReadCounter);
  const feedbackTools = alepha.inject(FeedbackTools);
  const questTools = alepha.inject(QuestTools);
  alepha.inject(WorkTestEntities);
  const projectApi = alepha.inject(ProjectController);
  const users = alepha.inject(UserService);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      // Seeded the way `server:request:before` seeds it. MCP is served over HTTP,
      // so a real tool call always has this Map; a bare `context.run` does
      // not, and without it every gate read happens twice over and the number
      // below would be measuring the harness rather than the call.
      alepha.context.set(
        ResourceGateMemoProvider.KEY,
        new Map<string, Promise<unknown>>(),
      );
      return fn();
    });

  const call = (
    tool: any,
    params: Record<string, unknown>,
    userId = owner.id,
  ) => asUser(userId, () => tool.execute(params));

  // Created through the controller: ownership lives in a membership record,
  // so a bare row is a project nobody owns.
  const project = await asUser(owner.id, () =>
    projectApi.createProject({ body: { title: "Test" } }),
  );

  // Several more, so a resolution that reads the whole list is paying for
  // rows it will discard.
  for (let i = 0; i < 4; i++) {
    await asUser(owner.id, () =>
      projectApi.createProject({ body: { title: `Other ${i}` } }),
    );
  }

  const totalReads = () =>
    [...counter.byTable.values()].reduce((a, b) => a + b, 0);

  // Every statement sent to the database, writes included: `ReadCounter`
  // hears the reads only. Lists them by table.
  const statements: string[] = [];
  const database = alepha.inject(DatabaseProvider) as unknown as {
    measured: (
      fn: () => Promise<unknown>,
      site?: { op: string; table: string; cached?: boolean },
    ) => Promise<unknown>;
  };
  const measured = database.measured.bind(database);
  // Read after it ran, as the rule does: a cache hit is known only then.
  database.measured = async (fn, site) => {
    try {
      return await measured(fn, site);
    } finally {
      if (!site?.cached) statements.push(`${site?.op} ${site?.table}`);
    }
  };

  return {
    alepha,
    statements,
    counter,
    feedbackTools,
    questTools,
    projectApi,
    users,
    owner,
    call,
    project,
    totalReads,
    asUser,
  };
};

describe("MCP tool query count", () => {
  it("resolves a numeric project without reading the caller's whole project list", async () => {
    const ctx = await setup();

    ctx.counter.reset();
    await ctx.call(ctx.feedbackTools.feedback_list, {
      project: ctx.project.id,
    });

    // Six, cold, and each one is doing something: `projects` authorizes the
    // call, `organization_members` carries the caller's rank, `organization_ranks` says what
    // that rank grants, `users` names the reporters, `feedback` is the page,
    // `quests` are the linked quests.
    //
    // ⚠️ It was four before epic #E39, and the two new ones are the epic's
    // stated cost. The creator used to short-circuit on
    // `projects.createdBy === user.id` and never read a membership row at all;
    // `createdBy` is not an authorization input any more, so the join answers
    // instead - and once a rank is known, what it grants has to be looked up.
    //
    // ⚠️ `organization_members` is ONE read across two checks. The resolver above asks the
    // rank module imperatively (it turns a 403 into a 404, which middleware
    // cannot do) and the action's own `$ownsProject` then gates the same
    // request; both reach the row through
    // `ResourceGateMemoProvider.membershipKey`, so the second is a memo hit.
    // Seven here means that shared key was broken, and on MCP a duplicate is
    // paid in full - one operation per HTTP request, no sibling to amortize
    // it against.
    //
    // `projects` and `organization_ranks` are both served from the ORM's keyed
    // cache for 30s, so a second tool call inside that window pays four. This
    // asserts the cold number, which is what a first call after a deploy
    // actually costs.
    expect(ctx.totalReads()).toBeLessThanOrEqual(6);

    await ctx.alepha.stop();
  });

  it("names a quest's epic without reading every epic's description or progress", async () => {
    const ctx = await setup();
    const epic = await createTestEpic(ctx.alepha, ctx.project, {
      description: "x".repeat(10_000),
    });
    const quest = await createTestQuest(ctx.alepha, ctx.project, {
      epicId: epic.id,
    });

    ctx.counter.reset();
    const result = await ctx.call(ctx.questTools.quest_get, { id: quest.id });

    expect(result.epic).toEqual({
      number: epic.number,
      title: epic.title,
      status: "draft",
    });
    // One `quests` read: the gate's row. The comments gate's re-read went
    // with #Q2636, which reads the thread through a service beside the rest.
    // A second would be `getEpics`' progress aggregate over the project's
    // quests, paid to name one epic: `EpicRefService` reads `getEpicRefs`,
    // four columns of `epics` and nothing else (#Q2635).
    expect(ctx.counter.of("quests")).toBe(1);
    expect(ctx.counter.of("epics")).toBe(1);
    // Eight, one more than before #Q2636 and on purpose: the roster is read
    // beside the comments rather than after them, so an empty thread pays a
    // statement it does not need and every thread saves a round trip, which
    // is the dearer of the two on D1. Nine since #E212: the quest's usage
    // entries, read in the same parallel step, so no round trip more.
    // Ten since #Q6321: the open releases, which say whether it waits.
    // Eleven since #Q6343, for the same statements: the roster's read crosses
    // `organization_members`, and a relational read now announces the junction
    // it crosses as well.
    expect(ctx.totalReads()).toBeLessThanOrEqual(11);

    await ctx.alepha.stop();
  });

  it("updates every linked field of a quest and moves it in at most 27 statements", async () => {
    const ctx = await setup();
    const { alepha, project } = ctx;
    const releases = alepha.inject(ReleaseController);
    const release = await ctx.asUser(ctx.project.createdBy, () =>
      releases.createRelease({
        params: { projectId: project.id },
        body: { tag: "1.0.0" },
      }),
    );
    const from = await createTestEpic(alepha, project);
    const to = await createTestEpic(alepha, project, { releaseId: release.id });
    const linked = [];
    for (let i = 0; i < 7; i++) {
      linked.push(await createTestQuest(alepha, project));
    }
    const quest = await createTestQuest(alepha, project, { epicId: from.id });

    ctx.statements.length = 0;
    const result = await ctx.call(ctx.questTools.quest_update, {
      project: project.id,
      shortId: quest.shortId,
      title: "Moved with everything else",
      description: linked.map((it) => `See #Q${it.shortId}.`).join("\n"),
      area: "app/new",
      tags: ["perf"],
      dependsOn_shortId: linked[0].shortId,
      epic_number: to.number,
      release_tag: "1.0.0",
      expectedUpdatedAt: quest.updatedAt,
    });

    // Counted without the cache hits since #Q6615, which lowered the bound
    // from 31 to 27. 43 before #Q6386, 30 with it: the epic's resource was built twice to read its id,
    // the release's tag was found by counting every release's quests, the
    // quest was read once more for its project, and the move wrote the quest
    // twice. One more since #Q6591: the numbers of both epics, by id, for the
    // answer to say where the quest went.
    expect(
      ctx.statements.length,
      ctx.statements.join("\n"),
    ).toBeLessThanOrEqual(27);
    // The rollup and the review counts of an epic nobody asked for.
    expect(ctx.statements.join("\n")).not.toMatch(/epic_review/);

    expect(result).toMatchObject({
      title: "Moved with everything else",
      status: "draft",
    });
    const after = await ctx.call(ctx.questTools.quest_get, { id: quest.id });
    expect(after).toMatchObject({
      epic: { number: to.number },
      area: "app/new",
      tags: ["perf"],
    });
    await alepha.stop();
  });

  it("creates a quest with every link into an epic in at most 29 statements", async () => {
    const ctx = await setup();
    const { alepha, project } = ctx;
    const releases = alepha.inject(ReleaseController);
    const release = await ctx.asUser(ctx.project.createdBy, () =>
      releases.createRelease({
        params: { projectId: project.id },
        body: { tag: "1.0.0" },
      }),
    );
    const epic = await createTestEpic(alepha, project);
    // Through the tool, not `createTestQuest`: that one does not take the
    // project's next number, and the quest created below would reuse it.
    const linked = [];
    for (let i = 0; i < 5; i++) {
      linked.push(
        await ctx.call(ctx.questTools.quest_create, {
          project: project.id,
          title: `Linked ${i}`,
          description: "",
          area: "app",
          priority: "low",
        }),
      );
    }

    ctx.statements.length = 0;
    const created = await ctx.call(ctx.questTools.quest_create, {
      project: project.id,
      title: "Created with everything",
      description: linked.map((it) => `See #Q${it.shortId}.`).join("\n"),
      area: "app",
      priority: "low",
      dependsOn_shortId: linked[0].shortId,
      epic_number: epic.number,
      release_tag: "1.0.0",
      assignee: "owner",
    });
    const statements = [...ctx.statements];

    // 40 before #Q6615: the epic was built twice, once for its status and
    // once for the answer of the attach, and the project, the members and
    // the release were read again.
    expect(statements.length, statements.join("\n")).toBeLessThanOrEqual(29);
    // The rollup and the review counts of an epic nobody asked for.
    expect(statements.join("\n")).not.toMatch(/epic_review/);

    expect(created).toMatchObject({ status: "draft", assignee: "owner" });
    const row = await alepha
      .inject(WorkTestEntities)
      .quests.getById(created.id);
    expect(row).toMatchObject({
      epicId: epic.id,
      releaseId: release.id,
      dependsOn: linked[0].id,
      acceptedBy: ctx.owner.id,
    });
    expect(row.draftAt).toBeDefined();
    await alepha.stop();
  });

  it("lists the feedback targets of a member of 12 more projects with one read of their capabilities (#Q6489)", async () => {
    const ctx = await setup();
    const { alepha } = ctx;
    const capabilities = alepha.inject(ProjectCapabilityController);
    const make = (title: string, feedback: boolean) =>
      ctx.asUser(ctx.owner.id, () =>
        ctx.projectApi.createProject({
          body: {
            title,
            capabilities: [{ key: "plan", options: { feedback } }],
          },
        }),
      );
    for (let i = 0; i < 12; i++) await make(`Open ${i}`, true);
    await make("No feedback", false);
    const bare = await make("No Plan", true);
    await ctx.asUser(ctx.owner.id, () =>
      capabilities.setCapability({
        params: { projectId: bare.id, key: "plan" },
        body: { enabled: false },
      }),
    );
    const archived = await make("Archived", true);
    await ctx.asUser(ctx.owner.id, () =>
      ctx.projectApi.archiveProject({ params: { id: archived.id } }),
    );
    await alepha
      .inject(DbCacheProvider)
      .invalidateTable("project_capabilities");

    ctx.statements.length = 0;
    const { targets } = await ctx.call(ctx.feedbackTools.feedback_targets, {});

    expect(
      ctx.statements.filter((it) => it.endsWith(" project_capabilities")),
      ctx.statements.join("\n"),
    ).toHaveLength(1);
    const titles = targets.map((it: { title: string }) => it.title);
    expect(titles.filter((it: string) => it.startsWith("Open "))).toHaveLength(
      12,
    );
    for (const title of ["No feedback", "No Plan", "Archived"]) {
      expect(titles).not.toContain(title);
    }
    await alepha.stop();
  });

  it("still refuses a project the caller does not belong to", async () => {
    const ctx = await setup();
    const stranger = await ctx.users.createUser({ username: "stranger" });

    // The resolution is the authorization: it is the only thing standing
    // between a non-member and the project's feedback, because a tool calls
    // the controller method directly and never passes through `$ownsProject`.
    //
    // `NotFoundError` and not `ForbiddenError`, asserted rather than left to
    // a bare `toThrow()`: `assertMember` refuses with `ForbiddenError`, which
    // confirms the project exists, and this surface deliberately does not.
    // Making the read cheaper must not widen what a non-member can learn.
    await expect(
      ctx.call(
        ctx.feedbackTools.feedback_list,
        { project: ctx.project.id },
        stranger.id,
      ),
    ).rejects.toThrow(NotFoundError);

    await ctx.alepha.stop();
  });
});
