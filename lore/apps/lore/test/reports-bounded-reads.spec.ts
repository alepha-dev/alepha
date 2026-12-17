import { ProjectController } from "@lore/core/api";
import { folioLinks } from "@lore/core/schemas";
import { ProjectReportsController } from "@lore/plan/api";
import { epics, quests, releases } from "@lore/plan/schemas";
import { KnowledgeReportsController } from "@lore/remember/api";
import { folioRevisions, folios } from "@lore/remember/schemas";
import { DeliveryReportsController } from "@lore/ship/api";
import { appInstances, artifacts, deployments } from "@lore/ship/schemas";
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
  releases = $repository(releases);
  folios = $repository(folios);
  revisions = $repository(folioRevisions);
  links = $repository(folioLinks);
  instances = $repository(appInstances);
  artifacts = $repository(artifacts);
  deployments = $repository(deployments);
}

/**
 * Regression guard for #Q5489: Backlog, Flow, Planning, Knowledge, and
 * Delivery reports must stay under `db.unbounded-read` (1,000 rows per
 * statement) even when a project holds >1,000 quests, links, revisions,
 * artifacts, and deployments.
 */
describe("reports bounded reads (>1,000 rows, #Q5489)", () => {
  const ROWS = 1050;
  const CHUNK = 250;
  let alepha: Alepha;
  let repos: Repos;
  let violations: RuntimeViolationRecorder;
  let owner: UserAccountToken;
  let projectId: number;

  const insertInChunks = async <T>(
    items: T[],
    write: (batch: T[]) => Promise<unknown>,
  ) => {
    for (let i = 0; i < items.length; i += CHUNK) {
      await write(items.slice(i, i + CHUNK));
    }
  };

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
    violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    await alepha.start();

    const user = await repos.users.create({});
    owner = { id: user.id, roles: ["user"] };
    const project = (
      await alepha
        .inject(ProjectController)
        .createProject.fetch(
          { body: { title: "Scale Project" } },
          { user: owner },
        )
    ).data;
    projectId = project.id;
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("serves Backlog, Flow, Planning, and Delivery reports past 1,000 quests and deployments without db.unbounded-read", async ({
    expect,
  }) => {
    const epic = await repos.epics.create({
      projectId,
      number: 1,
      title: "Big Epic",
      status: "in_progress",
      startedAt: "2026-06-01T00:00:00.000Z",
    });
    const release = await repos.releases.create({
      projectId,
      number: 1,
      tag: "1.0.0",
      title: "1.0.0",
    });
    const instance = await repos.instances.create({
      projectId,
      app: "web",
      env: "production",
    });

    const questRows: Parameters<typeof repos.quests.createMany>[0] = Array.from(
      { length: ROWS },
      (_, i) => ({
        projectId,
        shortId: i + 1,
        title: `Quest ${i + 1}`,
        description: "Body",
        area: "core",
        priority: "medium" as const,
        size: 1 as const,
        epicId: epic.id,
        releaseId: release.id,
        createdBy: owner.id,
        acceptedAt: "2026-06-02T00:00:00.000Z",
        completedAt: "2026-06-03T00:00:00.000Z",
        history: [],
        objectives: [
          { id: 0, title: "Done", completed: true },
          { id: 1, title: "Waived", completed: false, waivedReason: "n/a" },
        ] as Array<{
          id: number;
          title: string;
          completed: boolean;
          waivedReason?: string;
        }>,
      }),
    );
    await insertInChunks(questRows, (batch) => repos.quests.createMany(batch));

    const artifactRows = Array.from({ length: ROWS }, (_, i) => ({
      projectId,
      app: "web",
      tag: `v-${i}`,
      runtime: "bun",
      format: "archive",
      sha256: String(i).padStart(64, "0"),
      commitSha: String(i).padStart(40, "a"),
    }));
    await insertInChunks(artifactRows, (batch) =>
      repos.artifacts.createMany(batch),
    );

    const deploymentRows = Array.from({ length: ROWS }, (_, i) => ({
      projectId,
      instanceId: instance.id,
      app: "web",
      // Deploy v0 -> v1 -> v0 on the first three runs so rollback detection
      // across paged rows is exercised too.
      tag: i === 2 ? "v-0" : `v-${i}`,
      sha256: String(i).padStart(64, "0"),
      status: "succeeded" as const,
      createdAt: `2026-06-${String(1 + Math.floor(i / 60)).padStart(2, "0")}T00:${String(i % 60).padStart(2, "0")}:00.000Z`,
      startedAt: "2026-06-03T01:00:00.000Z",
      finishedAt: "2026-06-03T01:02:00.000Z",
    }));
    await insertInChunks(deploymentRows, (batch) =>
      repos.deployments.createMany(batch),
    );

    const planReports = alepha.inject(ProjectReportsController);
    const deliveryReports = alepha.inject(DeliveryReportsController);

    violations.clear();
    const backlog = (
      await planReports.getReportsBacklog.fetch(
        { params: { id: projectId }, query: {} },
        { user: owner },
      )
    ).data;
    expect(backlog.objectives).toEqual({ completed: ROWS, waived: ROWS });
    violations.expectNone("db.unbounded-read");

    violations.clear();
    const flow = (
      await planReports.getReportsFlow.fetch(
        {
          params: { id: projectId },
          query: {
            from: "2026-06-01T00:00:00.000Z",
            to: "2026-06-30T23:59:59.000Z",
          },
        },
        { user: owner },
      )
    ).data;
    expect(flow.sizes).toEqual([
      expect.objectContaining({ size: 1, quests: ROWS }),
    ]);
    violations.expectNone("db.unbounded-read");

    violations.clear();
    const planning = (
      await planReports.getReportsPlanning.fetch(
        { params: { id: projectId }, query: {} },
        { user: owner },
      )
    ).data;
    expect(planning.epics).toHaveLength(1);
    expect(planning.epics[0]).toMatchObject({ total: ROWS, done: ROWS });
    expect(planning.releases.open).toHaveLength(1);
    expect(planning.releases.open[0]).toMatchObject({
      total: ROWS,
      done: ROWS,
    });
    violations.expectNone("db.unbounded-read");

    violations.clear();
    const delivery = (
      await deliveryReports.getReportsDelivery.fetch(
        {
          params: { id: projectId },
          query: {
            from: "2026-06-01T00:00:00.000Z",
            to: "2026-06-30T23:59:59.000Z",
          },
        },
        { user: owner },
      )
    ).data;
    expect(delivery.apps[0]?.succeeded).toBe(ROWS);
    expect(delivery.rollbacks).toBeGreaterThanOrEqual(1);
    expect(delivery.lead.unmatched).toBe(ROWS);
    violations.expectNone("db.unbounded-read");
  }, 60_000);

  it("serves Knowledge report past 1,000 inbound folio_links and folio_revisions without db.unbounded-read", async ({
    expect,
  }) => {
    const target = await repos.folios.create({
      projectId,
      shortId: 1,
      title: "Hub Folio",
      content: "Hub",
    });

    const linkRows = Array.from({ length: ROWS }, (_, i) => ({
      fromType: "quest" as const,
      fromId: String(i + 1),
      toId: target.id,
    }));
    await insertInChunks(linkRows, (batch) => repos.links.createMany(batch));

    const revisionRows = Array.from({ length: ROWS }, (_, i) => ({
      folioId: target.id,
      at: "2026-06-03T00:00:00.000Z",
      action: "edit" as const,
      contentSnapshot: `v${i}`,
      titleSnapshot: "Hub Folio",
    }));
    await insertInChunks(revisionRows, (batch) =>
      repos.revisions.createMany(batch),
    );

    const knowledgeReports = alepha.inject(KnowledgeReportsController);
    violations.clear();
    const knowledge = (
      await knowledgeReports.getReportsKnowledge.fetch(
        { params: { id: projectId }, query: {} },
        { user: owner },
      )
    ).data;

    expect(knowledge.mostLinked[0]).toMatchObject({
      shortId: 1,
      links: ROWS,
    });
    expect(knowledge.mostRevised[0]).toMatchObject({
      shortId: 1,
      revisions: ROWS,
    });
    violations.expectNone("db.unbounded-read");
  }, 60_000);
});
