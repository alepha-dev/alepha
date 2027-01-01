import { ProjectController, ProjectLimits } from "@lore/core/api";
import { createPresetRanks } from "@lore/core/testing";
import { Alepha } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  BuildReportController,
  BuildReportJobs,
  LoreCoreApi,
} from "../src/api/index.ts";
import { type BuildReportPush, buildReports } from "../src/schemas/index.ts";
import { createTestMemberByProjectId } from "../src/testing/index.ts";

class Rows {
  public readonly reports = $repository(buildReports);
}

/**
 * What `lore build push` sends, and what Lore keeps of it (#Q6817).
 */
describe("build reports", () => {
  const admin = { id: crypto.randomUUID(), roles: ["admin"] };
  let alepha: Alepha;
  let rows: Rows;
  let api: BuildReportController;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaEmail)
      .with(AlephaApiUsers)
      .with(LoreCoreApi)
      .with(Rows);
    await alepha.start();
    rows = alepha.inject(Rows);
    api = alepha.inject(BuildReportController);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const account = async () => {
    const name = `u${crypto.randomUUID().slice(0, 8)}`;
    const { data } = await alepha.inject(AdminUserController).createUser.fetch(
      {
        body: { username: name, email: `${name}@example.app`, roles: ["user"] },
      },
      { user: admin },
    );
    return { id: data.id, roles: data.roles } as UserAccountToken;
  };

  const project = async () => {
    const owner = await account();
    const { data } = await alepha.inject(ProjectController).createProject.fetch(
      {
        body: {
          title: `Acme ${crypto.randomUUID().slice(0, 8)}`,
          capabilities: [],
        },
      },
      { user: owner },
    );
    return { owner, projectId: data.id };
  };

  const report = (overrides: Partial<BuildReportPush> = {}) => ({
    commitSha: "0b35cb375",
    branch: "main",
    machine: "A processor, 4 cores",
    durationMs: 60_000,
    steps: [
      { name: "alepha lint", phase: "lint", durationMs: 9_000 },
      { name: "Smoke", durationMs: 1_000 },
    ],
    apps: [{ app: "apps/web", clientJs: 1000, clientChunks: 3 }],
    ...overrides,
  });

  const push = async (
    projectId: number,
    user: UserAccountToken,
    body: BuildReportPush,
  ) =>
    (await api.pushBuildReport.fetch({ params: { projectId }, body }, { user }))
      .data;

  it("keeps the last push of a branch's day, and the figures it lacks absent", async ({
    expect,
  }) => {
    const { owner, projectId } = await project();

    await push(projectId, owner, report());
    await push(projectId, owner, report({ branch: "lore/main" }));
    const stored = await push(
      projectId,
      owner,
      report({ commitSha: "abcdef1", machine: undefined, durationMs: 5 }),
    );

    expect(stored).toMatchObject({
      commitSha: "abcdef1",
      branch: "main",
      durationMs: 5,
      apps: [{ app: "apps/web", clientJs: 1000, clientChunks: 3 }],
    });
    // The first push's machine is not the last one's.
    expect(stored.machine).toBeUndefined();
    expect(Object.keys(stored.apps[0]!)).not.toContain("clientCss");
    expect(stored.day).toBe(
      alepha.inject(DateTimeProvider).nowISOString().slice(0, 10),
    );
    const kept = await rows.reports.findMany({});
    expect(kept.map((it) => it.branch).sort()).toEqual(["lore/main", "main"]);
  });

  it("starts a row of its own the next day", async ({ expect }) => {
    const { owner, projectId } = await project();
    await push(projectId, owner, report());
    await alepha.inject(DateTimeProvider).travel(25, "hours");
    await push(projectId, owner, report());

    expect(await rows.reports.count({})).toBe(2);
  });

  it("refuses a member whose rank may not push quality", async ({ expect }) => {
    const { projectId } = await project();
    await createPresetRanks(alepha, projectId);
    const viewer = await account();
    await createTestMemberByProjectId(alepha, projectId, viewer.id, {
      rank: "viewer",
    });

    await expect(push(projectId, viewer, report())).rejects.toMatchObject({
      status: 403,
    });
    expect(await rows.reports.count({})).toBe(0);
  });

  it("keeps the newest reports of a project past its cap", async ({
    expect,
  }) => {
    const { projectId } = await project();
    for (const day of ["2026-12-28", "2026-12-29", "2026-12-30"]) {
      await rows.reports.create({ projectId, day, ...report() });
    }

    const limits = alepha.inject(ProjectLimits);
    await limits.limits.set({
      ...(await limits.limits.get()),
      maxBuildReportsPerProject: 2,
    });
    await alepha.inject(BuildReportJobs).pruneBuildReports.trigger();

    await expect
      .poll(async () =>
        (await rows.reports.findMany({})).map((it) => it.day).sort(),
      )
      .toEqual(["2026-12-29", "2026-12-30"]);
  });
});
