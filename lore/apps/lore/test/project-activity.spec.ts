import { ProjectController } from "@lore/core/api";
import { ProjectTools } from "@lore/core/mcp";
import { CoreTestEntities, createTestBot } from "@lore/core/testing";
import { FeedbackController } from "@lore/plan/api";
import { EpicTools, QuestTools, ReleaseTools } from "@lore/plan/mcp";
import { FolioTools } from "@lore/remember/mcp";
import { Alepha } from "alepha";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake } from "alepha/testing/faker";
import { describe, expect, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import { createTestMemberByProjectId } from "./fixtures/entities.ts";

/**
 * `project_activity`: one call for everything that moved, which is what
 * would have prevented the 2026-08-21 missed comment outright.
 *
 * Same identity-injection shim as `quest-tools-comments.spec.ts`, with a
 * second account so "somebody else did this" is a real case rather than a
 * self-comparison.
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

  const questTools = alepha.inject(QuestTools);
  const projectTools = alepha.inject(ProjectTools);
  const epicTools = alepha.inject(EpicTools);
  const releaseTools = alepha.inject(ReleaseTools);
  const folioTools = alepha.inject(FolioTools);
  const projectApi = alepha.inject(ProjectController);
  const feedbackApi = alepha.inject(FeedbackController);
  const users = alepha.inject(UserService);
  const dt = alepha.inject(DateTimeProvider);
  alepha.inject(CoreTestEntities);
  await alepha.start();

  const owner = await users.createUser({ username: "owner" });
  const mate = await users.createUser({ username: "mate" });
  const OWNER = owner.id;
  const MATE = mate.id;

  const asUser = <R>(userId: string, fn: () => R): R =>
    alepha.context.run(() => {
      alepha.store.set(currentUserAtom, { id: userId, roles: ["user"] });
      return fn();
    });

  // mirrors quest-tools-comments.spec.ts's own tool-execute helper
  const call = (tool: any, params: Record<string, unknown>, userId = OWNER) =>
    asUser(userId, () => tool.execute(params));

  const project = await asUser(OWNER, () =>
    projectApi.createProject({
      body: {
        title: "Test",
        capabilities: [
          {
            key: "plan",
            options: { epics: true, releases: true, feedback: true },
          },
          { key: "remember" },
        ],
      },
    }),
  );

  // The second account has to be a member before it can act on the project.
  // Direct repo insert, same as `project-leave.spec.ts`: the standard path
  // is through invitations, which is more plumbing than this needs.
  await createTestMemberByProjectId(alepha, project.id, MATE);

  return {
    alepha,
    questTools,
    projectTools,
    epicTools,
    releaseTools,
    folioTools,
    projectApi,
    feedbackApi,
    project,
    call,
    asUser,
    dt,
    OWNER,
    MATE,
  };
};

/**
 * A timestamp far enough in the past to be a sane window start.
 */
const anHourAgo = (dt: DateTimeProvider) =>
  new Date(dt.nowMillis() - 60 * 60 * 1000).toISOString();

/**
 * One `(type, action)` pair per event, which is what an activity row is
 * identified by now that the feed reads recorded audit rows rather than
 * deriving events from six tables.
 */
const pairs = (res: { events: Array<{ type: string; action: string }> }) =>
  res.events.map((event) => `${event.type}:${event.action}`);

describe("Lore MCP: project_activity", () => {
  it("reports another member's comment and hides your own", async () => {
    const { questTools, projectTools, project, call, dt, MATE } = await setup();

    const quest = await call(questTools.quest_create, {
      project: project.id,
      title: "Wire the pipeline",
      description: "x",
      area: "core",
      priority: "medium",
    });

    const since = anHourAgo(dt);
    await call(questTools.quest_comment_add, { id: quest.id, body: "mine" });
    await call(
      questTools.quest_comment_add,
      { id: quest.id, body: "theirs" },
      MATE,
    );

    const res = await call(projectTools.project_activity, {
      project: project.id,
      since,
    });

    const comments = res.events.filter(
      (event: any) => event.type === "quest" && event.action === "comment",
    );
    expect(comments).toHaveLength(1);
    expect(comments[0].actor).toBe("mate");
    // The link target is the quest, addressed the way its page addresses it.
    expect(comments[0].resourceId).toBe(String(quest.shortId));
  });

  it("includes your own events on request", async () => {
    const { questTools, projectTools, project, call, dt } = await setup();

    const quest = await call(questTools.quest_create, {
      project: project.id,
      title: "Wire the pipeline",
      description: "x",
      area: "core",
      priority: "medium",
    });
    const since = anHourAgo(dt);
    await call(questTools.quest_comment_add, { id: quest.id, body: "mine" });

    const hidden = await call(projectTools.project_activity, {
      project: project.id,
      since,
    });
    expect(pairs(hidden)).not.toContain("quest:comment");

    const shown = await call(projectTools.project_activity, {
      project: project.id,
      since,
      includeOwn: true,
    });
    expect(pairs(shown)).toContain("quest:comment");
  });

  it("counts as own what the same bot did, and leaves its member's and other bots' work in (#Q5920)", async ({
    expect,
  }) => {
    const { alepha, questTools, projectTools, project, call, dt, OWNER } =
      await setup();
    const since = anHourAgo(dt);
    const bot = (handle: string) =>
      createTestBot(alepha, {
        projectId: project.id,
        userId: OWNER,
        bot: handle,
      });
    const quest = (title: string) => ({
      project: project.id,
      title,
      description: "x",
      area: "core",
      priority: "medium" as const,
    });
    const triager = await bot("triager");
    const worker = await bot("worker");
    await call(questTools.quest_create, quest("By hand"));
    await triager.run(() => questTools.quest_create.execute(quest("Triaged")));
    await worker.run(() => questTools.quest_create.execute(quest("Worked")));

    const read = async (reader: (fn: () => any) => any, includeOwn = false) => {
      const res = await reader(() =>
        projectTools.project_activity.execute({
          project: project.id,
          since,
          includeOwn,
        }),
      );
      return res.events
        .filter((it: any) => it.type === "quest")
        .map((it: any) => `${it.description} ${it.bot?.name ?? "nobody"}`)
        .toSorted();
    };
    // Another job of the same bot: own is per bot.
    const later = await bot("triager");
    expect(await read(later.run)).toEqual(["By hand nobody", "Worked Worker"]);
    // The member's own agent, on their key.
    const member = (fn: () => any) =>
      alepha.context.run(() => {
        alepha.store.set(currentUserAtom, { id: OWNER, roles: ["user"] });
        return fn();
      });
    expect(await read(member)).toEqual(["Triaged Triager", "Worked Worker"]);
    expect(await read(member, true)).toHaveLength(3);
  });

  it("takes as many events as the action it calls, and says to page past them (#Q3964)", async ({
    expect,
  }) => {
    const { projectTools, project, call } = await setup();
    const limit = (projectTools.project_activity as any).options.schema.params
      .shape.limit;

    // The action's page cap (`pageQuerySchema.size`) is 100: a tool that
    // advertised 200 was refused by it.
    expect(limit.unwrap().maxValue).toBe(100);
    await expect(
      call(projectTools.project_activity, {
        project: project.id,
        since: "2026-01-01T00:00:00.000Z",
        limit: 100,
      }),
    ).resolves.toMatchObject({ events: expect.any(Array) });
  });

  it("ignores anything older than since", async () => {
    const { questTools, projectTools, project, call, dt, MATE } = await setup();

    await call(
      questTools.quest_create,
      {
        project: project.id,
        title: "Old news",
        description: "x",
        area: "core",
        priority: "medium",
      },
      MATE,
    );

    // Everything above happened before this instant, so nothing may match.
    const since = new Date(dt.nowMillis() + 1000).toISOString();
    const res = await call(projectTools.project_activity, {
      project: project.id,
      since,
    });

    expect(res.events).toHaveLength(0);
    // With nothing to report the cursor stays where it was, so a caller
    // passing it back never skips over events it has not seen.
    expect(res.until).toBe(since);
  });

  it("never reports another project's events", async () => {
    const {
      alepha,
      questTools,
      projectTools,
      projectApi,
      project,
      call,
      asUser,
      dt,
      OWNER,
      MATE,
    } = await setup();

    const other = await asUser(OWNER, () =>
      projectApi.createProject({
        body: {
          title: "Other",
          capabilities: [
            { key: "plan", options: { feedback: true } },
            { key: "remember" },
          ],
        },
      }),
    );
    await createTestMemberByProjectId(alepha, other.id, MATE);

    const since = anHourAgo(dt);
    await call(
      questTools.quest_create,
      {
        project: other.id,
        title: "Belongs elsewhere",
        description: "x",
        area: "core",
        priority: "medium",
      },
      MATE,
    );

    const res = await call(projectTools.project_activity, {
      project: project.id,
      since,
    });

    // The scope is a WHERE on an indexed column pair, so this is structural
    // rather than a filter somebody has to remember to apply. Before the
    // event table existed the equivalent leak was real: the derived feed
    // loaded comments by quest id with no project predicate.
    expect(res.events).toHaveLength(0);
  });

  it("records the quest lifecycle as distinct actions", async ({ expect }) => {
    const { questTools, projectTools, project, call, dt, MATE } = await setup();

    const since = anHourAgo(dt);
    const quest = await call(
      questTools.quest_create,
      {
        project: project.id,
        title: "Ship it",
        description: "x",
        area: "core",
        priority: "medium",
      },
      MATE,
    );
    await call(questTools.quest_accept, { id: quest.id }, MATE);
    await call(questTools.quest_complete, { id: quest.id }, MATE);

    const res = await call(projectTools.project_activity, {
      project: project.id,
      since,
    });

    // Oldest first, so the order below IS the order things happened in.
    expect(pairs(res)).toEqual([
      "quest:create",
      "quest:accept",
      "quest:complete",
    ]);
  });

  it("reports feedback arrivals", async () => {
    const { feedbackApi, projectTools, project, call, asUser, dt, MATE } =
      await setup();

    const since = anHourAgo(dt);
    await asUser(MATE, () =>
      feedbackApi.submitFeedback({
        params: { projectId: project.id },
        body: {
          title: "It broke",
          description: "everywhere",
          type: "bug",
        },
      } as any),
    );

    const res = await call(projectTools.project_activity, {
      project: project.id,
      since,
    });

    expect(pairs(res)).toContain("feedback:create");
  });

  it("hands back a cursor that does not repeat what it already reported", async ({
    expect,
  }) => {
    const { questTools, projectTools, project, call, dt, MATE } = await setup();

    const since = anHourAgo(dt);
    await call(
      questTools.quest_create,
      {
        project: project.id,
        title: "First",
        description: "x",
        area: "core",
        priority: "medium",
      },
      MATE,
    );

    const first = await call(projectTools.project_activity, {
      project: project.id,
      since,
    });
    expect(first.events.length).toBeGreaterThan(0);

    const second = await call(projectTools.project_activity, {
      project: project.id,
      since: first.until,
    });
    // Strictly after the cursor, so the same event is never handed out twice.
    expect(second.events).toHaveLength(0);
  });

  it("carries no folio body on a folio event", async () => {
    const { folioTools, projectTools, project, call, dt, MATE } = await setup();

    const since = anHourAgo(dt);
    await call(
      folioTools.folio_create,
      {
        project: project.id,
        title: "Design notes",
        content: "SECRET-MARKER-DO-NOT-LEAK",
      },
      MATE,
    );

    const res = await call(projectTools.project_activity, {
      project: project.id,
      since,
    });

    expect(pairs(res)).toContain("folio:create");
    // The row carries the TITLE and never the body. A folio can be
    // end-to-end encrypted, and an unencrypted one is still member-gated
    // behind the folio itself; this feed is a wider surface than that.
    expect(JSON.stringify(res.events)).not.toContain("SECRET-MARKER");
  });
});

describe("Project activity table", () => {
  it("scopes an epic activity page to that epic number", async ({ expect }) => {
    const { epicTools, projectApi, project, call, asUser, OWNER } =
      await setup();

    const first = await call(epicTools.epic_create, {
      project: project.id,
      title: "First epic",
      description: "x",
    });
    await call(epicTools.epic_create, {
      project: project.id,
      title: "Second epic",
      description: "x",
    });

    const all = await asUser(OWNER, () =>
      projectApi.getProjectActivity({
        params: { id: project.id },
        query: {},
      }),
    );
    expect(
      all.content
        .filter((row: any) => row.type === "epic")
        .map((row: any) => row.resourceId),
    ).toEqual(["2", "1"]);

    const page = await asUser(OWNER, () =>
      projectApi.getProjectActivity({
        params: { id: project.id },
        query: {
          resourceType: "epic",
          resourceId: String(first.number),
        },
      }),
    );

    expect(page.content).toHaveLength(1);
    expect(page.content[0]).toMatchObject({
      type: "epic",
      action: "create",
      resourceType: "epic",
      resourceId: String(first.number),
      description: "First epic",
    });
  });

  it("pages newest first and filters on the server", async ({ expect }) => {
    const { questTools, projectApi, project, call, asUser, OWNER, MATE } =
      await setup();

    const quest = await call(
      questTools.quest_create,
      {
        project: project.id,
        title: "Filterable",
        description: "x",
        area: "core",
        priority: "medium",
      },
      MATE,
    );
    await call(questTools.quest_accept, { id: quest.id }, MATE);
    await asUser(OWNER, () =>
      projectApi.updateProjectById({
        params: { id: project.id },
        body: { title: "Renamed" },
      }),
    );

    const all = await asUser(OWNER, () =>
      projectApi.getProjectActivity({
        params: { id: project.id },
        query: {},
      }),
    );
    // Newest first without asking, which is the question somebody opening
    // the page is holding.
    expect(all.content[0].type).toBe("project");
    expect(all.content[0].action).toBe("update");

    const byResource = await asUser(OWNER, () =>
      projectApi.getProjectActivity({
        params: { id: project.id },
        query: { type: "quest" },
      }),
    );
    expect(byResource.content.every((row: any) => row.type === "quest")).toBe(
      true,
    );

    const byWho = await asUser(OWNER, () =>
      projectApi.getProjectActivity({
        params: { id: project.id },
        query: { userId: MATE },
      }),
    );
    expect(byWho.content.every((row: any) => row.userId === MATE)).toBe(true);
    expect(byWho.content.length).toBeGreaterThan(0);

    const byAction = await asUser(OWNER, () =>
      projectApi.getProjectActivity({
        params: { id: project.id },
        query: { action: "accept" },
      }),
    );
    expect(pairsOf(byAction.content)).toEqual(["quest:accept"]);
  });

  /**
   * The `createdAt` range filter (#Q2084), which is `z.dateRange()`'s first
   * server consumer and the one that exercises the whole path: a comma-joined
   * query string, `coerceStrings` splitting it on the format literal, the
   * schema validating the pair, and the handler resolving two calendar DAYS
   * into the instant window `AuditService.find` takes.
   */
  describe("the date range filter", () => {
    /**
     * ⚠️ Resolved in UTC, which is a decision rather than an accident: the
     * server is not told the reader's offset, and UTC is what makes a shared
     * link select the same rows for everyone. The end runs to the last
     * millisecond of the day, so a ONE-day range selects that day rather than
     * nothing - which is what an exclusive end would do.
     */
    it("selects a day whose start and end are the same", async ({ expect }) => {
      // `setup()` creates the project without recording an audit against it,
      // so a case that filters activity has to make some first.
      const { questTools, projectApi, project, call, asUser, OWNER, MATE } =
        await setup();
      await call(
        questTools.quest_create,
        {
          project: project.id,
          title: "Somewhere in the window",
          description: "x",
          area: "core",
          priority: "medium",
        },
        MATE,
      );

      // ⚠️ The day is read off a ROW, never off the wall clock. The container
      // owns its own `DateTimeProvider`, so a spec that assumed the process's
      // today would be asserting about a different day than the one the
      // fixtures were stamped with.
      const all = await asUser(OWNER, () =>
        projectApi.getProjectActivity({
          params: { id: project.id },
          query: {},
        }),
      );
      const day = String(all.content[0].createdAt).slice(0, 10);

      const page = await asUser(OWNER, () =>
        projectApi.getProjectActivity({
          params: { id: project.id },
          query: { createdAt: [day, day] },
        }),
      );

      expect(page.content.length).toBeGreaterThan(0);
      for (const row of page.content) {
        expect(String(row.createdAt).slice(0, 10)).toBe(day);
      }
    });

    it("selects nothing for a window that closed before anything happened", async ({
      expect,
    }) => {
      // `setup()` creates the project without recording an audit against it,
      // so a case that filters activity has to make some first.
      const { questTools, projectApi, project, call, asUser, OWNER, MATE } =
        await setup();
      await call(
        questTools.quest_create,
        {
          project: project.id,
          title: "Somewhere in the window",
          description: "x",
          area: "core",
          priority: "medium",
        },
        MATE,
      );

      const page = await asUser(OWNER, () =>
        projectApi.getProjectActivity({
          params: { id: project.id },
          query: { createdAt: ["2020-01-01", "2020-01-02"] },
        }),
      );

      expect(page.content).toHaveLength(0);
    });

    /**
     * ⚠️ The wire shapes are NOT tested here, on purpose. `.fetch` goes over
     * real HTTP and this file's `asUser` shim injects an identity into the
     * container rather than a bearer, so a `.fetch` case fails on
     * authentication and proves nothing about coercion. The boundary itself
     * is `coerceStrings`, and alepha-dev/alepha's
     * `src/core/__tests__/dateRange.spec.ts` covers both shapes a range arrives in: the comma-joined form
     * a hand-written URL sends, and the JSON form `HttpClient.queryParams`
     * produces for any object-valued query param.
     */
    it("refuses a range with one end, rather than filtering by half of it", async ({
      expect,
    }) => {
      const { projectApi, project, asUser, OWNER } = await setup();
      void OWNER;

      await expect(
        asUser(OWNER, () =>
          projectApi.getProjectActivity({
            params: { id: project.id },
            query: { createdAt: ["2026-01-01"] },
          }),
        ),
      ).rejects.toThrow();
    });
  });

  it("resolves the actor to the same display name the quest page shows", async ({
    expect,
  }) => {
    const { questTools, projectApi, project, call, asUser, OWNER, MATE } =
      await setup();

    await call(
      questTools.quest_create,
      {
        project: project.id,
        title: "Named",
        description: "x",
        area: "core",
        priority: "medium",
      },
      MATE,
    );

    const page = await asUser(OWNER, () =>
      projectApi.getProjectActivity({
        params: { id: project.id },
        query: { userId: MATE },
      }),
    );

    expect(page.content[0].actor).toBe("mate");
    // The email snapshot stays on the row for the admin log and must not
    // reach a page every member of the project can open.
    expect(page.content[0]).not.toHaveProperty("userEmail");
  });
});

const pairsOf = (rows: Array<{ type: string; action: string }>) =>
  rows.map((row) => `${row.type}:${row.action}`);
