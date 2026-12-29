import {
  PersonaController,
  RequirementController,
  RequirementCoverageController,
  RunController,
  UseCaseController,
} from "@lore/plan-requirements/api";
import {
  requirements,
  useCaseCriteria,
  useCases,
} from "@lore/plan-requirements/schemas";
import { EpicController, ReleaseController } from "@lore/plan/api";
import { RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

class Repos {
  requirements = $repository(requirements);
  useCases = $repository(useCases);
  criteria = $repository(useCaseCriteria);
}

/**
 * What the Requirements page reads (#E264): the groups with their counts and
 * matrix cells, then the rows of the groups opened, both agreeing with
 * `getRequirements`.
 */
describe("requirement overview and rows", () => {
  let ctx: RequirementsProject;

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  /**
   * Five requirements over two chapters and none: S1 verified by U1 (passed,
   * epic E1, release), S2 by U1 and U2 (never run), S3 and S4 by nothing, S5
   * by a metric.
   */
  const setup = async () => {
    ctx = await requirementsProject({
      probes: [Repos, RuntimeViolationRecorder],
    });
    const as = ctx.as(ctx.owner);
    const params = { projectId: ctx.projectId };
    const api = ctx.alepha.inject(RequirementController);
    const coverage = ctx.alepha.inject(RequirementCoverageController);
    const cases = ctx.alepha.inject(UseCaseController);
    const epics = ctx.alepha.inject(EpicController);

    const lea = (
      await ctx.alepha
        .inject(PersonaController)
        .createPersona.fetch({ params, body: { name: "Léa" } }, as)
    ).data;
    const release = (
      await ctx.alepha
        .inject(ReleaseController)
        .createRelease.fetch({ params, body: { tag: "2.4.0" } }, as)
    ).data;
    const epic = (
      await epics.createEpic.fetch(
        { params, body: { title: "Promotions" } },
        as,
      )
    ).data;
    await epics.updateEpic.fetch(
      { params: { id: epic.id }, body: { releaseId: release.id } },
      as,
    );
    const create = async (body: Record<string, unknown>) =>
      (await api.createRequirement.fetch({ params, body: body as never }, as))
        .data;
    const s1 = await create({
      statement: "The discount is visible before payment",
      chapter: "10. Promotions",
      priority: "must",
    });
    const s2 = await create({
      statement: "A code works once",
      chapter: "10. Promotions",
      priority: "could",
    });
    await create({
      statement: "A webhook never charges twice",
      chapter: "2. Payment",
      priority: "must",
      type: "constraint",
    });
    await create({ statement: "Nothing says where this goes" });
    await create({
      statement: "Checkout paints fast",
      chapter: "2. Payment",
      metric: { kind: "vital", vital: "lcp", threshold: 2500 },
    });
    const addUseCase = async (
      title: string,
      actors: number[],
      verifies: number[],
    ) => {
      const created = (
        await cases.createUseCase.fetch(
          {
            params,
            body: {
              title,
              actors: actors.map((personaId) => ({ personaId })),
              criteria: verifies.map((number) => ({
                text: `verifies #S${number}`,
              })),
            } as never,
          },
          as,
        )
      ).data;
      for (const [index, requirementNumber] of verifies.entries()) {
        await api.linkCriterion.fetch(
          {
            params,
            body: {
              useCaseNumber: created.number,
              criterionKey: created.criteria[index].key,
              requirementNumber,
            },
          },
          as,
        );
      }
      return created;
    };
    const u1 = await addUseCase(
      "Apply a code",
      [lea.id],
      [s1.number, s2.number],
    );
    await addUseCase("Apply it again", [], [s2.number]);
    await cases.linkUseCaseEpic.fetch(
      {
        params: { id: u1.id },
        body: { epicNumber: epic.number, linked: true },
      },
      as,
    );
    await ctx.alepha.inject(RunController).recordUseCaseRun.fetch(
      {
        params,
        body: {
          useCaseNumber: u1.number,
          by: "agent",
          env: "local",
          results: u1.criteria.map((it) => ({ key: it.key, result: "passed" })),
        },
      },
      as,
    );
    return {
      as,
      params,
      epic,
      lea,
      release,
      overview: async (body: Record<string, unknown> = {}) =>
        (
          await api.getRequirementOverview.fetch(
            { params, body: body as never },
            as,
          )
        ).data,
      rows: async (body: Record<string, unknown>) =>
        (
          await api.getRequirementRows.fetch(
            { params, body: body as never },
            as,
          )
        ).data,
      all: async () =>
        (await api.getRequirements.fetch({ params, query: {} }, as)).data,
      gaps: async () =>
        (
          await coverage.getRequirementGapCounts.fetch(
            { params, query: {} },
            as,
          )
        ).data,
      coverage: async () =>
        (await coverage.getRequirementCoverage.fetch({ params, query: {} }, as))
          .data,
    };
  };

  it("counts each chapter, in reading order, with its cells per epic and persona", async ({
    expect,
  }) => {
    const { overview, epic, lea } = await setup();
    const it = await overview();

    expect(it.total).toBe(5);
    expect(it.matching).toBe(5);
    expect(it.statuses).toEqual({
      verified: 1,
      failing: 0,
      in_development: 0,
      covered: 1,
      not_covered: 2,
      no_data: 1,
    });
    expect(it.groups.map((group) => [group.key, group.count])).toEqual([
      ["2. Payment", 2],
      ["10. Promotions", 2],
      ["", 1],
    ]);
    const promotions = it.groups[1];
    expect([promotions.passed, promotions.criteria]).toEqual([2, 3]);
    // Two requirements of the epic, one of them not run through.
    expect(promotions.epics).toEqual([
      { number: epic.number, count: 2, status: "covered" },
    ]);
    expect(promotions.personas).toEqual([
      { number: lea.number, count: 2, status: "covered" },
    ]);
    expect(it.groups[0].epics).toEqual([
      { number: 0, count: 2, status: "not_covered" },
    ]);
    expect(it.epics).toEqual([{ number: epic.number, title: "Promotions" }]);
    expect(it.personas).toEqual([{ number: lea.number, name: "Léa" }]);
    expect(it.readiness).toBeUndefined();
  });

  it("filters on the server, and keeps the counters of the whole project", async ({
    expect,
  }) => {
    const { overview, release } = await setup();
    const keys = async (body: Record<string, unknown>) =>
      (await overview(body)).groups.map((it) => [it.key, it.count]);

    expect(await keys({ search: "webhook" })).toEqual([["2. Payment", 1]]);
    expect(await keys({ search: "#s4" })).toEqual([["", 1]]);
    expect(await keys({ status: ["verified", "covered"] })).toEqual([
      ["10. Promotions", 2],
    ]);
    expect(await keys({ verifiedBy: "metric" })).toEqual([["2. Payment", 1]]);
    expect(await keys({ groupBy: "priority", type: ["functional"] })).toEqual([
      ["must", 1],
      ["should", 2],
      ["could", 1],
    ]);
    const shipped = await overview({ releaseId: release.id });
    expect(shipped.matching).toBe(2);
    expect(shipped.total).toBe(5);
    expect(shipped.readiness?.must).toEqual({ verified: 1, total: 1 });
  });

  it("reads the rows of the groups asked for, agreeing with the whole list", async ({
    expect,
  }) => {
    const { rows, all, epic } = await setup();
    const [promotions, none] = await rows({
      groups: [{ key: "10. Promotions" }, { key: "" }],
    });
    expect(promotions.total).toBe(2);
    expect(none.rows.map((it) => it.number)).toEqual([4]);
    expect(promotions.rows.map((it) => [it.number, it.useCases])).toEqual([
      [1, [{ number: 1, state: "verified" }]],
      [
        2,
        [
          { number: 1, state: "verified" },
          { number: 2, state: "never_run" },
        ],
      ],
    ]);

    const list = await all();
    const [every] = await rows({ groupBy: "none", groups: [{ key: "" }] });
    expect(every.rows.map((it) => [it.number, it.status])).toEqual(
      list.map((it) => [it.number, it.status]),
    );
    expect(every.rows.map((it) => it.targetRelease)).toEqual(
      list.map((it) => it.targetRelease),
    );
    // Compact: nothing a line of the page does not draw.
    expect(every.rows[0]).not.toHaveProperty("description");

    const cell = await rows({
      groups: [
        { key: "10. Promotions", epic: epic.number },
        { key: "2. Payment", epic: epic.number },
        { key: "2. Payment", epic: 0 },
      ],
    });
    expect(cell.map((it) => it.total)).toEqual([2, 0, 2]);
  });

  it("cuts a group at its size and sorts it whole", async ({ expect }) => {
    const { rows } = await setup();
    const numbers = async (sort: string, size = 50) => {
      const [group] = await rows({
        groupBy: "none",
        sort,
        groups: [{ key: "", size }],
      });
      return [group.total, ...group.rows.map((it) => it.number)];
    };
    expect(await numbers("-requirement", 2)).toEqual([5, 5, 4]);
    expect(await numbers("priority")).toEqual([5, 1, 3, 4, 5, 2]);
    expect(await numbers("-priority")).toEqual([5, 2, 4, 5, 1, 3]);
    // No release last, either way.
    expect(await numbers("release")).toEqual([5, 1, 2, 3, 4, 5]);
    expect(await numbers("-release")).toEqual([5, 1, 2, 3, 4, 5]);
    expect(await numbers("status")).toEqual([5, 1, 2, 3, 4, 5]);
  });

  it("counts the gaps as the coverage lists them", async ({ expect }) => {
    const { gaps, coverage } = await setup();
    const lists = (await coverage()).gaps;
    expect(await gaps()).toEqual({
      requirementsNotVerified: lists.requirementsNotVerified.length,
      useCasesWithoutRequirement: lists.useCasesWithoutRequirement.length,
      personasWithoutPassingUseCase: lists.personasWithoutPassingUseCase.length,
      personasWithUnknownRole: lists.personasWithUnknownRole?.length,
      epicsWithoutUseCase: lists.epicsWithoutUseCase.length,
    });
    expect(lists.requirementsNotVerified.map((it) => it.number)).toEqual([
      2, 3, 4, 5,
    ]);
    expect(lists.personasWithoutPassingUseCase).toEqual([]);
  });

  it("stays bounded past 1,000 requirements and 1,000 criteria", async ({
    expect,
  }) => {
    const { overview, rows } = await setup();
    const repos = ctx.alepha.inject(Repos);
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    ctx.alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    const created = await repos.requirements.createMany(
      Array.from({ length: 1_050 }, (_, i) => ({
        projectId: ctx.projectId,
        number: 100 + i,
        statement: `Bulk requirement ${i}`,
        chapter: "7. Bulk",
      })),
    );
    const [useCase] = await repos.useCases.findMany({ limit: 1 });
    await repos.criteria.createMany(
      created.map((it, i) => ({
        useCaseId: useCase.id,
        key: `K${i}`,
        text: "bulk",
        requirementId: it.id,
        position: i + 10,
      })),
    );
    violations.clear();

    const it = await overview();
    expect(it.groups.find((group) => group.key === "7. Bulk")?.count).toBe(
      1_050,
    );
    const [bulk] = await rows({ groups: [{ key: "7. Bulk" }] });
    expect([bulk.total, bulk.rows.length]).toEqual([1_050, 50]);
    violations.expectNone();
  });
});
