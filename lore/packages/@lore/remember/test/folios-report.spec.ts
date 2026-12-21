import { Alepha, z } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { $repository, AlephaOrm, DatabaseProvider, sql } from "alepha/orm";
import { CronProvider } from "alepha/scheduler";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { folioRevisions } from "../src/api/entities/folioRevisions.ts";
import { LoreRememberApi } from "../src/api/index.ts";
import { ProjectFoliosReportService } from "../src/api/services/ProjectFoliosReportService.ts";
import {
  createTestFolio,
  createTestProject,
  KnowledgeTestEntities,
} from "../src/testing/index.ts";

/**
 * `alepha test --dialect postgres` moves this suite onto Postgres.
 */
const onPostgres = process.env.DATABASE_TEST_DIALECT === "postgres";

class Revisions {
  public readonly rows = $repository(folioRevisions);
}

/**
 * The Folios tab's report (#Q5980).
 */
describe("ProjectFoliosReportService", () => {
  const day = 86_400_000;
  let alepha: Alepha;
  let repos: KnowledgeTestEntities;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreRememberApi);
    repos = alepha.inject(KnowledgeTestEntities);
    alepha.inject(Revisions);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const service = () => alepha.inject(ProjectFoliosReportService);

  it("puts a stale pinned folio first, and reads no period into staleness", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    await createTestFolio(alepha, project, { title: "Older" });
    await createTestFolio(alepha, project, { title: "Pinned", pinned: true });
    const fresh = await createTestFolio(alepha, project, { title: "Fresh" });
    // `travel()` fires every cron in the container on the way, and core's
    // host offline sweep runs each minute: 120 days was 172,800 firings,
    // past 60 s under coverage (#Q5133). The test reads the report, not
    // what any cron does, so they stop first.
    const cron = alepha.inject(CronProvider);
    for (const job of cron.getCronJobs()) cron.abort(job);
    // Travelled rather than patched: every update stamps `updatedAt` itself.
    await alepha.inject(DateTimeProvider).travel(120 * day);
    await repos.folios.updateById(fresh.id, { summary: "Touched" });

    const report = await service().report(project.id, { staleDays: 90 });

    expect(report.tidy.stale.map((row) => row.title)).toEqual([
      "Pinned",
      "Older",
    ]);
    expect(report.stale).toEqual({ count: 2, days: 90 });
    expect(report.total).toBe(3);
  });

  it("lists a folio as linked from nowhere until something links to it", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const linked = await createTestFolio(alepha, project, {
      title: "Linked",
    });
    const orphan = await createTestFolio(alepha, project, {
      title: "Orphan",
    });
    await repos.folioLinks.create({
      fromType: "folio",
      fromId: orphan.id,
      toId: linked.id,
    });

    const report = await service().report(project.id, {});

    expect(report.tidy.unlinked.map((row) => row.title)).toEqual(["Orphan"]);
    expect(report.unlinked).toBe(1);
    expect(report.linked[0]).toMatchObject({ title: "Linked", links: 1 });
  });

  it("counts what the period wrote, a first version as a creation", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const folio = await createTestFolio(alepha, project, { title: "One" });
    const revision = (at: string, action: "create" | "edit") =>
      alepha.inject(Revisions).rows.create({
        folioId: folio.id,
        at,
        action,
        contentSnapshot: "",
        titleSnapshot: "One",
      });
    await revision(folio.createdAt, "create");
    await revision(folio.createdAt, "edit");
    const before = new Date(Date.parse(folio.createdAt) - 8 * day);
    await revision(before.toISOString(), "edit");

    const report = await service().report(project.id, {
      from: new Date(Date.parse(folio.createdAt) - 6 * day).toISOString(),
      compare: true,
    });

    expect(report.created).toMatchObject({ value: 1, previous: 0 });
    expect(report.revised).toMatchObject({ value: 1, previous: 1 });
  });

  it("gives every folio a directory, the root included", async ({ expect }) => {
    const project = await createTestProject(alepha);
    await createTestFolio(alepha, project, { title: "At the root" });

    const report = await service().report(project.id, {});

    expect(report.directories).toEqual([{ folios: 1 }]);
  });

  it("scopes inbound folio links to the project and ignores soft-deleted folios", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const other = await createTestProject(alepha);
    const target = await createTestFolio(alepha, project, { title: "Target" });
    const deleted = await createTestFolio(alepha, project, {
      title: "Deleted",
    });
    const otherTarget = await createTestFolio(alepha, other, {
      title: "Other",
    });
    await repos.folioLinks.create({
      fromType: "folio",
      fromId: deleted.id,
      toId: target.id,
    });
    await repos.folioLinks.create({
      fromType: "folio",
      fromId: target.id,
      toId: deleted.id,
    });
    await repos.folioLinks.create({
      fromType: "folio",
      fromId: target.id,
      toId: otherTarget.id,
    });
    await repos.folios.deleteById(deleted.id);

    const report = await service().report(project.id, {});

    expect(report.linked).toEqual([
      { shortId: target.shortId, title: "Target", links: 1 },
    ]);
    expect(report.unlinked).toBe(0);
  });

  // SQLite only on purpose: it reads SQLite's EXPLAIN QUERY PLAN (#Q4974).
  it.skipIf(onPostgres)(
    "uses an uncorrelated IN list subquery and the covering folio_links_to_id_idx",
    async ({ expect }) => {
      const traced = Alepha.create({
        env: { LOG_LEVEL: "trace", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
      }).with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      });
      traced.with(AlephaOrm);
      traced.with(AlephaServer);
      traced.with(AlephaSecurity);
      traced.with(AlephaEmail);
      traced.with(AlephaApiUsers);
      traced.with(LoreRememberApi);
      const tracedRepos = traced.inject(KnowledgeTestEntities);
      const logs = traced.inject(MemoryDestinationProvider);
      await traced.start();

      try {
        const project = await createTestProject(traced);
        const a = await createTestFolio(traced, project, { title: "A" });
        const b = await createTestFolio(traced, project, { title: "B" });
        await tracedRepos.folioLinks.create({
          fromType: "folio",
          fromId: a.id,
          toId: b.id,
        });

        const before = logs.logs.length;
        await traced.inject(ProjectFoliosReportService).report(project.id, {});

        const linkQueries = logs.logs
          .slice(before)
          .filter(
            (entry) =>
              entry.level === "TRACE" &&
              /^\s*select/i.test(String(entry.message)) &&
              String(entry.message).includes('from "folio_links"'),
          )
          .map((entry) => String(entry.message));

        expect(linkQueries).toHaveLength(1);
        const plan = await traced
          .inject(DatabaseProvider)
          .run(
            sql.raw(
              `EXPLAIN QUERY PLAN ${linkQueries[0].replace(/\?/g, String(project.id))}`,
            ),
            z.object({ detail: z.string() }),
          );
        const detail = plan.map((row) => row.detail).join("\n");
        expect(detail).toContain("folio_links_to_id_idx");
        expect(detail).toContain("COVERING INDEX");
        expect(detail).toContain("LIST SUBQUERY");
        expect(detail).not.toContain("CORRELATED");
        expect(detail).not.toContain("SCAN folio_links");
      } finally {
        await traced.stop();
      }
    },
  );
});
