import { ProjectCountRegistry } from "@lore/core/api";
import type { Project } from "@lore/core/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LoreShipApi } from "../src/api/index.ts";
import { OpenErrorCounter } from "../src/api/index.ts";
import {
  monitors,
  projectErrors,
  sigilErrorGroups,
  type Sigil,
  sigils,
} from "../src/schemas/index.ts";
import { createTestProject, DeployTestEntities } from "../src/testing/index.ts";

class ProjectErrorTestRepositories {
  sigils = $repository(sigils);
  projectErrors = $repository(projectErrors);
  errorGroups = $repository(sigilErrorGroups);
  monitors = $repository(monitors);
}

interface TestContext {
  alepha: Alepha;
  counter: OpenErrorCounter;
  repos: ProjectErrorTestRepositories;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });

  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreShipApi);

  alepha.inject(DeployTestEntities);
  const repos = alepha.inject(ProjectErrorTestRepositories);

  await alepha.start();

  return { alepha, counter: alepha.inject(OpenErrorCounter), repos };
};

let tokenSeq = 0;

const createSigil = async (
  ctx: TestContext,
  project: Project,
  name: string,
): Promise<Sigil> => {
  tokenSeq += 1;
  return ctx.repos.sigils.create({
    projectId: project.id,
    name,
    tokenHash: `hash-${tokenSeq}`,
    tokenPrefix: `sg_${tokenSeq}`,
    kinds: ["errors"],
  });
};

/**
 * Reproduces what an ingest writes: a per-app error group AND the shared
 * project-wide error row, with `projectErrors.sigilId` set to the latest reporter.
 */
const report = async (
  ctx: TestContext,
  sigil: Sigil,
  fingerprint: string,
  count = 1,
  status = "open",
): Promise<void> => {
  const now = "2026-08-20T10:00:00.000Z";
  const existingGroup = await ctx.repos.errorGroups.findOne({
    where: { sigilId: { eq: sigil.id }, fingerprint: { eq: fingerprint } },
  });
  if (existingGroup) {
    await ctx.repos.errorGroups.updateOne(
      { id: { eq: existingGroup.id } },
      { count: (existingGroup.count ?? 0) + count },
    );
  } else {
    await ctx.repos.errorGroups.create({
      sigilId: sigil.id,
      fingerprint,
      name: "TypeError",
      message: "boom",
      stackSample: "",
      sourceUrl: "",
      firstSeenAt: now,
      lastSeenAt: now,
      count,
    });
  }

  const existingProjectError = await ctx.repos.projectErrors.findOne({
    where: {
      projectId: { eq: sigil.projectId },
      fingerprint: { eq: fingerprint },
    },
  });
  if (existingProjectError) {
    await ctx.repos.projectErrors.updateOne(
      { id: { eq: existingProjectError.id } },
      {
        count: (existingProjectError.count ?? 0) + count,
        // The trap this whole service exists for: last reporter wins.
        sigilId: sigil.id,
      },
    );
  } else {
    await ctx.repos.projectErrors.create({
      projectId: sigil.projectId,
      sigilId: sigil.id,
      fingerprint,
      name: "TypeError",
      message: "boom",
      firstSeenAt: now,
      lastSeenAt: now,
      count,
      status,
    });
  }
};

describe("OpenErrorCounter", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("counts a bug present in two selected apps once", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const web = await createSigil(ctx, project, "web");
    const api = await createSigil(ctx, project, "api");
    await report(ctx, web, "fp-shared", 3);
    await report(ctx, api, "fp-shared", 4);

    const result = await ctx.counter.count({
      projectIds: [project.id],
      sigilIds: [web.id, api.id],
      status: "open",
    });

    expect(result.count).toBe(1);
    // Occurrences come from the two groups, not from the error row.
    expect(result.occurrences).toBe(7);
    expect(result.apps).toBe(2);
  });

  it("stays stable when an unselected app reports the same bug last", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const web = await createSigil(ctx, project, "web");
    const other = await createSigil(ctx, project, "other");
    await report(ctx, web, "fp-shared", 2);

    const before = await ctx.counter.count({
      projectIds: [project.id],
      sigilIds: [web.id],
      status: "open",
    });

    // `projectErrors.sigilId` now points at an app the card never selected. A count
    // filtered on that column would drop to zero here; this one must not move.
    await report(ctx, other, "fp-shared", 50);

    const after = await ctx.counter.count({
      projectIds: [project.id],
      sigilIds: [web.id],
      status: "open",
    });

    expect(before.count).toBe(1);
    expect(after.count).toBe(1);
    expect(after.occurrences).toBe(2);
    expect(after.apps).toBe(1);
  });

  it("excludes resolved and quest-forwarded errors", async ({ expect }) => {
    const project = await createTestProject(ctx.alepha);
    const web = await createSigil(ctx, project, "web");
    await report(ctx, web, "fp-open");
    await report(ctx, web, "fp-resolved", 1, "resolved");
    await report(ctx, web, "fp-quest", 1, "quest:42");

    const open = await ctx.counter.count({
      projectIds: [project.id],
      sigilIds: [web.id],
      status: "open",
    });
    const all = await ctx.counter.count({
      projectIds: [project.id],
      sigilIds: [web.id],
      status: "all",
    });

    expect(open.count).toBe(1);
    expect(all.count).toBe(3);
  });

  it("does not count a group whose error row has been purged", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const web = await createSigil(ctx, project, "web");
    await report(ctx, web, "fp-aged", 9);

    // What `ProjectErrorJobs.purgeStaleProjectErrors` does past `retentionDays`. Nothing
    // purges `sigil_error_groups`, so the group outlives its triage row.
    await ctx.repos.projectErrors.deleteMany({
      fingerprint: { eq: "fp-aged" },
    });

    const result = await ctx.counter.count({
      projectIds: [project.id],
      sigilIds: [web.id],
      status: "open",
    });

    expect(result).toEqual({ count: 0, occurrences: 0, apps: 0 });
  });

  it("never counts a fingerprint through another project's app", async ({
    expect,
  }) => {
    const mine = await createTestProject(ctx.alepha);
    const theirs = await createTestProject(ctx.alepha);
    const myApp = await createSigil(ctx, mine, "web");
    const theirApp = await createSigil(ctx, theirs, "web");
    // The same bug, independently present in both projects: two error rows.
    await report(ctx, myApp, "fp-common");
    await report(ctx, theirApp, "fp-common");

    const result = await ctx.counter.count({
      projectIds: [mine.id],
      sigilIds: [myApp.id],
      status: "open",
    });

    expect(result.count).toBe(1);
    expect(result.topProjectId).toBe(mine.id);
  });

  it("counts every error in a project scope, including unattributed ones", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const web = await createSigil(ctx, project, "web");
    await report(ctx, web, "fp-attributed", 2);
    // A row from before the per-app split existed: no error group at all.
    await ctx.repos.projectErrors.create({
      projectId: project.id,
      fingerprint: "fp-legacy",
      name: "TypeError",
      message: "old",
      firstSeenAt: "2026-01-01T00:00:00.000Z",
      lastSeenAt: "2026-01-01T00:00:00.000Z",
      count: 5,
      status: "open",
    });

    const project_ = await ctx.counter.count({
      projectIds: [project.id],
      status: "open",
    });
    const apps_ = await ctx.counter.count({
      projectIds: [project.id],
      sigilIds: [web.id],
      status: "open",
    });

    // The project scope matches the inbox; the app scope can only see what is
    // attributable, and says so by counting less.
    expect(project_.count).toBe(2);
    expect(project_.occurrences).toBe(7);
    expect(project_.apps).toBe(1);
    expect(apps_.count).toBe(1);
  });

  it("counts across projects and points the drill-through at the busiest", async ({
    expect,
  }) => {
    const quiet = await createTestProject(ctx.alepha);
    const busy = await createTestProject(ctx.alepha);
    const quietApp = await createSigil(ctx, quiet, "web");
    const busyApp = await createSigil(ctx, busy, "web");
    await report(ctx, quietApp, "fp-1");
    await report(ctx, busyApp, "fp-1");
    await report(ctx, busyApp, "fp-2");

    const result = await ctx.counter.count({
      projectIds: [quiet.id, busy.id],
      sigilIds: [quietApp.id, busyApp.id],
      status: "open",
    });

    expect(result.count).toBe(3);
    expect(result.apps).toBe(2);
    expect(result.topProjectId).toBe(busy.id);
  });

  it("answers zero for an empty scope", async ({ expect }) => {
    expect(await ctx.counter.count({ projectIds: [], status: "open" })).toEqual(
      {
        count: 0,
        occurrences: 0,
        apps: 0,
      },
    );
  });

  it("counts active down monitors per project via DeployProjectCounts (#Q5394)", async ({
    expect,
  }) => {
    const projectA = await createTestProject(ctx.alepha);
    const projectB = await createTestProject(ctx.alepha);
    const now = "2026-12-17T10:00:00.000Z";
    const seed = (
      projectId: number,
      name: string,
      status: "up" | "down" | "paused",
      active = true,
    ) =>
      ctx.repos.monitors.create({
        projectId,
        name,
        kind: "http",
        target: "https://example.app/health",
        status,
        active,
        statusSince: now,
        nextCheckAt: now,
      });

    await seed(projectA.id, "api-down-1", "down", true);
    await seed(projectA.id, "api-down-2", "down", true);
    await seed(projectA.id, "api-up", "up", true);
    await seed(projectA.id, "api-inactive-down", "down", false);
    await seed(projectB.id, "web-paused", "paused", true);

    const registry = ctx.alepha.inject(ProjectCountRegistry);
    const counts = await registry.count("downMonitors", [
      projectA.id,
      projectB.id,
    ]);
    expect(counts.get(projectA.id)).toBe(2);
    expect(counts.get(projectB.id) ?? 0).toBe(0);
  });
});
