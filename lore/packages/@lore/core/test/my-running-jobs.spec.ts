import { Alepha } from "alepha";
import { organizationMembers } from "alepha/api/organizations";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HostJobController } from "../src/api/controllers/HostJobController.ts";
import { hostJobs } from "../src/api/entities/hostJobs.ts";
import { projects } from "../src/api/entities/projects.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  jobs = $repository(hostJobs);
  members = $repository(organizationMembers);
  projects = $repository(projects);
}

describe("HostJobController.listMyRunningJobs", () => {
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

  const listed = async (userId: string) =>
    (
      await alepha
        .inject(HostJobController)
        .listMyRunningJobs.fetch({}, { user: { id: userId, roles: ["user"] } })
    ).data.items;

  it("lists what runs in the caller's projects, the newest first", async () => {
    const alpha = await createTestProject(alepha, { title: "Alpha" });
    const me = alpha.createdBy!;
    const beta = await createTestProject(alepha, {
      title: "Beta",
      createdBy: me,
    });
    const archived = await createTestProject(alepha, {
      title: "Archived",
      createdBy: me,
    });
    await rows.projects.updateById(archived.id, {
      archivedAt: new Date().toISOString(),
    });
    const outsider = await alepha
      .inject(UserService)
      .createUser({ username: "outsider" });
    const secret = await createTestProject(alepha, {
      title: "Secret",
      createdBy: outsider.id,
    });

    await job(alpha.id, "older", 30);
    await job(beta.id, "newer", 5);
    await job(alpha.id, "ended", 1, { status: "succeeded" });
    await job(alpha.id, "queued", 1, { status: "queued" });
    await job(alpha.id, "chat", 1, { subjectType: "chat_session" });
    await job(archived.id, "archived", 1);
    await job(secret.id, "secret", 1);

    const items = await listed(me);
    expect(items.map((it) => it.prompt)).toEqual(["newer", "older"]);
    // A list never carries the prompt's text.
    expect(items[0]!.input.prompt).toBeUndefined();
  });

  it("is empty for a reader with no project, and hides a project whose machines they cannot read", async () => {
    const alpha = await createTestProject(alepha, { title: "Alpha" });
    await job(alpha.id, "work", 1);
    const viewer = await alepha
      .inject(UserService)
      .createUser({ username: "viewer" });
    expect(await listed(viewer.id)).toEqual([]);

    await rows.members.create({
      organizationId: alpha.organizationId!,
      userId: viewer.id,
      rank: "viewer",
    });
    expect(await listed(viewer.id)).toEqual([]);
  });
});
