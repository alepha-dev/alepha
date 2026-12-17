import { Alepha } from "alepha";
import { organizationMembers } from "alepha/api/organizations";
import { AlephaApiUsers, UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { UserDockController } from "../src/api/controllers/UserDockController.ts";
import { hostJobs } from "../src/api/entities/hostJobs.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { HostJobService } from "../src/api/services/HostJobService.ts";
import { ProjectCountRegistry } from "../src/api/services/ProjectCountRegistry.ts";
import { UserDockService } from "../src/api/services/UserDockService.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  jobs = $repository(hostJobs);
  members = $repository(organizationMembers);
}

/**
 * `UserDockController.getDockStatus` (#Q5394): returns batched live counts
 * (running/stalled agent jobs, errors, down monitors, open feedback, unread
 * chat) narrowed strictly to the caller's live project memberships.
 */
describe("UserDockController.getDockStatus", () => {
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

  it("batches running/stalled agent jobs and registered counts, excluding non-member projects and chat sessions", async ({
    expect,
  }) => {
    const projectA = await createTestProject(alepha, { title: "Alpha" });
    const owner = { id: projectA.createdBy!, roles: ["user"] };
    const projectB = await createTestProject(alepha, {
      title: "Beta",
      createdBy: owner.id,
    });
    const outsider = await alepha
      .inject(UserService)
      .createUser({ username: "outsider" });
    const secretProject = await createTestProject(alepha, {
      title: "Secret",
      createdBy: outsider.id,
    });

    const now = alepha.inject(DateTimeProvider).nowMillis();
    const recentIso = new Date(now - 60_000).toISOString();
    const stalledIso = new Date(
      now - HostJobService.SILENT_MS - 60_000,
    ).toISOString();

    // Project A: 1 running agent, 1 stalled agent, 1 chat session (ignored), 1 finished (ignored)
    await rows.jobs.create({
      projectId: projectA.id,
      kind: "agent",
      status: "running",
      prompt: "work-quest",
      input: { agent: "claude", timeoutSeconds: 1800 },
      queuedAt: recentIso,
      startedAt: recentIso,
      lastEventAt: recentIso,
    });
    await rows.jobs.create({
      projectId: projectA.id,
      kind: "agent",
      status: "running",
      prompt: "work-loose-quests",
      input: { agent: "claude", timeoutSeconds: 1800 },
      queuedAt: stalledIso,
      startedAt: stalledIso,
      lastEventAt: stalledIso,
    });
    await rows.jobs.create({
      projectId: projectA.id,
      kind: "agent",
      status: "running",
      subjectType: "chat_session",
      input: { agent: "claude", timeoutSeconds: 1800 },
      queuedAt: recentIso,
      startedAt: recentIso,
      lastEventAt: recentIso,
    });
    await rows.jobs.create({
      projectId: projectA.id,
      kind: "agent",
      status: "succeeded",
      input: { agent: "claude", timeoutSeconds: 1800 },
      queuedAt: recentIso,
      startedAt: recentIso,
      endedAt: recentIso,
    });

    // Register module counts + chat unread provider to verify full aggregation
    const counts = alepha.inject(ProjectCountRegistry);
    counts.register({
      key: "openErrors",
      count: async () => new Map([[projectA.id, 4]]),
    });
    counts.register({
      key: "downMonitors",
      count: async () => new Map([[projectB.id, 2]]),
    });
    counts.register({
      key: "pendingFeedback",
      count: async () => new Map([[projectA.id, 3]]),
    });
    alepha
      .inject(UserDockService)
      .registerChatUnread(async () => new Map([[projectB.id, 5]]));

    const controller = alepha.inject(UserDockController);
    const response = await controller.getDockStatus.fetch(
      { body: { projectIds: [projectA.id, projectB.id, secretProject.id] } },
      { user: owner },
    );

    expect(response.data.items).toEqual([
      {
        projectId: projectA.id,
        runningJobs: 1,
        stalledJobs: 1,
        openErrors: 4,
        downMonitors: 0,
        openFeedback: 3,
        unreadChat: 0,
      },
      {
        projectId: projectB.id,
        runningJobs: 0,
        stalledJobs: 0,
        openErrors: 0,
        downMonitors: 2,
        openFeedback: 0,
        unreadChat: 5,
      },
    ]);

    // A viewer-rank member without read permissions receives zeros rather than
    // leaking counts from pages they cannot open (#Q5394).
    const viewerUser = await alepha
      .inject(UserService)
      .createUser({ username: "viewer" });
    await rows.members.create({
      organizationId: projectA.organizationId!,
      userId: viewerUser.id,
      rank: "viewer",
    });
    const viewerResponse = await controller.getDockStatus.fetch(
      { body: { projectIds: [projectA.id] } },
      { user: { id: viewerUser.id, roles: ["user"] } },
    );
    expect(viewerResponse.data.items).toEqual([
      {
        projectId: projectA.id,
        runningJobs: 0,
        stalledJobs: 0,
        openErrors: 0,
        downMonitors: 0,
        openFeedback: 0,
        unreadChat: 0,
      },
    ]);
  });
});
