import { Alepha } from "alepha";
import { organizationMembers } from "alepha/api/organizations";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HomeController } from "../src/api/controllers/HomeController.ts";
import { hostJobs } from "../src/api/entities/hostJobs.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  jobs = $repository(hostJobs);
  members = $repository(organizationMembers);
}

describe("Home running jobs (#Q6105)", () => {
  let alepha: Alepha;
  let rows: Rows;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: { LOG_LEVEL: "error", SERVER_PORT: 0, DATABASE_URL: ":memory:" },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    alepha.inject(CoreTestEntities);
    rows = alepha.inject(Rows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const job = (
    projectId: number,
    prompt: string,
    minutesAgo: number,
    over: Record<string, unknown> = {},
  ) => {
    const at = new Date(
      alepha.inject(DateTimeProvider).nowMillis() - minutesAgo * 60_000,
    ).toISOString();
    return rows.jobs.create({
      projectId,
      kind: "agent",
      status: "running",
      prompt,
      input: { agent: "claude", timeoutSeconds: 1800, prompt: "Full text" },
      queuedAt: at,
      startedAt: at,
      ...over,
    });
  };

  const running = async (userId: string) =>
    Object.fromEntries(
      (
        await alepha
          .inject(HomeController)
          .getHomeBoard.fetch({}, { user: { id: userId, roles: ["user"] } })
      ).data.openCounts.map((it) => [it.projectId, it.runningJobs]),
    );

  it("counts what runs in each project, a silent job included, and no chat session", async () => {
    const alpha = await createTestProject(alepha, { title: "Alpha" });
    const me = alpha.createdBy!;
    const beta = await createTestProject(alepha, {
      title: "Beta",
      createdBy: me,
    });

    await job(alpha.id, "work", 1);
    await job(alpha.id, "silent", 600);
    await job(alpha.id, "ended", 1, { status: "succeeded" });
    await job(alpha.id, "queued", 1, { status: "queued" });
    await job(alpha.id, "chat", 1, { subjectType: "chat_session" });

    expect(await running(me)).toEqual({ [alpha.id]: 2, [beta.id]: 0 });
  });

  it("is zero for a reader whose rank does not read the project's jobs", async () => {
    const alpha = await createTestProject(alepha, { title: "Alpha" });
    await job(alpha.id, "work", 1);
    const viewer = await alepha
      .inject(UserService)
      .createUser({ username: "viewer" });
    await rows.members.create({
      organizationId: alpha.organizationId!,
      userId: viewer.id,
      rank: "viewer",
    });

    expect(await running(viewer.id)).toEqual({ [alpha.id]: 0 });
  });
});
