import { CodeContextRegistry } from "@lore/core/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { LorePlanApi } from "../src/api/index.ts";
import {
  createTestEpic,
  createTestProject,
  createTestQuest,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * What Plan tells the Code pages (#E257), through the core registry Build
 * reads.
 */
describe("PlanCodeContext", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LorePlanApi);
    alepha.inject(WorkTestEntities);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const at = "2026-12-01T10:00:00.000Z";
  const registry = () => alepha.inject(CodeContextRegistry);

  it("names a branch's quest, epic or run, and whether it is done", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const other = await createTestProject(alepha);
    const epic = await createTestEpic(alepha, project, {
      number: 7,
      title: "Reading",
      status: "in_progress",
    });
    const done = { acceptedAt: at, completedAt: at };
    await createTestQuest(alepha, project, {
      shortId: 1,
      title: "One",
      ...done,
    });
    await createTestQuest(alepha, project, { shortId: 2, title: "Two" });
    await createTestQuest(alepha, project, {
      shortId: 3,
      epicId: epic.id,
      ...done,
    });
    await createTestQuest(alepha, project, { shortId: 4, epicId: epic.id });
    const run = { branch: "b/1a2b3c4d" };
    await createTestQuest(alepha, project, { shortId: 5, ...run, ...done });
    await createTestQuest(alepha, project, { shortId: 6, ...run });
    await createTestQuest(alepha, project, {
      shortId: 8,
      title: "Named by hand",
      branch: "fix-header",
    });
    await createTestQuest(alepha, other, { shortId: 9 });

    const owners = await registry().branches(project.id, [
      "q/1",
      "q/2",
      "e/7",
      "b/1a2b3c4d",
      "fix-header",
      "q/9",
      "nobody",
    ]);

    expect(owners.get("q/1")).toEqual({
      kind: "quest",
      number: 1,
      title: "One",
      status: "completed",
      done: true,
    });
    expect(owners.get("q/2")).toMatchObject({ number: 2, done: false });
    expect(owners.get("e/7")).toEqual({
      kind: "epic",
      number: 7,
      title: "Reading",
      status: "in_progress",
      done: false,
      progress: { done: 1, total: 2 },
    });
    expect(owners.get("b/1a2b3c4d")).toMatchObject({
      kind: "run",
      done: false,
      progress: { done: 1, total: 2 },
    });
    expect(owners.get("fix-header")).toMatchObject({
      kind: "quest",
      number: 8,
    });
    // Another project's quest, and a branch no quest names.
    expect(owners.has("q/9")).toBe(false);
    expect(owners.has("nobody")).toBe(false);
  });

  it("answers a quest's objectives, commits and release, of this project only", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha);
    const other = await createTestProject(alepha);
    const release = await WorkTestEntities.of(alepha).releases.create({
      projectId: project.id,
      number: 1,
      createdBy: project.createdBy,
      title: "Reading",
      tag: "1.2.0",
    } as never);
    await createTestQuest(alepha, project, {
      shortId: 1,
      title: "One",
      releaseId: release.id,
      objectives: [
        { id: 1, title: "Reads", completed: true },
        { id: 2, title: "Writes", completed: false, waivedAt: at },
        { id: 3, title: "Deletes", completed: false },
      ],
      commits: [{ sha: "ABCDEF1", at, by: crypto.randomUUID() }],
    } as never);
    await createTestQuest(alepha, other, { shortId: 1, title: "Elsewhere" });

    const quests = await registry().quests(project.id, [1, 404]);
    expect(quests).toEqual([
      expect.objectContaining({
        number: 1,
        title: "One",
        objectives: [
          { title: "Reads", state: "done" },
          { title: "Writes", state: "waived" },
          { title: "Deletes", state: "open" },
        ],
        commits: ["abcdef1"],
        release: { tag: "1.2.0", released: false },
      }),
    ]);
    expect(await registry().releases(project.id)).toEqual([
      { tag: "1.2.0", title: "Reading", released: false },
    ]);
    expect(await registry().releases(other.id)).toEqual([]);
  });
});
