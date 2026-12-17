import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { HostJobController } from "../src/api/controllers/HostJobController.ts";
import { hostJobs } from "../src/api/entities/hostJobs.ts";
import { landingBatches } from "../src/api/entities/landingBatches.ts";
import { landingBatchSources } from "../src/api/entities/landingBatchSources.ts";
import { pullRequests } from "../src/api/entities/pullRequests.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  jobs = $repository(hostJobs);
  pullRequests = $repository(pullRequests);
  batches = $repository(landingBatches);
  sources = $repository(landingBatchSources);
}

/**
 * `HostJobController` attaches `landingBatchSummary` to `landing_batch` jobs
 * in both `listProjectJobs` and `getJob` (#Q5393): single-PR, multi-PR, and
 * skipped-source batches, while leaving non-landing jobs untouched.
 */
describe("HostJobController landingBatchSummary", () => {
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

  const makePullRequest = async (projectId: number, number: number) =>
    rows.pullRequests.create({
      id: crypto.randomUUID(),
      projectId,
      repositoryId: 101,
      repository: "acme/web",
      externalId: 9000 + number,
      number,
      title: `PR #${number}`,
      url: `https://github.com/acme/web/pull/${number}`,
      headRef: `lore/q${number}`,
      headSha: `${number}`.padStart(40, "a"),
      baseRef: "main",
      state: "open",
      checks: "passing",
      review: "none",
      mergeableState: "clean",
    });

  it("populates landingBatchSummary for single-PR, multi-PR, and skipped-source landing jobs", async ({
    expect,
  }) => {
    const project = await createTestProject(alepha, { title: "Acme web" });
    const user = { id: project.createdBy!, roles: ["user"] };
    const pr142 = await makePullRequest(project.id, 142);
    const pr145 = await makePullRequest(project.id, 145);
    const pr148 = await makePullRequest(project.id, 148);

    const singleBatch = await rows.batches.create({
      projectId: project.id,
      status: "merged",
      runs: 1,
    });
    await rows.sources.create({
      batchId: singleBatch.id,
      projectId: project.id,
      pullRequestId: pr142.id,
      headSha: pr142.headSha,
      outcome: "landed",
    });

    const multiBatch = await rows.batches.create({
      projectId: project.id,
      status: "open",
      openProjectId: project.id,
      runs: 1,
    });
    await rows.sources.create({
      batchId: multiBatch.id,
      projectId: project.id,
      pullRequestId: pr142.id,
      headSha: pr142.headSha,
      outcome: "taken",
    });
    await rows.sources.create({
      batchId: multiBatch.id,
      projectId: project.id,
      pullRequestId: pr145.id,
      headSha: pr145.headSha,
      outcome: "skipped",
      reason: "Conflicts with main",
    });
    await rows.sources.create({
      batchId: multiBatch.id,
      projectId: project.id,
      pullRequestId: pr148.id,
      headSha: pr148.headSha,
      outcome: "taken",
    });

    const singleJob = await rows.jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "succeeded",
      prompt: "land-pull-requests",
      subjectType: "landing_batch",
      subjectId: singleBatch.id,
      input: { agent: "claude", timeoutSeconds: 1800 },
      queuedAt: "2026-12-17T10:00:00.000Z",
    });
    const multiJob = await rows.jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "running",
      prompt: "land-pull-requests",
      subjectType: "landing_batch",
      subjectId: multiBatch.id,
      input: { agent: "claude", timeoutSeconds: 1800 },
      queuedAt: "2026-12-17T10:05:00.000Z",
    });
    const regularJob = await rows.jobs.create({
      projectId: project.id,
      kind: "agent",
      status: "running",
      prompt: "work-loose-quests",
      input: { agent: "claude", timeoutSeconds: 1800 },
      queuedAt: "2026-12-17T10:10:00.000Z",
    });

    const controller = alepha.inject(HostJobController);
    const listed = (
      await controller.listProjectJobs.fetch(
        { params: { projectId: project.id }, query: { brief: true } },
        { user },
      )
    ).data.items;

    const byId = new Map(listed.map((it) => [it.id, it]));
    expect(byId.get(singleJob.id)?.landingBatchSummary).toEqual({
      total: 1,
      skipped: 0,
      numbers: [142],
    });
    expect(byId.get(multiJob.id)?.landingBatchSummary).toEqual({
      total: 3,
      skipped: 1,
      numbers: [142, 145, 148],
    });
    expect(byId.get(regularJob.id)?.landingBatchSummary).toBeUndefined();

    const singleRead = (
      await controller.getJob.fetch(
        { params: { jobId: multiJob.id } },
        { user },
      )
    ).data;
    expect(singleRead.landingBatchSummary).toEqual({
      total: 3,
      skipped: 1,
      numbers: [142, 145, 148],
    });
  });
});
