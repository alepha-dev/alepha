import {
  LiveQuestRegistry,
  ProjectCapabilityController,
  ProjectController,
} from "@lore/core/api";
import { QuestController } from "@lore/plan/api";
import { quests } from "@lore/plan/schemas";
import { AppController, ArtifactController } from "@lore/ship/api";
import { appInstances } from "@lore/ship/schemas";
import { packedArtifact } from "@lore/ship/testing";
import {
  $hook,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

class Rows {
  public readonly quests = $repository(quests);
  public readonly instances = $repository(appInstances);
}

/**
 * The `quests` reads that reach the database, with the rows each returned.
 */
class QuestReads {
  public readonly rows: number[] = [];

  protected readonly onRead = $hook({
    on: "repository:read:after",
    handler: (event) => {
      if (event.tableName === "quests") {
        this.rows.push(event.entities?.length ?? 0);
      }
    },
  });
}

/**
 * The recorded commits Plan answers Ship with (#Q5350): kept per project and
 * read again only where they moved, so a push, the Apps page and
 * `quest_get` no longer read every quest with commits, 3631 rows on project
 * Alepha, on each call.
 */
describe("recorded quest commits", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    bootLore(alepha);
    alepha.with(Rows);
    alepha.inject(RuntimeViolationRecorder);
    alepha.inject(QuestReads);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const world = async (count: number) => {
    const created = await alepha.inject(AdminUserController).createUser.fetch(
      {
        body: {
          ...alepha.inject(FakeProvider).generate(userDataSchema),
          roles: ["user"],
        },
      },
      { user: adminUser },
    );
    const user = { id: created.data.id, roles: created.data.roles };
    const project = (
      await alepha.inject(ProjectController).createProject.fetch(
        {
          body: {
            title: `Recorded ${crypto.randomUUID().slice(0, 8)}`,
            capabilities: [{ key: "plan" as const }],
          },
        },
        { user },
      )
    ).data;
    await alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: project.id, key: "ship" },
        body: { enabled: true },
      },
      { user },
    );
    const first = (
      await alepha.inject(QuestController).createQuest.fetch(
        {
          body: {
            projectId: project.id,
            title: "The first",
            description: "",
            area: "api",
            priority: "medium",
            objectives: [],
            attachments: [],
          },
        },
        { user },
      )
    ).data;
    const rows = alepha.inject(Rows);
    const template = await rows.quests.getById(first.id);
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = template;
    await rows.quests.createMany(
      Array.from({ length: count }, (_, i) => ({
        ...rest,
        shortId: first.shortId + 1 + i,
        title: `Done ${i}`,
        commits: [
          {
            sha: (i + 1).toString(16).padStart(8, "0").padEnd(40, "a"),
            message: `fix: done #Q${first.shortId + 1 + i}`,
            at: "2026-11-01T00:00:00.000Z",
            by: user.id,
          },
        ],
        completedAt: "2026-11-01T00:00:00.000Z",
      })) as never,
    );
    const instance = await rows.instances.create({
      projectId: project.id,
      app: "my-app",
      env: "production",
    } as never);
    return { user, project, first, instance };
  };

  /**
   * One request, as the server runs it: a unit the rules judge.
   */
  const request = <T>(route: string, fn: () => Promise<T>) =>
    alepha.inject(RuntimeRulesProvider).runUnit({ kind: "request", route }, fn);

  it("serves a push, the Apps page and quest_get on a project with more than 1000 quests with commits, breaking no rule", async ({
    expect,
  }) => {
    const w = await world(1100);
    const violations = alepha.inject(RuntimeViolationRecorder);
    const reads = alepha.inject(QuestReads);
    violations.clear();

    const head = "f".repeat(40);
    const walked = "00000001".padEnd(40, "a");
    const file = await packedArtifact();
    const pushed = await request("/api/projects/:projectId/artifacts", () =>
      alepha.inject(ArtifactController).pushArtifact.fetch(
        {
          params: { projectId: w.project.id },
          body: {
            app: "my-app",
            tag: "latest",
            commitSha: head,
            file,
            quests: { version: 1, numbers: [], complete: true },
            commits: new File([JSON.stringify([head, walked])], "commits.json"),
          },
        },
        { user: w.user },
      ),
    );
    expect(pushed.data.quests).toEqual({ count: 1, complete: true });
    // The first read, whole, a page at a time.
    expect(Math.max(...reads.rows)).toBeLessThanOrEqual(1000);
    violations.expectNone();

    // Once the writes are settled, one read confirms the kept answer (the
    // quests updated around the last read, within the row limit), and the
    // ones after it are served on one row.
    await alepha.inject(DateTimeProvider).travel(2, "minutes");
    const apps = () =>
      request("/api/projects/:projectId/apps", () =>
        alepha
          .inject(AppController)
          .listApps.fetch(
            { params: { projectId: w.project.id }, query: {} },
            { user: w.user },
          ),
      );
    await apps();
    expect(Math.max(...reads.rows)).toBeLessThanOrEqual(1000);
    reads.rows.length = 0;
    expect((await apps()).data.items).toHaveLength(1);
    await request("/mcp", () =>
      alepha.inject(LiveQuestRegistry).whereLive(w.project.id, w.first.shortId),
    );
    expect(reads.rows).toEqual([]);
    violations.expectNone();
  });

  it("sees a quest's new commit, its cleared commits and its deletion", async ({
    expect,
  }) => {
    const w = await world(3);
    const registry = alepha.inject(LiveQuestRegistry);
    const rows = alepha.inject(Rows);
    const numbers = async () =>
      (await registry.recordedCommits(w.project.id))
        .map((it) => it.number)
        .sort((a, b) => a - b);
    const n = w.first.shortId;
    expect(await numbers()).toEqual([n + 1, n + 2, n + 3]);

    await rows.quests.updateById(w.first.id, {
      commits: [
        {
          sha: "b".repeat(40),
          at: "2026-11-01T00:00:00.000Z",
          by: w.user.id,
        },
      ],
    } as never);
    expect(await numbers()).toEqual([n, n + 1, n + 2, n + 3]);

    await alepha.inject(DateTimeProvider).travel(2, "minutes");
    const second = await rows.quests.getOne({
      where: { projectId: { eq: w.project.id }, shortId: { eq: n + 2 } },
    });
    await rows.quests.updateById(second.id, { commits: null } as never);
    expect(await numbers()).toEqual([n, n + 1, n + 3]);

    await alepha.inject(DateTimeProvider).travel(2, "minutes");
    // Deleted without a write the stamp sees: the count says so.
    await rows.quests.deleteMany({
      projectId: { eq: w.project.id },
      shortId: { eq: n + 3 },
    });
    expect(await numbers()).toEqual([n, n + 1]);

    // A write stamped before the newest one and committed after a read (a
    // transaction still open then): the read after it looks back far
    // enough to see it, though the count and the newest stamp are unchanged.
    await alepha.inject(DateTimeProvider).travel(2, "minutes");
    await rows.quests.updateById(w.first.id, { title: "touched" } as never);
    const stamped = (await rows.quests.getById(w.first.id)).updatedAt;
    expect(await numbers()).toEqual([n, n + 1]);
    const late = await rows.quests.getOne({
      where: { projectId: { eq: w.project.id }, shortId: { eq: n + 1 } },
    });
    await rows.quests.updateById(
      late.id,
      {
        commits: [
          ...(late.commits ?? []),
          {
            sha: "c".repeat(40),
            at: "2026-11-01T00:00:00.000Z",
            by: w.user.id,
          },
        ],
        updatedAt: new Date(Date.parse(stamped) - 5_000).toISOString(),
      } as never,
      { touch: false },
    );
    await alepha.inject(DateTimeProvider).travel(2, "minutes");
    const lateShas = (await registry.recordedCommits(w.project.id)).find(
      (it) => it.number === n + 1,
    )?.shas;
    expect(lateShas).toContain("c".repeat(40));

    // Completed after it was kept: the answer says so.
    await rows.quests.updateById(w.first.id, {
      completedAt: "2026-12-01T00:00:00.000Z",
    } as never);
    const first = (await registry.recordedCommits(w.project.id)).find(
      (it) => it.number === n,
    );
    expect(first?.completed).toBe(true);
  });
});
