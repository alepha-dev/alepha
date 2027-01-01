import { ReportsOverviewRegistry } from "@lore/core/api";
import { buildReports, type CapabilityKey, hostJobs } from "@lore/core/schemas";
import { CoreTestEntities, createTestProject } from "@lore/core/testing";
import { createTestQuest, WorkTestEntities } from "@lore/plan/testing";
import { DeliveryReportsController } from "@lore/ship/api";
import { appInstances, deployments } from "@lore/ship/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

class DeployRows {
  instances = $repository(appInstances);
  deployments = $repository(deployments);
}

class JobRows {
  public readonly rows = $repository(hostJobs);
}

class BuildRows {
  public readonly rows = $repository(buildReports);
}

/**
 * The Overview tab (#Q5981): each module's part, gated by its capability and
 * by the read its rows ask for.
 */
describe("ReportsOverviewRegistry", () => {
  let alepha: Alepha;
  // One reading per test: two dates of a quest are whole hours apart (#Q6056).
  let now: number;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    alepha.inject(CoreTestEntities);
    alepha.inject(WorkTestEntities);
    alepha.inject(JobRows);
    alepha.inject(BuildRows);
    alepha.inject(DeployRows);
    alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    now = alepha.inject(DateTimeProvider).nowMillis();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const ago = (hours: number) =>
    new Date(now - hours * 3_600_000).toISOString();

  const setup = async (
    capabilities?: Array<{
      key: CapabilityKey;
      options?: Record<string, boolean>;
    }>,
  ) => {
    const project = await createTestProject(
      alepha,
      capabilities ? { capabilities } : {},
    );
    const read = (patch: Partial<UserAccountToken> = {}) =>
      alepha
        .inject(ReportsOverviewRegistry)
        .read(project.id, { from: ago(48), compare: true }, {
          id: project.createdBy,
          roles: ["user"],
          ...patch,
        } as UserAccountToken);
    return { project, read };
  };

  it("holds the whole verify and every app's packed size, with Build on (#Q6818)", async ({
    expect,
  }) => {
    const on = await setup([{ key: "reports", options: { build: true } }]);
    const off = await setup([{ key: "reports", options: { quality: true } }]);
    for (const { project } of [on, off]) {
      await alepha.inject(BuildRows).rows.create({
        projectId: project.id,
        day: ago(0).slice(0, 10),
        branch: "main",
        commitSha: "abcdef1",
        durationMs: 120_000,
        steps: [],
        apps: [
          { app: "apps/web", packed: 30 },
          { app: "apps/admin", packed: 12 },
        ],
      });
    }

    expect((await on.read()).build).toMatchObject({
      branch: "main",
      verify: { value: 2 },
      packed: { value: 42 },
    });
    expect(await off.read()).not.toHaveProperty("build");
  });

  it("holds a part of every module the project has", async ({ expect }) => {
    const { read } = await setup();

    expect(Object.keys(await read()).toSorted()).toEqual([
      "attention",
      "delivery",
      "feedback",
      "flow",
      "folios",
      "jobs",
    ]);
  });

  it("asks nothing of a capability, or an option, that is off", async ({
    expect,
  }) => {
    const { read } = await setup([
      { key: "plan", options: { feedback: false } },
    ]);

    expect(Object.keys(await read()).toSorted()).toEqual(["attention", "flow"]);
  });

  it("leaves out the rows the reader may not read", async ({ expect }) => {
    const { read } = await setup();

    const overview = await read({ permissionScope: ["stats:read"] });

    expect(Object.keys(overview).toSorted()).toEqual(["attention", "flow"]);
  });

  it("compares the period, and lists what needs a look, blockers first", async ({
    expect,
  }) => {
    const { project, read } = await setup();
    const blocker = await createTestQuest(alepha, project, {
      title: "Blocker",
      acceptedAt: ago(5),
    });
    await createTestQuest(alepha, project, { dependsOn: blocker.id });
    await createTestQuest(alepha, project, { dependsOn: blocker.id });
    await createTestQuest(alepha, project, {
      createdAt: ago(40),
      acceptedAt: ago(30),
      completedAt: ago(20),
    });
    await createTestQuest(alepha, project, {
      // The period starts with its first day: 72 hours ago at most.
      createdAt: ago(90),
      acceptedAt: ago(85),
      completedAt: ago(80),
    });
    await alepha.inject(JobRows).rows.create({
      projectId: project.id,
      kind: "agent",
      status: "failed",
      prompt: "quest",
      reason: "Out of memory\nat line 1",
      input: { prompt: "work", timeoutSeconds: 60 },
      queuedAt: ago(1),
    });

    const overview = await read();

    expect(overview.flow).toMatchObject({
      completed: { value: 1, previous: 1 },
      cycle: { value: 600, previous: 300 },
      open: 3,
    });
    expect(overview.jobs).toMatchObject({ jobs: { value: 1 }, succeeded: 0 });
    expect(overview.attention).toMatchObject([
      { kind: "blocker", id: String(blocker.shortId), count: 2 },
      { kind: "job", title: "quest: Out of memory" },
      { kind: "quest", id: String(blocker.shortId), title: "Blocker" },
    ]);
  });

  it("counts the deploys the Delivery tab counts, this period and the one before (#Q5954)", async ({
    expect,
  }) => {
    const { project, read } = await setup();
    const rows = alepha.inject(DeployRows);
    const instance = await rows.instances.create({
      projectId: project.id,
      app: "web",
      env: "production",
    });
    const deploys = [
      ["succeeded", 1],
      ["succeeded", 2],
      ["failed", 25],
      ["running", 1],
      ["succeeded", 90],
      ["failed", 95],
      ["succeeded", 24 * 30],
    ] as const;
    for (const [i, [status, hours]] of deploys.entries()) {
      await rows.deployments.create({
        projectId: project.id,
        instanceId: instance.id,
        app: "web",
        tag: `v${i}`,
        sha256: String(i).padStart(64, "0"),
        status,
        createdAt: ago(hours),
      });
    }

    const { delivery } = await read();
    const tab = (
      await alepha.inject(DeliveryReportsController).getReportsDelivery.fetch(
        {
          params: { id: project.id },
          query: { from: ago(48), compare: true },
        },
        { user: { id: project.createdBy, roles: ["user"] } },
      )
    ).data;

    expect(delivery).toMatchObject({
      deploys: { value: 3, previous: 2 },
      failed: 1,
    });
    expect(delivery).toEqual({
      deploys: tab.deploys,
      failed: tab.failed,
      errorsOpen: tab.open.count,
      errorsOpened: tab.opened,
      errorsFixed: tab.fixed.value,
    });
  });

  // #Q5342: the Summary before it went past the 60 statements of a request.
  it("stays inside a request's rules with every module on", async ({
    expect,
  }) => {
    const { project, read } = await setup();
    await createTestQuest(alepha, project, {
      acceptedAt: ago(30),
      completedAt: ago(20),
    });
    const violations = alepha.inject(RuntimeViolationRecorder);
    violations.clear();

    const overview = await alepha
      .inject(RuntimeRulesProvider)
      .runUnit({ kind: "request", route: "/api/getReportsOverview/:id" }, () =>
        read(),
      );

    expect(overview.flow?.completed.value).toBe(1);
    violations.expectNone();
  });
});
