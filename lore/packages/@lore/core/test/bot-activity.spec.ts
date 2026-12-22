import { Alepha } from "alepha";
import { audits } from "alepha/api/audits";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import type { Project } from "../src/api/entities/projects.ts";
import {
  LoreAudits,
  LoreCoreApi,
  ProjectBotDirectory,
  ProjectController,
} from "../src/api/index.ts";
import {
  CoreTestEntities,
  createTestBot,
  createTestMember,
  createTestProject,
  type TestBot,
} from "../src/testing/index.ts";

class AuditRows {
  audits = $repository(audits);
}

/**
 * The activity feed names the bot behind each entry (#Q5918), signed in
 * `LoreAuditService` alone.
 */
describe("a bot in the activity feed", () => {
  let alepha: Alepha;
  let rows: AuditRows;
  let entities: CoreTestEntities;
  let trail: LoreAudits;
  let project: Project;
  let owner: UserAccountToken;
  let triager: TestBot;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    rows = alepha.inject(AuditRows);
    entities = alepha.inject(CoreTestEntities);
    trail = alepha.inject(LoreAudits);
    await alepha.start();
    project = await createTestProject(alepha);
    owner = { id: project.createdBy, roles: ["user"] };
    triager = await bot("triager");
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const bot = (handle: string) =>
    createTestBot(alepha, {
      projectId: project.id,
      userId: project.createdBy,
      bot: handle,
    });

  const update = (description: string, userId?: string) =>
    trail.project.logSuccess("update", {
      ...trail.scope(project.id),
      ...(userId ? { userId } : {}),
      resourceType: "project",
      resourceId: String(project.id),
      description,
    });

  const byOwner = (description: string) =>
    alepha.context.run(() => update(description), {
      "alepha.http.request": { user: owner, headers: {} },
    });

  const activity = async (
    query: Record<string, unknown> = {},
    user: UserAccountToken = owner,
  ) =>
    (
      await alepha
        .inject(ProjectController)
        .getProjectActivity.run({ params: { id: project.id }, query }, { user })
    ).content;

  it("signs an entry with the bot and its job, whatever the call site", async ({
    expect,
  }) => {
    await triager.run(() => update("Renamed"));
    const [row] = await rows.audits.findMany();
    expect(row).toMatchObject({
      userId: owner.id,
      delegate: "triager",
      metadata: { jobId: triager.jobId },
    });
  });

  it("signs neither a member's entry nor one that names another account", async ({
    expect,
  }) => {
    await byOwner("Mine");
    const other = await entities.users.create({});
    await triager.run(() => update("Joined", other.id));
    const found = await rows.audits.findMany();
    expect(found).toHaveLength(2);
    for (const row of found) expect(row.delegate).toBeUndefined();
  });

  it("folds one bot's burst across its jobs, and never into another's or a member's", async ({
    expect,
  }) => {
    await triager.run(() => update("One"));
    const again = await bot("triager");
    await again.run(() => update("Two"));
    const worker = await bot("worker");
    await worker.run(() => update("Three"));
    await byOwner("Four");
    const found = await rows.audits.findMany();
    expect(
      found
        .map((row) => `${row.delegate ?? "nobody"} ${row.eventCount}`)
        .toSorted(),
    ).toEqual(["nobody 1", "triager 2", "worker 1"]);
  });

  it("answers the bot beside the account, with its job for the owner who may open it", async ({
    expect,
  }) => {
    await triager.run(() => update("Renamed"));
    const [row] = await activity();
    expect(row.userId).toBe(owner.id);
    expect(row.bot).toMatchObject({
      handle: "triager",
      jobId: triager.jobId,
    });
  });

  it("keeps the job's id from a member who may not open it, metadata included", async ({
    expect,
  }) => {
    await triager.run(() =>
      trail.project.logSuccess("update", {
        ...trail.scope(project.id),
        resourceType: "project",
        resourceId: String(project.id),
        description: "Renamed",
        metadata: { from: "Old" },
      }),
    );
    await entities.organizationRanks.create({
      organizationId: project.organizationId!,
      key: "guest",
      name: "Guest",
      permissions: ["project:read", "member:read"],
    });
    const guest = await entities.users.create({});
    await createTestMember(alepha, project, guest.id, { rank: "guest" });
    const [row] = await activity({}, { id: guest.id, roles: ["user"] });
    expect(row.bot).toMatchObject({ handle: "triager" });
    expect(row.metadata).toEqual({ from: "Old" });
    expect(JSON.stringify(row)).not.toContain(triager.jobId);
  });

  it("filters by one bot, and by a member without their bots", async ({
    expect,
  }) => {
    await triager.run(() => update("By the bot"));
    await byOwner("By hand");
    const texts = async (query: Record<string, unknown>) =>
      (await activity(query)).map((row) => row.description ?? "").toSorted();
    expect(await texts({ delegate: "triager" })).toEqual(["By the bot"]);
    expect(await texts({ userId: owner.id, delegated: false })).toEqual([
      "By hand",
    ]);
    expect(await texts({ userId: owner.id })).toEqual([
      "By hand",
      "By the bot",
    ]);
  });

  it("offers the project's bots to the filter", async ({ expect }) => {
    const botId = crypto.randomUUID();
    const own = [
      { id: botId, projectId: project.id, name: "Friday", sprite: "inky" },
    ];
    alepha
      .inject(ProjectBotDirectory)
      .register({ byIds: async () => own, live: async () => own });
    const filters = await alepha
      .inject(ProjectController)
      .getProjectActivityFilters.run(
        { params: { id: project.id } },
        { user: owner },
      );
    expect(filters.bots).toEqual([
      { key: "lore", name: "Lore", sprite: "lore" },
      { key: "runner", name: "Runner", sprite: "runner" },
      { key: botId, name: "Friday", sprite: "inky" },
    ]);
  });
});
