import {
  ProjectController,
  ResourceLinkService,
  ResourceRegistry,
} from "@lore/core/api";
import {
  personas,
  requirements,
  useCases,
} from "@lore/plan-requirements/schemas";
import { EpicController, QuestController } from "@lore/plan/api";
import { epics, feedback, quests, releases } from "@lore/plan/schemas";
import { folios } from "@lore/remember/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers, users } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

class Repos {
  users = $repository(users);
  quests = $repository(quests);
  epics = $repository(epics);
  feedback = $repository(feedback);
  releases = $repository(releases);
  folios = $repository(folios);
  personas = $repository(personas);
  requirements = $repository(requirements);
  useCases = $repository(useCases);
}

/**
 * Regression guard for #Q5561: every ResourceKind.resolveNumbers filters by
 * the requested numbers (with empty-array early return and deduplication) so
 * syncLinks never runs an unbounded project-wide scan (`db.unbounded-read`).
 */
describe("ResourceKind.resolveNumbers bounded reads (#Q5561)", () => {
  let alepha: Alepha;
  let repos: Repos;
  let registry: ResourceRegistry;
  let linkService: ResourceLinkService;
  let violations: RuntimeViolationRecorder;
  let owner: UserAccountToken;
  let projectId: number;
  let otherProjectId: number;

  beforeEach(async () => {
    alepha = Alepha.create({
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
    bootLore(alepha, ["api"]);
    repos = alepha.inject(Repos);
    registry = alepha.inject(ResourceRegistry);
    linkService = alepha.inject(ResourceLinkService);
    violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    await alepha.start();

    const user = await repos.users.create({});
    owner = { id: user.id, roles: ["user"] };
    const projectController = alepha.inject(ProjectController);
    projectId = (
      await projectController.createProject.fetch(
        { body: { title: "Primary Project" } },
        { user: owner },
      )
    ).data.id;
    otherProjectId = (
      await projectController.createProject.fetch(
        { body: { title: "Other Project" } },
        { user: owner },
      )
    ).data.id;
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("filters to only the requested numbers, handles empty arrays, deduplicates, and scopes by project in all 8 ResourceKinds", async ({
    expect,
  }) => {
    const [, q2] = await repos.quests.createMany([
      {
        projectId,
        shortId: 1,
        title: "Q1",
        description: "",
        area: "core",
        priority: "medium",
        size: 1,
        createdBy: owner.id,
        history: [],
        objectives: [],
      },
      {
        projectId,
        shortId: 2,
        title: "Q2",
        description: "",
        area: "core",
        priority: "medium",
        size: 1,
        createdBy: owner.id,
        history: [],
        objectives: [],
      },
      {
        projectId,
        shortId: 3,
        title: "Q3",
        description: "",
        area: "core",
        priority: "medium",
        size: 1,
        createdBy: owner.id,
        history: [],
        objectives: [],
      },
      {
        projectId: otherProjectId,
        shortId: 4,
        title: "Other Q4",
        description: "",
        area: "core",
        priority: "medium",
        size: 1,
        createdBy: owner.id,
        history: [],
        objectives: [],
      },
    ]);

    const [, e2] = await repos.epics.createMany([
      { projectId, number: 1, title: "Epic 1", status: "draft" },
      { projectId, number: 2, title: "Epic 2", status: "draft" },
      {
        projectId: otherProjectId,
        number: 4,
        title: "Other Epic 4",
        status: "draft",
      },
    ]);

    const [, p2] = await repos.feedback.createMany([
      {
        projectId,
        shortId: 1,
        title: "P1",
        description: "",
        status: "pending",
      },
      {
        projectId,
        shortId: 2,
        title: "P2",
        description: "",
        status: "pending",
      },
      {
        projectId: otherProjectId,
        shortId: 4,
        title: "Other P4",
        description: "",
        status: "pending",
      },
    ]);

    const [, r2] = await repos.releases.createMany([
      { projectId, number: 1, tag: "0.1.0", title: "0.1.0" },
      { projectId, number: 2, tag: "0.2.0", title: "0.2.0" },
      { projectId: otherProjectId, number: 4, tag: "0.4.0", title: "0.4.0" },
    ]);

    const [, f2] = await repos.folios.createMany([
      { projectId, shortId: 1, title: "F1", content: "" },
      { projectId, shortId: 2, title: "F2", content: "" },
      { projectId: otherProjectId, shortId: 4, title: "Other F4", content: "" },
    ]);

    const [, a2] = await repos.personas.createMany([
      { projectId, number: 1, name: "Persona 1" },
      { projectId, number: 2, name: "Persona 2" },
      { projectId: otherProjectId, number: 4, name: "Other Persona 4" },
    ]);

    const [, s2] = await repos.requirements.createMany([
      { projectId, number: 1, statement: "Requirement one" },
      { projectId, number: 2, statement: "Requirement two" },
      { projectId: otherProjectId, number: 4, statement: "Other requirement" },
    ]);

    const [, u2] = await repos.useCases.createMany([
      { projectId, number: 1, title: "Use case one" },
      { projectId, number: 2, title: "Use case two" },
      { projectId: otherProjectId, number: 4, title: "Other use case" },
    ]);

    const cases: Array<{ kind: string; expectedId: string }> = [
      { kind: "quest", expectedId: String(q2.id) },
      { kind: "epic", expectedId: String(e2.id) },
      { kind: "feedback", expectedId: String(p2.id) },
      { kind: "release", expectedId: String(r2.id) },
      { kind: "folio", expectedId: f2.id },
      { kind: "persona", expectedId: String(a2.id) },
      { kind: "requirement", expectedId: String(s2.id) },
      { kind: "usecase", expectedId: String(u2.id) },
    ];

    for (const { kind, expectedId } of cases) {
      const resolve = registry.get(kind)?.resolveNumbers;
      expect(resolve).toBeDefined();

      // Empty array returns an empty map without loading project rows.
      const empty = await resolve!(projectId, []);
      expect(empty.size).toBe(0);

      // Only number 2 is returned; row 1 (same project), row 4 (other project),
      // out-of-range int4 / non-positive / fractional values, and 9999 (missing)
      // are excluded without binding invalid Postgres integer parameters.
      const resolved = await resolve!(
        projectId,
        [0, -1, 1.5, 2_147_483_648, 9_999_999_999, 2, 2, 4, 9999],
      );
      expect([...resolved.entries()]).toEqual([[2, expectedId]]);

      // Only out-of-range numbers returns an empty map without querying.
      const onlyInvalid = await resolve!(projectId, [0, -5, 9_999_999_999]);
      expect(onlyInvalid.size).toBe(0);
    }
  });

  it("syncLinks and quest/epic creation pass RuntimeViolationRecorder.expectNone when project exceeds 1,000 quests", async ({
    expect,
  }) => {
    const ROWS = 1050;
    const CHUNK = 250;
    const allQuests = Array.from({ length: ROWS }, (_, i) => ({
      projectId,
      shortId: i + 10,
      title: `Quest ${i + 10}`,
      description: "Body",
      area: "core",
      priority: "medium" as const,
      size: 1 as const,
      createdBy: owner.id,
      history: [],
      objectives: [],
    }));
    const inserted: Array<{ id: number; shortId: number }> = [];
    for (let i = 0; i < allQuests.length; i += CHUNK) {
      const batch = await repos.quests.createMany(
        allQuests.slice(i, i + CHUNK),
      );
      for (const row of batch) {
        inserted.push({ id: row.id, shortId: row.shortId });
      }
    }

    const q1 = inserted[0];
    const q42 = inserted[41];
    violations.clear();

    // Creating an epic mentioning quests triggers syncLinks -> QuestResourceKind.resolveNumbers.
    // Includes an int4-overflowing reference ([[#Q9999999999]]) alongside valid
    // links so Postgres integer binding never rejects the document's sync.
    const epicRes = await alepha.inject(EpicController).createEpic.fetch(
      {
        params: { projectId },
        body: {
          title: "Scale Epic",
          description: `Links [[#Q${q1.shortId}]], [[#Q${q42.shortId}]], [[#Q${q42.shortId}]], [[#Q9999999999]], and [[#Q99999]].`,
        },
      },
      { user: owner },
    );
    expect(epicRes.status).toBe(200);
    violations.expectNone();

    const outbound = await linkService.findOutbound({
      kind: "epic",
      id: epicRes.data.id,
    });
    expect(outbound.map((it) => it.toId).sort()).toEqual(
      [String(q1.id), String(q42.id)].sort(),
    );

    // Creating a quest mentioning another quest also stays completely clean.
    violations.clear();
    const questRes = await alepha.inject(QuestController).createQuest.fetch(
      {
        body: {
          projectId,
          title: "Linking Quest",
          description: `Follows [[#Q${q42.shortId}]] and [[#E${epicRes.data.number}]].`,
          area: "core",
          priority: "medium",
        },
      },
      { user: owner },
    );
    expect(questRes.status).toBe(200);
    violations.expectNone();

    const questOutbound = await linkService.findOutbound({
      kind: "quest",
      id: questRes.data.id,
    });
    expect(
      questOutbound.map((it) => `${it.targetType}:${it.toId}`).sort(),
    ).toEqual([`epic:${epicRes.data.id}`, `quest:${q42.id}`].sort());
  });
});
