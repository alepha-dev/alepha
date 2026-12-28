import { generateKeyPairSync } from "node:crypto";

import {
  ForgePushWebhookService,
  GitHubDeliveryService,
  GitHubTransport,
  GitHubWebhookSignature,
  ProjectEventCatalogService,
  projectEvents,
} from "@lore/core/api";
import {
  githubDeliveries,
  hostJobs,
  jobKeys,
  projectRepositories,
} from "@lore/core/schemas";
import { MemoryGitHubTransport } from "@lore/core/testing";
import { QuestController } from "@lore/plan/api";
import { quests } from "@lore/plan/schemas";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class Rows {
  deliveries = $repository(githubDeliveries);
  jobs = $repository(hostJobs);
  keys = $repository(jobKeys);
  repositories = $repository(projectRepositories);
  quests = $repository(quests);
  events = $repository(projectEvents);
}

const SECRET = "webhook-secret";

const pkcs1 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const REPO = {
  id: 101,
  full_name: "acme/web",
  name: "web",
  owner: { login: "acme" },
};

/**
 * Commits attach themselves to their quests, and a failing run on the
 * default branch raises `workflow_run.failed` (#Q4367), driven by signed
 * deliveries over HTTP. Pull request deliveries are dropped (#E246).
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-github-trail-spec",
      GITHUB_APP_ID: "4242",
      GITHUB_APP_SLUG: "lore-acme",
      GITHUB_APP_CLIENT_ID: "Iv1.acme",
      GITHUB_APP_CLIENT_SECRET: "client-secret",
      GITHUB_APP_WEBHOOK_SECRET: SECRET,
      GITHUB_APP_PRIVATE_KEY: pkcs1,
    },
  });
  alepha.with({ provide: GitHubTransport, use: MemoryGitHubTransport });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);
  alepha.inject(TestEntityRepositories);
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
  const quest5 = await createTestQuest(alepha, project, { shortId: 5 });
  const quest12 = await createTestQuest(alepha, project, { shortId: 12 });

  const github = alepha.inject(MemoryGitHubTransport);
  github.on("POST", /^\/app\/installations\/7\/access_tokens$/, {
    status: 201,
    json: {
      token: "ghs_team",
      expires_at: "2099-01-01T00:00:00Z",
      permissions: {},
    },
  });
  const url = `${alepha.inject(NodeHttpServerProvider).hostname}/api/github/webhook`;
  const signer = alepha.inject(GitHubWebhookSignature);
  const pushes = alepha.inject(ForgePushWebhookService);
  let n = 0;
  const deliver = async (event: string, payload: Record<string, unknown>) => {
    const body = JSON.stringify({
      installation: { id: 7 },
      repository: REPO,
      ...payload,
    });
    const delivery = `d-${++n}`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": event,
        "x-github-delivery": delivery,
        "x-hub-signature-256": await signer.sign(body, SECRET),
      },
      body,
    });
    if (response.status !== 202) {
      throw new Error(`Delivery refused: ${response.status}`);
    }
    // Handle it here, or wait for the deferred task that claimed it.
    await alepha.inject(GitHubDeliveryService).handle(delivery);
    for (let i = 0; i < 200; i++) {
      const [row] = await rows.deliveries.findMany({
        where: { id: { eq: delivery } },
      });
      if (row && row.status !== "pending" && row.status !== "handling") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const questOf = async (id: number) => await rows.quests.findById(id);
  return {
    alepha,
    rows,
    project,
    quest5,
    quest12,
    deliver,
    questOf,
    pushes,
    github,
  };
};

describe("pushes from GitHub and GitLab", () => {
  it("attaches commits pushed to the default branch to the quests they name, only there", async ({
    expect,
  }) => {
    const ctx = await setup();
    const commit = (sha: string, message: string) => ({ id: sha, message });
    await ctx.deliver("push", {
      ref: "refs/heads/feature",
      commits: [commit("1".repeat(40), "wip #Q5")],
    });
    expect((await ctx.questOf(ctx.quest5.id))!.commits ?? []).toHaveLength(0);
    await ctx.deliver("push", {
      ref: "refs/heads/main",
      commits: [
        commit("2".repeat(40), "fix(web): the login redirect #Q5\n\nBody #Q12"),
        commit("3".repeat(40), "chore: nothing"),
      ],
    });
    expect((await ctx.questOf(ctx.quest5.id))!.commits).toEqual([
      expect.objectContaining({
        sha: "2".repeat(40),
        // The body's #Q12 kept in the subject (#Q5159): on #Q12's trail it
        // is #Q12's own commit, never a late link.
        message: "fix(web): the login redirect #Q5 (#Q12)",
        repo: "acme/web",
        source: "github",
      }),
    ]);
    expect((await ctx.questOf(ctx.quest12.id))!.commits).toHaveLength(1);
    // Redelivered: the same trail.
    await ctx.deliver("push", {
      ref: "refs/heads/main",
      commits: [commit("2".repeat(40), "fix(web): the login redirect #Q5")],
    });
    expect((await ctx.questOf(ctx.quest5.id))!.commits).toHaveLength(1);
  });

  it("signs a landing by the Lander when its job runs and the quest was landing before it (#Q5921)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const done = {
      acceptedAt: "2026-12-20T09:00:00.000Z",
      completedAt: "2026-12-20T09:00:00.000Z",
      completedBy: ctx.project.createdBy,
    };
    await ctx.rows.quests.updateById(ctx.quest5.id, {
      ...done,
      landingAt: "2026-12-20T09:00:00.000Z",
    });
    // Completed after the run started: not one it stacked.
    await ctx.rows.quests.updateById(ctx.quest12.id, {
      ...done,
      landingAt: "2026-12-20T11:00:00.000Z",
    });
    const job = await ctx.rows.jobs.create({
      projectId: ctx.project.id,
      kind: "agent",
      status: "running",
      bot: "lander",
      startedBy: ctx.project.createdBy,
      queuedAt: "2026-12-20T10:00:00.000Z",
      startedAt: "2026-12-20T10:00:00.000Z",
      input: {
        timeoutSeconds: 600,
        source: { mode: "write", branch: "lore/land" },
      },
    });
    await ctx.deliver("push", {
      ref: "refs/heads/main",
      commits: [
        { id: "4".repeat(40), message: "feat: one #Q5" },
        { id: "5".repeat(40), message: "feat: two #Q12" },
      ],
    });
    const landed = (await ctx.questOf(ctx.quest5.id))!;
    expect(landed.landingAt).toBeUndefined();
    expect(landed.history.at(-1)).toMatchObject({
      action: "landed",
      bot: { handle: "lander", jobId: job.id },
    });
    const later = (await ctx.questOf(ctx.quest12.id))!;
    expect(later.landingAt).toBeUndefined();
    expect(later.history.at(-1)?.action).toBe("landed");
    expect(later.history.at(-1)?.bot).toBeUndefined();
  });

  it("keeps a quest landing when a push only mentions it, and completes it when its commit lands cherry-picked (#Q6468)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const at = "2026-12-28T20:53:37.000Z";
    await ctx.rows.quests.updateById(ctx.quest5.id, {
      acceptedAt: at,
      completedAt: at,
      landingAt: at,
      branch: "b/98c7a39b",
    });
    // Its branch stays, before and after its copy lands.
    ctx.github.on("GET", /compare\/main\.\.\.b(\/|%2F)98c7a39b$/, {
      json: {
        ahead_by: 1,
        behind_by: 1,
        commits: [
          { sha: "a".repeat(40), commit: { message: "chore: cron (#Q5)" } },
        ],
      },
    });
    const mention = "chore: the rest (#Q12)\n\nLeft out: cron (#Q5).";
    ctx.github.on("GET", /compare\/b(\/|%2F)98c7a39b\.\.\.main$/, {
      json: {
        ahead_by: 1,
        behind_by: 1,
        commits: [{ sha: "6".repeat(40), commit: { message: mention } }],
      },
    });
    const push = (id: string, message: string) =>
      ctx.deliver("push", {
        ref: "refs/heads/main",
        commits: [{ id: id.repeat(40), message }],
      });
    await push("6", mention);
    expect((await ctx.questOf(ctx.quest5.id))!.landingAt).toBe(at);
    await push("7", "chore: cron (#Q5)");
    expect((await ctx.questOf(ctx.quest5.id))!.landingAt).toBeUndefined();
  });

  it("attaches a GitLab push's commits with GitLab as their source and the project's full path (#Q4971)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const [github] = await ctx.rows.repositories.findMany({});
    // One connection a project: the GitHub one goes.
    await ctx.rows.repositories.deleteById(github.id);
    const connection = await ctx.rows.repositories.create({
      id: crypto.randomUUID(),
      projectId: ctx.project.id,
      codeProvider: "gitlab",
      baseUrl: "https://gitlab.com",
      repositoryId: 101,
      owner: "acme/dept",
      name: "web",
      fullPath: "acme/dept/web",
      defaultBranch: "main",
      connectedAt: "2026-12-02T10:00:00.000Z",
    });
    await ctx.pushes.pushed({
      connection,
      ref: "refs/heads/main",
      commits: [{ sha: "4".repeat(40), message: "fix: the login #Q5" }],
    });
    expect((await ctx.questOf(ctx.quest5.id))!.commits).toEqual([
      expect.objectContaining({
        sha: "4".repeat(40),
        repo: "acme/dept/web",
        source: "gitlab",
      }),
    ]);
  });

  it("drops a pull request delivery: Lore attaches no pull request (#E246)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: {
        id: 9001,
        number: 118,
        title: "Fix the login redirect (#Q5)",
        body: "",
        state: "open",
        draft: false,
        merged: false,
        html_url: "https://github.com/acme/web/pull/118",
        user: { login: "alice", id: 555 },
        head: { ref: "fix/login", sha: "a".repeat(40) },
        base: { ref: "main" },
      },
    });
    const [delivery] = await ctx.rows.deliveries.findMany({});
    expect(delivery.status).toBe("dropped");
    expect((await ctx.questOf(ctx.quest5.id))!.pullRequests ?? []).toEqual([]);
  });
});

describe("CI events", () => {
  it("raises workflow_run.failed on the default branch only", async ({
    expect,
  }) => {
    const ctx = await setup();
    const run = (branch: string, conclusion: string) => ({
      action: "completed",
      workflow_run: {
        id: Math.floor(Math.random() * 1e6),
        name: "Verify",
        conclusion,
        head_branch: branch,
        html_url: "https://github.com/acme/web/actions/runs/1",
        head_sha: "a".repeat(40),
      },
    });
    await ctx.deliver("workflow_run", run("feature", "failure"));
    await ctx.deliver("workflow_run", run("main", "success"));
    await ctx.deliver("workflow_run", run("main", "failure"));
    const failed = await ctx.rows.events.findMany({
      where: { name: { eq: "workflow_run.failed" } },
    });
    expect(failed).toHaveLength(1);
    expect(failed[0].fields).toMatchObject({
      branch: "main",
      workflow: "Verify",
    });
  });

  it("never takes a fork's run for the repository's own", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("workflow_run", {
      action: "completed",
      workflow_run: {
        id: 77,
        name: "Verify",
        conclusion: "failure",
        head_branch: "main",
        head_repository: { id: 999 },
        html_url: "https://github.com/acme/web/actions/runs/77",
        head_sha: "b".repeat(40),
      },
    });
    expect(
      await ctx.rows.events.findMany({
        where: { name: { eq: "workflow_run.failed" } },
      }),
    ).toHaveLength(0);
  });

  it("lists workflow_run.failed only for a connected project", async ({
    expect,
  }) => {
    const ctx = await setup();
    const catalog = ctx.alepha.inject(ProjectEventCatalogService);
    const listed = async () =>
      (await catalog.describe(ctx.project.id)).map((it) => it.name);
    expect(await listed()).toContain("workflow_run.failed");
    expect(await listed()).not.toContain("pull_request.opened");
    await ctx.rows.repositories.deleteMany({});
    expect(await listed()).not.toContain("workflow_run.failed");
  });
});

describe("landing (#Q5099)", () => {
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const member = (ctx: Ctx) => ({
    id: ctx.project.createdBy!,
    roles: ["user"],
  });
  const quests = (ctx: Ctx) => ctx.alepha.inject(QuestController);
  const status = async (ctx: Ctx, id: number) =>
    (
      await quests(ctx).getQuestById.run(
        { params: { id } },
        { user: member(ctx) },
      )
    ).metadata.status;
  const complete = async (ctx: Ctx, id: number) => {
    await quests(ctx).acceptQuest.run(
      { params: { id } },
      { user: member(ctx) },
    );
    await quests(ctx).completeQuest.run(
      { params: { id }, body: {} },
      { user: member(ctx) },
    );
  };

  it("marks landed by hand for a member, never for an agent job's key", async ({
    expect,
  }) => {
    const ctx = await setup();
    await complete(ctx, ctx.quest5.id);
    // Its branch waits to land.
    await ctx.rows.quests.updateById(ctx.quest5.id, {
      landingAt: new Date().toISOString(),
    });

    const apiKeyId = crypto.randomUUID();
    await ctx.rows.keys.create({
      apiKeyId,
      jobId: crypto.randomUUID(),
      projectId: ctx.project.id,
      userId: ctx.project.createdBy!,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await expect(
      quests(ctx).markQuestLanded.run(
        { params: { id: ctx.quest5.id } },
        {
          user: {
            ...member(ctx),
            credential: { type: "api-key", id: apiKeyId },
          } as any,
        },
      ),
    ).rejects.toThrow(/agent job cannot mark work landed/);
    expect(await status(ctx, ctx.quest5.id)).toBe("landing");

    const marked = await quests(ctx).markQuestLanded.run(
      { params: { id: ctx.quest5.id } },
      { user: member(ctx) },
    );
    expect(marked.metadata.status).toBe("completed");
    // A completed quest is not landing: marking it again is refused.
    await expect(
      quests(ctx).markQuestLanded.run(
        { params: { id: ctx.quest5.id } },
        { user: member(ctx) },
      ),
    ).rejects.toThrow(/not landing/);
  });
});
