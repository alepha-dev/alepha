import { SearchController } from "@lore/core/api";
import type { CapabilityKey, Project } from "@lore/core/schemas";
import { personas } from "@lore/plan-requirements/schemas";
import { folioColumns, folioRows } from "@lore/remember/schemas";
import { Alepha, RuntimeRulesProvider } from "alepha";
import { RankService } from "alepha/api/organizations";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm, OrmRuntimeRules } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer, HttpError } from "alepha/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestEpic,
  createTestFolio,
  createTestMember,
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";
import { StatementCounter } from "./fixtures/StatementCounter.ts";

/**
 * Home's search over every project of the caller (#Q6708): no wider than each
 * project's own search, and a cost that does not grow with the projects.
 */
class SearchAllRepositories {
  rows = $repository(folioRows);
  columns = $repository(folioColumns);
  personas = $repository(personas);
}

describe("SearchController.searchAll", () => {
  let alepha: Alepha;
  let search: SearchController;
  let entities: TestEntityRepositories;
  let repos: SearchAllRepositories;
  let counter: StatementCounter;
  let user: UserAccountToken;

  const everything: Array<{
    key: CapabilityKey;
    options?: Record<string, boolean>;
  }> = [
    {
      key: "plan",
      options: {
        epics: true,
        releases: true,
        feedback: true,
        requirements: true,
      },
    },
    { key: "remember" },
  ];

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with({ provide: OrmRuntimeRules, use: StatementCounter });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    entities = alepha.inject(TestEntityRepositories);
    repos = alepha.inject(SearchAllRepositories);
    await alepha.start();
    search = alepha.inject(SearchController);
    counter = alepha.inject(StatementCounter);
    const row = await entities.users.create({});
    user = { id: row.id, roles: ["user"] };
  });

  afterEach(async () => {
    await alepha.stop();
  });

  /**
   * One project of the caller holding something of every kind, all named
   * "amber" and numbered 1.
   */
  const seed = async (
    title: string,
    options: { capabilities?: typeof everything; permissions?: string[] } = {},
  ): Promise<Project> => {
    const project = await createTestProject(alepha, {
      title,
      capabilities: options.capabilities ?? everything,
    });
    if (options.permissions) {
      await alepha.inject(RankService).save(
        project.organizationId!,
        {
          key: "narrow",
          name: "Narrow",
          permissions: ["project:read", ...options.permissions],
        },
        { id: project.createdBy!, roles: ["user"] },
      );
    }
    await createTestMember(alepha, project, user.id, {
      rank: options.permissions ? "narrow" : "owner",
    });
    await createTestQuest(alepha, project, { title: "Amber", shortId: 1 });
    await createTestEpic(alepha, project, { number: 1, title: "Amber epic" });
    await entities.releases.create({
      projectId: project.id,
      number: 1,
      tag: "0.1.0",
      title: "Amber release",
    });
    await entities.feedback.create({
      projectId: project.id,
      shortId: 1,
      title: "Amber report",
      description: "",
      status: "pending",
    });
    await repos.personas.create({
      projectId: project.id,
      number: 1,
      name: "Amber reader",
    });
    await entities.folioDirectories.create({
      projectId: project.id,
      shortId: 1,
      name: "amber drawer",
    });
    await createTestFolio(alepha, project, {
      shortId: 1,
      title: "Resin",
      summary: "What it is made of",
      searchText: "resin amber",
    });
    // A protected folio: its text is not searchable, its number is.
    await createTestFolio(alepha, project, {
      shortId: 2,
      title: "Amber secret",
      protected: true,
      content: "amber ciphertext",
      searchText: "",
    });
    // Deleted: never an answer.
    await createTestFolio(alepha, project, {
      shortId: 3,
      title: "Amber deleted",
      searchText: "amber deleted",
      deletedAt: "2026-12-01T00:00:00.000Z",
    });
    // A table found by one of its rows.
    const table = await createTestFolio(alepha, project, {
      shortId: 4,
      title: "Stock",
      type: "table",
      searchText: "stock",
    });
    const column = await repos.columns.create({
      folioId: table.id,
      name: "Stone",
      lowerName: "stone",
      type: "text",
      position: 1,
    });
    await repos.rows.create({
      folioId: table.id,
      number: 1,
      position: 1,
      cells: { [column.id]: "amber" },
      searchText: "amber",
    });
    return project;
  };

  /**
   * What each project's own search answers, a refusal reading as no hit.
   */
  const oneByOne = async (projects: Project[], q: string) => {
    const answers = [];
    for (const project of projects) {
      const hits = await search.search
        .fetch(
          { params: { projectId: project.id }, query: { q, limit: 5 } },
          { user },
        )
        .then((response) => response.data.hits)
        .catch((error: unknown) => {
          expect((error as HttpError).status).toBe(403);
          return [];
        });
      if (hits.length > 0) answers.push({ projectId: project.id, hits });
    }
    return answers.toSorted((a, b) => a.projectId - b.projectId);
  };

  const atOnce = async (q: string) =>
    (
      await search.searchAll.fetch({ query: { q } }, { user })
    ).data.projects.toSorted((a, b) => a.projectId - b.projectId);

  it("answers what each project's own search answers, gates included", async () => {
    const read = ["quest:read", "folio:read"];
    const projects = [
      await seed("Open"),
      await seed("No quest", { permissions: ["folio:read"] }),
      await seed("No folio", { permissions: ["quest:read"] }),
      await seed("No numbers", { permissions: read }),
      await seed("Epics only", { permissions: [...read, "epic:read"] }),
      await seed("Plan off", { capabilities: [{ key: "remember" }] }),
      await seed("Knowledge off", { capabilities: [{ key: "plan" }] }),
      await seed("All off", { capabilities: [] }),
    ];
    const stranger = await createTestProject(alepha, { title: "Elsewhere" });
    await createTestQuest(alepha, stranger, { title: "Amber", shortId: 1 });

    for (const q of [
      "amber",
      "1",
      "#1",
      "2",
      "#Q1",
      "#F2",
      "#E1",
      "#R1",
      "#P1",
      "#A1",
      "secret",
      "nothing like it",
    ]) {
      expect(await atOnce(q), q).toEqual(await oneByOne(projects, q));
    }

    // The gates did something, on both sides alike.
    const [open, noQuest, noFolio, noNumbers, epicsOnly, planOff] = projects;
    const amber = new Map(
      (await atOnce("amber")).map((it) => [it.projectId, it.hits]),
    );
    expect(amber.has(noQuest.id)).toBe(false);
    expect(amber.has(noFolio.id)).toBe(false);
    expect(amber.has(stranger.id)).toBe(false);
    expect(amber.get(planOff.id)?.map((it) => it.kind)).not.toContain("quest");
    expect(amber.get(open.id)?.map((it) => it.title)).not.toContain(
      "Amber secret",
    );
    const kinds = new Map(
      (await atOnce("#E1")).map((it) => [
        it.projectId,
        it.hits.map((hit) => hit.kind),
      ]),
    );
    expect(kinds.get(open.id)).toEqual(["epic"]);
    expect(kinds.get(epicsOnly.id)).toEqual(["epic"]);
    expect(kinds.has(noNumbers.id)).toBe(false);
    const protectedFolio = (await atOnce("#F2")).find(
      (it) => it.projectId === open.id,
    )?.hits[0];
    expect(protectedFolio).toMatchObject({ kind: "folio", protected: true });
    expect(JSON.stringify(protectedFolio)).not.toContain("ciphertext");
  });

  it("keeps five hits in each project, the best titles first", async () => {
    const crowded = await seed("Crowded");
    const quiet = await seed("Quiet");
    // Stored after more leading matches than the limit: a plain LIMIT would
    // never reach it.
    for (let index = 0; index < 8; index++) {
      await createTestQuest(alepha, crowded, {
        title: `Copal piece ${index}`,
        shortId: 10 + index,
      });
    }
    await createTestQuest(alepha, crowded, { title: "Copal", shortId: 30 });
    await createTestQuest(alepha, quiet, { title: "Some copal", shortId: 10 });

    const found = await atOnce("copal");
    expect(found).toHaveLength(2);
    expect(found[0].projectId).toBe(crowded.id);
    expect(found[0].hits).toHaveLength(5);
    expect(found[0].hits[0].title).toBe("Copal");
    expect(found[1].hits.map((it) => it.title)).toEqual(["Some copal"]);
  });

  it("keeps a folio titled by the query before the ones that only mention it", async () => {
    const project = await seed("Mentions");
    for (let index = 0; index < 8; index++) {
      await createTestFolio(alepha, project, {
        shortId: 10 + index,
        title: `Note ${index}`,
        searchText: "a word on copal",
      });
    }
    await createTestFolio(alepha, project, {
      shortId: 30,
      title: "The copal guide",
      searchText: "the copal guide",
    });
    const [found] = await atOnce("copal");
    expect(found.hits[0].title).toBe("The copal guide");
  });

  it("sends as many statements for 8 projects as for 3", async () => {
    const costOf = async (q: string) => {
      counter.reset();
      await alepha
        .inject(RuntimeRulesProvider)
        .runUnit({ kind: "request", route: ROUTE }, () =>
          search.searchAll.run({ query: { q } }, { user }),
        );
      return counter.shapes(ROUTE);
    };
    const letters = "abcdefgh".split("");
    for (const letter of letters.slice(0, 3)) await seed(`Garden ${letter}`);
    // Once unmeasured: ranks and capabilities are cached for 30 seconds.
    const fewCold = await costOf("amber");
    const few = { text: await costOf("amber"), number: await costOf("1") };
    for (const letter of letters.slice(3)) await seed(`Garden ${letter}`);
    const manyCold = await costOf("amber");
    const many = { text: await costOf("amber"), number: await costOf("1") };

    expect(await atOnce("amber")).toHaveLength(8);
    expect(Object.keys(few.text).length).toBeGreaterThan(5);
    expect(manyCold).toEqual(fewCold);
    expect(many).toEqual(few);
  });

  it("answers nothing for a caller with no project", async () => {
    expect(await atOnce("amber")).toEqual([]);
  });
});

const ROUTE = "GET /search";
