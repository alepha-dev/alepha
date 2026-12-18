import { generateKeyPairSync } from "node:crypto";

import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { landingBatches } from "../src/api/entities/landingBatches.ts";
import { landingBatchSources } from "../src/api/entities/landingBatchSources.ts";
import { projectRepositories } from "../src/api/entities/projectRepositories.ts";
import { pullRequests } from "../src/api/entities/pullRequests.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { GitHubTransport } from "../src/api/services/GitHubTransport.ts";
import { JobPullRequestApp } from "../src/api/services/JobPullRequestApp.ts";
import { LandingBatchService } from "../src/api/services/LandingBatchService.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";
import { MemoryGitHubTransport } from "../src/testing/MemoryGitHubTransport.ts";

class Rows {
  repositories = $repository(projectRepositories);
  pullRequests = $repository(pullRequests);
  batches = $repository(landingBatches);
  sources = $repository(landingBatchSources);
}

const pkcs1 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-landing-batches-spec",
      GITHUB_APP_ID: "4242",
      GITHUB_APP_SLUG: "lore-acme",
      GITHUB_APP_CLIENT_ID: "Iv1.acme",
      GITHUB_APP_CLIENT_SECRET: "client-secret",
      GITHUB_APP_WEBHOOK_SECRET: "webhook-secret",
      GITHUB_APP_PRIVATE_KEY: pkcs1,
    },
  });
  alepha.with({ provide: GitHubTransport, use: MemoryGitHubTransport });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreCoreApi);
  alepha.inject(CoreTestEntities);
  const rows = alepha.inject(Rows);
  await alepha.start();

  const project = await createTestProject(alepha, { title: "Acme web" });
  await rows.repositories.create({
    id: crypto.randomUUID(),
    projectId: project.id,
    installationId: 7,
    repositoryId: 101,
    owner: "acme",
    name: "web",
    fullPath: "acme/web",
    defaultBranch: "main",
    connectedBy: project.createdBy,
    connectedAt: "2026-11-28T10:00:00.000Z",
  });
  let n = 0;
  const pullRequest = async (headRef = `lore/q${++n}`) =>
    await rows.pullRequests.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      repositoryId: 101,
      repository: "acme/web",
      externalId: 9000 + n,
      number: n,
      title: `PR ${n}`,
      url: `https://github.com/acme/web/pull/${n}`,
      headRef,
      baseRef: "main",
      headSha: "a".repeat(40),
      state: "open",
      checks: "passing",
      review: "none",
    });

  const github = alepha.inject(MemoryGitHubTransport);
  github.on("POST", /^\/app\/installations\/7\/access_tokens$/, {
    status: 201,
    json: {
      token: "ghs_merge",
      expires_at: "2099-01-01T00:00:00Z",
      permissions: {},
    },
  });

  return {
    alepha,
    rows,
    project,
    pullRequest,
    github,
    batches: alepha.inject(LandingBatchService),
    app: alepha.inject(JobPullRequestApp),
  };
};

describe("Landing batches (#Q5106)", () => {
  it("refuses a second open batch for a project, and frees the claim once the first ends", async ({
    expect,
  }) => {
    const { project, pullRequest, batches } = await setup();
    const a = await pullRequest();
    const b = await pullRequest();
    const first = await batches.open(project.id, [
      { pullRequestId: a.id, headSha: a.headSha, questIds: [12] },
    ]);
    expect(first?.batch.status).toBe("open");
    expect(first?.sources[0]?.questIds).toEqual([12]);

    // Two at once: the unique claim answers one batch, never two.
    const [x, y] = await Promise.all([
      batches.open(project.id, [{ pullRequestId: b.id, headSha: b.headSha }]),
      batches.open(project.id, [{ pullRequestId: b.id, headSha: b.headSha }]),
    ]);
    expect(x).toBeUndefined();
    expect(y).toBeUndefined();
    expect((await batches.openOf(project.id))?.id).toBe(first!.batch.id);

    const ended = await batches.end(first!.batch.id, "abandoned", "no host");
    expect(ended?.status).toBe("abandoned");
    expect(ended?.openProjectId ?? undefined).toBeUndefined();
    // A second end acts on nothing.
    expect(await batches.end(first!.batch.id, "merged")).toBeUndefined();

    const next = await batches.open(project.id, [
      { pullRequestId: b.id, headSha: b.headSha },
    ]);
    expect(next?.batch.status).toBe("open");
  });

  it("holds a source only while its batch is open", async ({ expect }) => {
    const { project, pullRequest, batches } = await setup();
    const a = await pullRequest();
    expect(await batches.holding(a.id)).toBeUndefined();
    const opened = await batches.open(project.id, [
      { pullRequestId: a.id, headSha: a.headSha },
    ]);
    expect((await batches.holding(a.id))?.id).toBe(opened!.batch.id);
    await batches.end(opened!.batch.id, "closed");
    expect(await batches.holding(a.id)).toBeUndefined();
  });

  it("marks the sources not skipped landed when the batch merges", async ({
    expect,
  }) => {
    const { project, pullRequest, batches } = await setup();
    const a = await pullRequest();
    const b = await pullRequest();
    const opened = await batches.open(project.id, [
      { pullRequestId: a.id, headSha: a.headSha },
      { pullRequestId: b.id, headSha: b.headSha },
    ]);
    await batches.skip(opened!.batch.id, b.id, "conflicts with #1");
    await batches.end(opened!.batch.id, "merged");
    const sources = await batches.sourcesOf(opened!.batch.id);
    expect(sources.map((it) => [it.pullRequestId, it.outcome])).toEqual([
      [a.id, "landed"],
      [b.id, "skipped"],
    ]);
  });

  it("knows a skip per head sha, until a member clears it", async ({
    expect,
  }) => {
    const { project, pullRequest, batches } = await setup();
    const a = await pullRequest();
    const opened = await batches.open(project.id, [
      { pullRequestId: a.id, headSha: a.headSha },
    ]);
    // Not a source of that batch: nothing recorded.
    const other = await pullRequest();
    expect(
      await batches.skip(opened!.batch.id, other.id, "not ours"),
    ).toBeUndefined();

    const skipped = await batches.skip(opened!.batch.id, a.id, "too hard");
    expect(skipped?.outcome).toBe("skipped");
    expect(skipped?.reason).toBe("too hard");
    expect(await batches.skippedAt(a.id, a.headSha)).toBe(true);
    // A new push moves the head: the skip no longer applies.
    expect(await batches.skippedAt(a.id, "b".repeat(40))).toBe(false);

    await batches.clearSkip(a.id);
    expect(await batches.skippedAt(a.id, a.headSha)).toBe(false);
    const [source] = await batches.sourcesOf(opened!.batch.id);
    expect(source?.outcome).toBe("skipped");
    expect(source?.reason).toBe("too hard");
  });

  it("counts landing runs and refuses one past the bound", async ({
    expect,
  }) => {
    const { project, pullRequest, batches } = await setup();
    const a = await pullRequest();
    const opened = await batches.open(project.id, [
      { pullRequestId: a.id, headSha: a.headSha },
    ]);
    const id = opened!.batch.id;
    const jobId = crypto.randomUUID();
    expect(await batches.rerun(id, jobId)).toBe(true);
    expect((await batches.ofJob(jobId))?.id).toBe(id);
    expect(await batches.rerun(id)).toBe(true);
    expect(await batches.rerun(id)).toBe(true);
    expect(await batches.rerun(id)).toBe(false);
    const read = await batches.get(id);
    expect(read?.batch.runs).toBe(LandingBatchService.MAX_RUNS);
    // A counted run clears the job of the run before: until its own job is
    // recorded, the batch reads as a start in flight.
    expect(read?.batch.jobId).toBeUndefined();
    expect(await batches.ofJob(jobId)).toBeUndefined();

    await batches.end(id, "abandoned");
    const b = await pullRequest();
    const next = await batches.open(project.id, [
      { pullRequestId: b.id, headSha: b.headSha },
    ]);
    await batches.end(next!.batch.id, "closed");
    expect(await batches.rerun(next!.batch.id)).toBe(false);
  });
});

describe("The App's pull request verbs (#Q5106)", () => {
  it("comments on, closes and deletes the branch of a pull request, with the merge permissions on the connected repository", async ({
    expect,
  }) => {
    const { project, github, app } = await setup();
    github.on("POST", /^\/repos\/acme\/web\/issues\/7\/comments$/, {
      status: 201,
      json: { id: 1 },
    });
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/7$/, {
      json: { number: 7, state: "closed" },
    });
    github.on("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/lore\/q7$/, {
      status: 204,
    });

    await app.comment(project.id, 7, "Landed in #9.");
    await app.close(project.id, 7);
    await app.deleteBranch(project.id, "lore/q7");

    const [token] = github.sent(
      "POST",
      /^\/app\/installations\/7\/access_tokens$/,
    );
    expect(JSON.parse(token!.body!)).toEqual({
      repository_ids: [101],
      permissions: {
        metadata: "read",
        contents: "write",
        pull_requests: "write",
        workflows: "write",
      },
    });
    const [comment] = github.sent(
      "POST",
      /^\/repos\/acme\/web\/issues\/7\/comments$/,
    );
    expect(JSON.parse(comment!.body!)).toEqual({ body: "Landed in #9." });
    expect(comment?.headers?.authorization).toBe("Bearer ghs_merge");
    const [close] = github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/7$/);
    expect(JSON.parse(close!.body!)).toEqual({ state: "closed" });
    expect(
      github.sent("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/lore\/q7$/),
    ).toHaveLength(1);
  });

  it("deletes a job's branch only, never lore/land, and takes a branch already gone as deleted", async ({
    expect,
  }) => {
    const { project, github, app } = await setup();
    await expect(app.deleteBranch(project.id, "main")).rejects.toThrow(
      /only a job's branch/,
    );
    await expect(app.deleteBranch(project.id, "lore/land")).rejects.toThrow(
      /only a job's branch/,
    );
    github.on("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/lore\/q8$/, {
      status: 422,
      json: { message: "Reference does not exist" },
    });
    await app.deleteBranch(project.id, "lore/q8");
    expect(
      github.sent("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\//),
    ).toHaveLength(1);
  });

  it("turns on auto-merge through GraphQL with the node id read now, and answers GitHub's refusal", async ({
    expect,
  }) => {
    const { project, github, app } = await setup();
    github.on("GET", /^\/repos\/acme\/web\/pulls\/7$/, {
      json: { number: 7, node_id: "PR_kwDO7" },
    });
    let refuse = false;
    github.on("POST", /^\/graphql$/, () =>
      refuse
        ? {
            json: {
              errors: [
                {
                  message:
                    "Pull request Auto merge is not allowed for this repository",
                },
              ],
            },
          }
        : {
            json: {
              data: {
                enablePullRequestAutoMerge: { pullRequest: { number: 7 } },
              },
            },
          },
    );

    expect(await app.enableAutoMerge(project.id, 7)).toEqual({
      enabled: true,
    });
    const [call] = github.sent("POST", /^\/graphql$/);
    const body = JSON.parse(call!.body!);
    expect(body.variables).toEqual({ id: "PR_kwDO7" });
    expect(body.query).toContain("enablePullRequestAutoMerge");
    expect(body.query).toContain("mergeMethod: REBASE");

    refuse = true;
    expect(await app.enableAutoMerge(project.id, 7)).toEqual({
      enabled: false,
      refusal: "Pull request Auto merge is not allowed for this repository",
    });
  });

  it("refuses a project with no connected repository", async ({ expect }) => {
    const { alepha, app } = await setup();
    const other = await createTestProject(alepha, { title: "Unplugged" });
    await expect(app.comment(other.id, 1, "hi")).rejects.toThrow(
      /not connected to a repository/,
    );
  });
});
