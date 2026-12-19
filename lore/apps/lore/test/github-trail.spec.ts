import { generateKeyPairSync } from "node:crypto";

import {
  GitHubDeliveryService,
  GitHubTransport,
  GitHubWebhookHandlers,
  GitHubWebhookSignature,
  JobPullRequestLander,
  LandingBatchService,
  ProjectEventCatalogService,
  projectEvents,
  PullRequestController,
  PromptRegistry,
  PullRequestStateService,
} from "@lore/core/api";
import { JobTools } from "@lore/core/mcp";
import {
  githubDeliveries,
  hostJobs,
  jobKeys,
  landingBatches,
  machines,
  projectRepositories,
  pullRequests,
  type RepositoryKey,
} from "@lore/core/schemas";
import { MemoryGitHubTransport } from "@lore/core/testing";
import {
  EpicController,
  QuestController,
  QuestLandingService,
} from "@lore/plan/api";
import { EpicTools, QuestTools } from "@lore/plan/mcp";
import { quests } from "@lore/plan/schemas";
import { JobPullRequestAttention } from "@lore/prompts/api";
import {
  Alepha,
  AlephaError,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestEpic,
  createTestProject,
  createTestQuest,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class Rows {
  deliveries = $repository(githubDeliveries);
  keys = $repository(jobKeys);
  repositories = $repository(projectRepositories);
  pullRequests = $repository(pullRequests);
  batches = $repository(landingBatches);
  quests = $repository(quests);
  events = $repository(projectEvents);
}

class JobRows {
  machines = $repository(machines);
  jobs = $repository(hostJobs);
}

/**
 * Holds every check delivery after its read of the head's rows until
 * `racing` of them have read, so each computes its patch from the same row:
 * the interleaving two concurrent deliveries can produce, made certain
 * (#Q5090). The read again after a lost write is not held.
 */
class RacingStates extends PullRequestStateService {
  racing = 0;
  protected arrived: Array<() => void> = [];

  protected override async heads(key: RepositoryKey, sha: string) {
    const rows = await super.heads(key, sha);
    if (this.racing > 0) {
      await new Promise<void>((resolve) => {
        this.arrived.push(resolve);
        if (this.arrived.length >= this.racing) {
          for (const release of this.arrived) release();
          this.arrived = [];
          this.racing = 0;
        }
      });
    }
    return rows;
  }
}

/**
 * Holds the next pull request read until released (#Q5092): a synchronize
 * that read the row before a check moved it, and writes after.
 */
class SlowReadStates extends PullRequestStateService {
  hold?: { reached: () => void; release: Promise<void> };

  override async byNumber(key: RepositoryKey, number: number) {
    const row = await super.byNumber(key, number);
    const hold = this.hold;
    if (hold) {
      this.hold = undefined;
      hold.reached();
      await hold.release;
    }
    return row;
  }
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
 * Commits and pull requests attach themselves to their quests and carry
 * GitHub's state (#Q4367), driven by signed deliveries over HTTP.
 */
const setup = async (
  options: { states?: typeof PullRequestStateService } = {},
) => {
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
  if (options.states) {
    alepha.with({ provide: PullRequestStateService, use: options.states });
  }
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);
  alepha.inject(TestEntityRepositories);
  const rows = alepha.inject(Rows);
  alepha.inject(JobRows);
  alepha.inject(EpicTools);
  alepha.inject(QuestTools);
  const violations = alepha.inject(RuntimeViolationRecorder);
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
  const quest7 = await createTestQuest(alepha, project, { shortId: 7 });
  const quest12 = await createTestQuest(alepha, project, { shortId: 12 });
  const epic = await createTestEpic(alepha, project, { number: 3 });

  // The team, by default: every author writes to the repository, and the
  // App's bot is `lore-acme[bot]`. A case narrows it with its own route.
  const github = alepha.inject(MemoryGitHubTransport);
  github.on("POST", /^\/app\/installations\/7\/access_tokens$/, {
    status: 201,
    json: {
      token: "ghs_team",
      expires_at: "2099-01-01T00:00:00Z",
      permissions: {},
    },
  });
  github.on("GET", /^\/users\/lore-acme\[bot\]$/, {
    json: { id: 123456, login: "lore-acme[bot]" },
  });
  const url = `${alepha.inject(NodeHttpServerProvider).hostname}/api/github/webhook`;
  const signer = alepha.inject(GitHubWebhookSignature);
  const states = alepha.inject(PullRequestStateService);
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
  const pr = (over: Record<string, unknown> = {}) => ({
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
    ...over,
  });
  const row = async () =>
    (await rows.pullRequests.findMany({ where: { number: { eq: 118 } } }))[0];
  const questOf = async (id: number) => await rows.quests.findById(id);
  const added = async () =>
    (
      await rows.events.findMany({
        where: { name: { eq: "pull_request.added" } },
      })
    ).length;
  return {
    alepha,
    rows,
    project,
    quest5,
    quest7,
    quest12,
    epic,
    deliver,
    pr,
    row,
    questOf,
    added,
    states,
    github,
    violations,
  };
};

describe("pull requests from GitHub", () => {
  it("attaches a pull request naming #Q5 to the quest, with its state, once", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr(),
    });
    expect(await ctx.row()).toMatchObject({
      state: "open",
      checks: "pending",
      review: "none",
      title: "Fix the login redirect (#Q5)",
      headRef: "fix/login",
    });
    const quest = await ctx.questOf(ctx.quest5.id);
    expect(quest!.pullRequests).toEqual([
      expect.objectContaining({
        url: "https://github.com/acme/web/pull/118",
        number: 118,
        source: "github",
      }),
    ]);
    expect(await ctx.added()).toBe(1);

    // An edit, a redelivery, and the hand-written tool: still one record,
    // still one event.
    await ctx.deliver("pull_request", {
      action: "edited",
      pull_request: ctx.pr(),
    });
    await ctx.alepha.inject(QuestController).addQuestPullRequest.fetch(
      {
        params: { id: ctx.quest5.id },
        body: { url: "https://github.com/acme/web/pull/118", number: 118 },
      },
      { user: { id: ctx.project.createdBy!, roles: ["user"] } },
    );
    expect((await ctx.questOf(ctx.quest5.id))!.pullRequests).toHaveLength(1);
    expect(await ctx.added()).toBe(1);
  });

  it("reads #E3 and a lore/q7 branch, never a bare #12", async ({ expect }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({
        title: "Part of #E3, see #12",
        head: { ref: "lore/q7", sha: "b".repeat(40) },
      }),
    });
    expect((await ctx.questOf(ctx.quest7.id))!.pullRequests).toHaveLength(1);
    expect(
      (await ctx.questOf(ctx.quest12.id))!.pullRequests ?? [],
    ).toHaveLength(0);
    expect((await ctx.questOf(ctx.quest5.id))!.pullRequests ?? []).toHaveLength(
      0,
    );
  });

  it("follows draft, ready, merged and closed", async ({ expect }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ draft: true }),
    });
    expect((await ctx.row())!.state).toBe("draft");
    await ctx.deliver("pull_request", {
      action: "ready_for_review",
      pull_request: ctx.pr(),
    });
    expect((await ctx.row())!.state).toBe("open");
    await ctx.deliver("pull_request", {
      action: "enqueued",
      pull_request: ctx.pr(),
    });
    expect((await ctx.row())!.queued).toBe(true);
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({
        state: "closed",
        merged: true,
        merged_at: "2026-11-28T12:00:00Z",
      }),
    });
    expect(await ctx.row()).toMatchObject({ state: "merged", queued: false });

    const other = await setup();
    await other.deliver("pull_request", {
      action: "opened",
      pull_request: other.pr(),
    });
    await other.deliver("pull_request", {
      action: "closed",
      pull_request: other.pr({ state: "closed" }),
    });
    expect((await other.row())!.state).toBe("closed");
  });

  it("rolls up checks: red, then a new head resets to pending, then green; a failing status counts", async ({
    expect,
  }) => {
    const ctx = await setup();
    const head = "a".repeat(40);
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr(),
    });
    await ctx.deliver("check_run", {
      action: "completed",
      check_run: {
        id: 1,
        name: "test",
        head_sha: head,
        status: "completed",
        conclusion: "failure",
        html_url: "https://github.com/acme/web/actions/runs/1",
        check_suite: { id: 10 },
      },
    });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 10,
        head_sha: head,
        status: "completed",
        conclusion: "failure",
      },
    });
    expect(await ctx.row()).toMatchObject({
      checks: "failing",
      failingChecks: [
        {
          id: 1,
          name: "test",
          url: "https://github.com/acme/web/actions/runs/1",
        },
      ],
    });

    const next = "c".repeat(40);
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({ head: { ref: "fix/login", sha: next } }),
    });
    expect(await ctx.row()).toMatchObject({
      checks: "pending",
      failingChecks: [],
    });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 11,
        head_sha: next,
        status: "completed",
        conclusion: "success",
      },
    });
    expect((await ctx.row())!.checks).toBe("passing");

    await ctx.deliver("status", {
      sha: next,
      context: "ci/legacy",
      state: "failure",
    });
    expect((await ctx.row())!.checks).toBe("failing");
    await ctx.deliver("status", {
      sha: next,
      context: "ci/legacy",
      state: "success",
    });
    expect((await ctx.row())!.checks).toBe("passing");
  });

  it("keeps every suite when deliveries for one head are handled at once (#Q5090)", async ({
    expect,
  }) => {
    const ctx = await setup({ states: RacingStates });
    const head = "a".repeat(40);
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr(),
    });
    const connection = (await ctx.rows.repositories.findMany({}))[0]!;
    const handlers = ctx.alepha.inject(GitHubWebhookHandlers);
    const handle = (event: string, payload: Record<string, unknown>) =>
      Promise.all(
        handlers.handlersOf(event).map((it) =>
          it.handle({
            delivery: crypto.randomUUID(),
            event,
            action: "completed",
            installationId: 7,
            payload,
            connection,
          }),
        ),
      );
    const suite = (id: number) =>
      handle("check_suite", {
        check_suite: {
          id,
          head_sha: head,
          status: "completed",
          conclusion: "success",
        },
      });
    // A run of suite 11 races 11's own completion, and two suites complete
    // at once: all four read the row before any of them writes.
    (ctx.states as RacingStates).racing = 4;
    await Promise.all([
      suite(10),
      handle("check_run", {
        check_run: {
          id: 2,
          name: "test",
          head_sha: head,
          status: "completed",
          conclusion: "failure",
          check_suite: { id: 11 },
        },
      }),
      suite(11),
      suite(12),
    ]);
    const row = await ctx.row();
    expect(row!.suites).toEqual({
      "10": "completed:success",
      "11": "completed:success",
      "12": "completed:success",
    });
    expect(row!.checks).toBe("passing");
    expect(row!.failingChecks!.map((it) => it.name)).toEqual(["test"]);
  });

  it("counts a check of a new head delivered before the synchronize that moves the row to it, and never moves a row back to an older head (#Q5092)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const head = "a".repeat(40);
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:00:00Z" }),
    });
    const next = "c".repeat(40);
    const named = (sha: string) => [
      { number: 118, head: { ref: "fix/login", sha }, base: { ref: "main" } },
    ];
    // The new head's only suite completes, and its delivery is handled
    // before the synchronize.
    await ctx.deliver("check_run", {
      action: "completed",
      check_run: {
        id: 3,
        name: "test",
        head_sha: next,
        status: "completed",
        conclusion: "success",
        completed_at: "2026-12-13T10:05:00Z",
        check_suite: { id: 11 },
        pull_requests: named(next),
      },
    });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 11,
        head_sha: next,
        status: "completed",
        conclusion: "success",
        updated_at: "2026-12-13T10:05:00Z",
        pull_requests: named(next),
      },
    });
    expect(await ctx.row()).toMatchObject({
      headSha: next,
      checks: "passing",
      suites: { "11": "completed:success" },
    });
    // A check of the old head GitHub stamped after the row's last pull
    // request event, but before the check that moved it, delivered late:
    // the row stays on its head.
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 9,
        head_sha: head,
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-13T10:03:00Z",
        pull_requests: named(head),
      },
    });
    expect(await ctx.row()).toMatchObject({
      headSha: next,
      checks: "passing",
    });
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: next },
        updated_at: "2026-12-13T10:01:00Z",
      }),
    });
    expect(await ctx.row()).toMatchObject({
      headSha: next,
      checks: "passing",
      suites: { "11": "completed:success" },
    });

    // A suite of the old head, delivered late: GitHub stamped it before the
    // row's last update, so the row stays on its head.
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 10,
        head_sha: head,
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-13T09:59:00Z",
        pull_requests: named(head),
      },
    });
    expect(await ctx.row()).toMatchObject({
      headSha: next,
      checks: "passing",
    });

    // A check naming no pull request at its head moves nothing either.
    const other = "d".repeat(40);
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 12,
        head_sha: other,
        status: "completed",
        conclusion: "success",
        updated_at: "2026-12-13T11:00:00Z",
        pull_requests: named(next),
      },
    });
    expect((await ctx.row())!.headSha).toBe(next);
  });

  it("keeps a check that moved the row to its head while a synchronize that read the old head was still writing (#Q5092)", async ({
    expect,
  }) => {
    const ctx = await setup({ states: SlowReadStates });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:00:00Z" }),
    });
    const next = "c".repeat(40);
    const connection = (await ctx.rows.repositories.findMany({}))[0]!;
    const handlers = ctx.alepha.inject(GitHubWebhookHandlers);
    const handle = (
      event: string,
      action: string,
      payload: Record<string, unknown>,
    ) =>
      Promise.all(
        handlers.handlersOf(event).map((it) =>
          it.handle({
            delivery: crypto.randomUUID(),
            event,
            action,
            installationId: 7,
            payload,
            connection,
          }),
        ),
      );
    let release!: () => void;
    const reached = new Promise<void>((resolve) => {
      (ctx.states as SlowReadStates).hold = {
        reached: resolve,
        release: new Promise<void>((done) => {
          release = done;
        }),
      };
    });
    // The synchronize reads the row on the old head, and waits.
    const synchronize = handle("pull_request", "synchronize", {
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: next },
        updated_at: "2026-12-13T10:01:00Z",
      }),
    });
    await reached;
    // The new head's only suite completes, moves the row and counts.
    await handle("check_suite", "completed", {
      check_suite: {
        id: 11,
        head_sha: next,
        status: "completed",
        conclusion: "success",
        updated_at: "2026-12-13T10:05:00Z",
        pull_requests: [
          {
            number: 118,
            head: { ref: "fix/login", sha: next },
            base: { ref: "main" },
          },
        ],
      },
    });
    release();
    await synchronize;
    expect(await ctx.row()).toMatchObject({
      headSha: next,
      checks: "passing",
      suites: { "11": "completed:success" },
    });
  });

  it("never moves a row back to an older head on a late synchronize: pushes B then C, both delivered after C's check (#Q5096)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:00:00Z" }),
    });
    const b = "b".repeat(40);
    const c = "c".repeat(40);
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 11,
        head_sha: c,
        status: "completed",
        conclusion: "success",
        updated_at: "2026-12-13T10:05:00Z",
        pull_requests: [
          { number: 118, head: { ref: "fix/login", sha: c }, base: {} },
        ],
      },
    });
    expect(await ctx.row()).toMatchObject({ headSha: c, checks: "passing" });

    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: b },
        updated_at: "2026-12-13T10:01:00Z",
      }),
    });
    expect(await ctx.row()).toMatchObject({
      headSha: c,
      checks: "passing",
      suites: { "11": "completed:success" },
      githubUpdatedAt: "2026-12-13T10:05:00Z",
    });
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: c },
        updated_at: "2026-12-13T10:02:00Z",
      }),
    });
    expect(await ctx.row()).toMatchObject({
      headSha: c,
      checks: "passing",
      suites: { "11": "completed:success" },
    });

    // A later push still moves it.
    const d = "d".repeat(40);
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: d },
        updated_at: "2026-12-13T10:06:00Z",
      }),
    });
    expect(await ctx.row()).toMatchObject({
      headSha: d,
      checks: "pending",
      suites: {},
      githubUpdatedAt: "2026-12-13T10:06:00Z",
    });
  });

  it("never reopens a merged row on a late synchronize from before the merge (#Q5105)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:00:00Z" }),
    });
    await ctx.deliver("pull_request", {
      action: "enqueued",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:02:00Z" }),
    });
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({
        state: "closed",
        merged: true,
        merged_at: "2026-12-13T10:05:00Z",
        title: "Fix the login #Q5, merged",
        mergeable_state: "clean",
        updated_at: "2026-12-13T10:05:00Z",
      }),
    });
    const merged = await ctx.row();
    expect(merged).toMatchObject({
      state: "merged",
      queued: false,
      mergeableState: "clean",
    });

    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: "b".repeat(40) },
        title: "Fix the login #Q5, older title",
        mergeable_state: "blocked",
        updated_at: "2026-12-13T10:01:00Z",
      }),
    });
    expect(await ctx.row()).toMatchObject({
      state: "merged",
      queued: false,
      title: merged!.title,
      headSha: merged!.headSha,
      mergeableState: "clean",
      githubUpdatedAt: "2026-12-13T10:05:00Z",
    });
    const events = (
      await ctx.rows.events.findMany({
        where: { name: { startsWith: "pull_request." } },
      })
    ).map((it) => it.name);
    expect(events.filter((it) => it === "pull_request.opened")).toHaveLength(1);
    expect(events).toContain("pull_request.merged");

    // What does not depend on order is still written: a requested review.
    await ctx.deliver("pull_request", {
      action: "review_requested",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:03:00Z" }),
    });
    expect(await ctx.row()).toMatchObject({
      state: "merged",
      review: "requested",
    });

    // A delivery of the merge's own second is not older: it writes.
    await ctx.deliver("pull_request", {
      action: "reopened",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:05:00Z" }),
    });
    expect((await ctx.row())!.state).toBe("open");
  });

  it("writes a read of GitHub now over a row a check stamped later than the pull request's own updated_at (#Q5105)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:00:00Z" }),
    });
    const c = "c".repeat(40);
    // The check of a new head, stamped after the push it belongs to.
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 11,
        head_sha: c,
        status: "completed",
        conclusion: "success",
        updated_at: "2026-12-13T10:05:00Z",
        pull_requests: [
          { number: 118, head: { ref: "fix/login", sha: c }, base: {} },
        ],
      },
    });
    expect((await ctx.row())!.githubUpdatedAt).toBe("2026-12-13T10:05:00Z");

    // The lander's refresh: GitHub's word now, stamped with the push.
    const [connection] = await ctx.rows.repositories.findMany({});
    await ctx.states.upsertFrom(
      connection!,
      ctx.pr({
        head: { ref: "fix/login", sha: c },
        mergeable_state: "dirty",
        updated_at: "2026-12-13T10:01:00Z",
      }),
      { event: "pull_request", action: "refreshed", silent: true },
    );
    expect(await ctx.row()).toMatchObject({
      state: "open",
      headSha: c,
      mergeableState: "dirty",
      githubUpdatedAt: "2026-12-13T10:05:00Z",
    });
  });

  it("counts a commit status of a new head delivered before the synchronize, read once from GitHub on the move (#Q5096)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:00:00Z" }),
    });
    const next = "c".repeat(40);
    // Delivered before the synchronize: no row has its head, it is dropped.
    await ctx.deliver("status", {
      sha: next,
      context: "ci/legacy",
      state: "failure",
    });
    expect((await ctx.row())!.statuses ?? {}).toEqual({});
    ctx.github.on(
      "GET",
      new RegExp(`^/repos/acme/web/commits/${next}/statuses$`),
      {
        json: [
          { context: "ci/legacy", state: "failure" },
          { context: "ci/legacy", state: "pending" },
          { context: "ci/lint", state: "success" },
        ],
      },
    );
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: next },
        updated_at: "2026-12-13T10:01:00Z",
      }),
    });
    expect(await ctx.row()).toMatchObject({
      headSha: next,
      checks: "failing",
      statuses: { "ci/legacy": "failure", "ci/lint": "success" },
    });
    // The opened delivery read its own head's, once.
    const sent = () =>
      ctx.github.sent(
        "GET",
        new RegExp(`^/repos/acme/web/commits/${next}/statuses$`),
      ).length;
    expect(sent()).toBe(1);

    // A delivery on the same head reads nothing, and neither does a read.
    await ctx.deliver("pull_request", {
      action: "edited",
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: next },
        updated_at: "2026-12-13T10:02:00Z",
      }),
    });
    await ctx.states.ofProject(ctx.project.id);
    expect(sent()).toBe(1);
  });

  it("counts a commit status delivered before the check that moves the row to its head, then its synchronize (#Q5096)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ updated_at: "2026-12-13T10:00:00Z" }),
    });
    const next = "c".repeat(40);
    await ctx.deliver("status", {
      sha: next,
      context: "ci/legacy",
      state: "failure",
    });
    ctx.github.on(
      "GET",
      new RegExp(`^/repos/acme/web/commits/${next}/statuses$`),
      {
        json: [{ context: "ci/legacy", state: "failure" }],
      },
    );
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 11,
        head_sha: next,
        status: "completed",
        conclusion: "success",
        updated_at: "2026-12-13T10:05:00Z",
        pull_requests: [
          { number: 118, head: { ref: "fix/login", sha: next }, base: {} },
        ],
      },
    });
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({
        head: { ref: "fix/login", sha: next },
        updated_at: "2026-12-13T10:01:00Z",
      }),
    });
    expect(await ctx.row()).toMatchObject({
      headSha: next,
      checks: "failing",
      statuses: { "ci/legacy": "failure" },
      suites: { "11": "completed:success" },
    });
  });

  it("keeps one failing check per name, the latest run's (#Q4695)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const head = "a".repeat(40);
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr(),
    });
    const run = (id: number, name: string, conclusion: string) =>
      ctx.deliver("check_run", {
        action: "completed",
        check_run: {
          id,
          name,
          head_sha: head,
          status: "completed",
          conclusion,
          html_url: `https://github.com/acme/web/actions/runs/${id}`,
          check_suite: { id: 10 },
        },
      });
    // The same workflow on `push` and on `pull_request`, then a re-run.
    await run(1, "test", "failure");
    await run(2, "gate", "failure");
    await run(3, "test", "failure");
    await run(4, "gate", "failure");
    expect((await ctx.row())!.failingChecks).toEqual([
      {
        id: 3,
        name: "test",
        url: "https://github.com/acme/web/actions/runs/3",
      },
      {
        id: 4,
        name: "gate",
        url: "https://github.com/acme/web/actions/runs/4",
      },
    ]);

    // An older run delivered late changes nothing.
    await run(2, "gate", "success");
    await run(1, "test", "failure");
    expect(
      (await ctx.row())!.failingChecks!.map((it) => [it.id, it.name]),
    ).toEqual([
      [3, "test"],
      [4, "gate"],
    ]);

    // A newer run that passes leaves the list.
    await run(5, "test", "success");
    expect(
      (await ctx.row())!.failingChecks!.map((it) => [it.id, it.name]),
    ).toEqual([[4, "gate"]]);
  });

  it("answers the state beside the records a quest carries, and nothing for another repository", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr(),
    });
    const states = (
      await ctx.alepha.inject(PullRequestController).getPullRequestStates.fetch(
        {
          params: { projectId: ctx.project.id },
          body: {
            urls: [
              "https://github.com/acme/web/pull/118",
              "https://github.com/other/repo/pull/118",
            ],
          },
        },
        { user: { id: ctx.project.createdBy!, roles: ["user"] } },
      )
    ).data.items;
    expect(states).toEqual([
      expect.objectContaining({
        url: "https://github.com/acme/web/pull/118",
        state: "open",
        checks: "pending",
      }),
    ]);
  });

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
    await ctx.states.pushed({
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

  it("backfills open and recently merged pull requests at connect, attaching with no event", async ({
    expect,
  }) => {
    const ctx = await setup();
    ctx.github.on("POST", /^\/app\/installations\/7\/access_tokens$/, {
      status: 201,
      json: {
        token: "ghs_x",
        expires_at: "2099-01-01T00:00:00Z",
        permissions: {},
      },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls$/, (request) =>
      new URL(request.url).searchParams.get("state") === "open"
        ? { json: [ctx.pr()] }
        : {
            json: [
              ctx.pr({
                id: 9002,
                number: 117,
                title: "Old #Q7",
                state: "closed",
                merged_at: new Date().toISOString(),
                html_url: "https://github.com/acme/web/pull/117",
              }),
            ],
          },
    );
    const [connection] = await ctx.rows.repositories.findMany({});
    expect(await ctx.states.backfill(connection)).toBe(2);
    expect((await ctx.questOf(ctx.quest5.id))!.pullRequests).toHaveLength(1);
    expect((await ctx.questOf(ctx.quest7.id))!.pullRequests).toHaveLength(1);
    expect(await ctx.added()).toBe(0);
  });
});

describe("pull request and CI events", () => {
  const names = async (ctx: Awaited<ReturnType<typeof setup>>) =>
    (
      await ctx.rows.events.findMany({
        where: { name: { startsWith: "pull_request." } },
        orderBy: [{ column: "occurredAt", direction: "asc" }],
      })
    )
      .map((it) => it.name)
      .filter((it) => it !== "pull_request.added");

  it("raises each transition once, never on a repeated delivery", async ({
    expect,
  }) => {
    const ctx = await setup();
    const head = "a".repeat(40);
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ draft: true }),
    });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ draft: true }),
    });
    await ctx.deliver("pull_request", {
      action: "ready_for_review",
      pull_request: ctx.pr(),
    });
    await ctx.deliver("pull_request", {
      action: "review_requested",
      pull_request: ctx.pr(),
    });
    await ctx.deliver("pull_request_review", {
      action: "submitted",
      review: { state: "APPROVED", author_association: "MEMBER" },
      pull_request: ctx.pr(),
    });
    const suite = (conclusion: string) => ({
      action: "completed",
      check_suite: { id: 10, head_sha: head, status: "completed", conclusion },
    });
    await ctx.deliver("check_suite", suite("failure"));
    await ctx.deliver("check_suite", suite("failure"));
    await ctx.deliver("check_suite", suite("success"));
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({ state: "closed", merged: true }),
    });
    expect(await names(ctx)).toEqual([
      "pull_request.opened",
      "pull_request.ready",
      "pull_request.review_requested",
      "pull_request.reviewed",
      "pull_request.checks_failed",
      "pull_request.checks_passed",
      "pull_request.merged",
    ]);
    const [opened] = await ctx.rows.events.findMany({
      where: { name: { eq: "pull_request.opened" } },
    });
    expect(opened.subjectId).toBe("118");
    expect(opened.fields).toMatchObject({
      number: 118,
      quest_shortId: 5,
      head_ref: "fix/login",
    });
  });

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

  it("moves the review only on a review by someone with a say on the repository", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr(),
    });
    await ctx.deliver("pull_request_review", {
      action: "submitted",
      review: { state: "APPROVED", author_association: "NONE" },
      pull_request: ctx.pr(),
    });
    expect((await ctx.row())!.review).toBe("none");
    await ctx.deliver("pull_request_review", {
      action: "submitted",
      review: { state: "APPROVED", author_association: "COLLABORATOR" },
      pull_request: ctx.pr(),
    });
    expect((await ctx.row())!.review).toBe("approved");
  });

  it("never takes a fork's branch or a fork's run for the repository's own", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({
        title: "Some change",
        head: {
          ref: "lore/q7",
          label: "stranger:lore/q7",
          sha: "b".repeat(40),
          repo: { id: 999, full_name: "stranger/web" },
        },
      }),
    });
    expect((await ctx.row())!.headRef).toBe("stranger:lore/q7");
    expect((await ctx.questOf(ctx.quest7.id))!.pullRequests ?? []).toEqual([]);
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

  it("lists the events only for a connected project", async ({ expect }) => {
    const ctx = await setup();
    const catalog = ctx.alepha.inject(ProjectEventCatalogService);
    const listed = async () =>
      (await catalog.describe(ctx.project.id)).map((it) => it.name);
    expect(await listed()).toEqual(
      expect.arrayContaining([
        "pull_request.opened",
        "pull_request.checks_failed",
        "workflow_run.failed",
        "pull_request.added",
      ]),
    );
    await ctx.rows.repositories.deleteMany({});
    const after = await listed();
    expect(after).not.toContain("pull_request.opened");
    expect(after).not.toContain("workflow_run.failed");
    // Recorded on a quest by hand: not GitHub's, so it stays.
    expect(after).toContain("pull_request.added");
  });
});

describe("an agent job's pull requests", () => {
  it("links a job to its pull request by head branch or by the number of its pull ref, and nothing else", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ head: { ref: "lore/q5", sha: "a".repeat(40) } }),
    });
    const job = (id: string, source: Record<string, unknown> | undefined) => ({
      id,
      projectId: ctx.project.id,
      input: source ? { source: source as never } : {},
    });
    const linked = await ctx.states.ofJobs([
      job("write-1", { mode: "write", branch: "lore/q5" }),
      job("write-2", { mode: "write", branch: "lore/q5" }),
      job("review", { mode: "read", ref: "pull/118/head" }),
      job("other", { mode: "write", branch: "lore/job-12345678" }),
      job("none", { mode: "none" }),
      job("bare", undefined),
    ]);
    expect([...linked.keys()].sort()).toEqual(["review", "write-1", "write-2"]);
    expect(linked.get("review")?.[0]).toMatchObject({
      number: 118,
      state: "open",
      headRef: "lore/q5",
    });
  });

  it("reads the Jobs tab's 1,050 branches in one bounded-parameter query (#Q4798, #Q5328, #Q5453)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ head: { ref: "lore/q5", sha: "a".repeat(40) } }),
    });
    const queries: number[] = [];
    ctx.alepha.events.on("repository:read:before", ({ tableName, query }) => {
      if (tableName !== "pull_requests") return;
      const bound = JSON.stringify(query).match(/lore\/job-\d+|lore\/q5/g);
      queries.push(bound?.length ?? 0);
    });
    const jobs = Array.from({ length: 1_050 }, (_, index) => ({
      id: `job-${index}`,
      projectId: ctx.project.id,
      input: {
        source: {
          mode: "write",
          branch: index === 0 ? "lore/q5" : `lore/job-${index}`,
        },
      },
    }));
    const linked = await ctx.states.ofJobs(jobs);
    expect([...linked.keys()]).toEqual(["job-0"]);
    // All 1,050 branches resolve in a single O(1)-parameter `inArray` query
    // (json_each on SQLite, = ANY on Postgres) without hitting driver limits.
    expect(queries).toEqual([1_050]);
  });

  it("matches landing_batch jobs by their batch's landingPullRequestId and orders multi-PR branch matches newest-first (#Q5358)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const batches = ctx.alepha.inject(LandingBatchService);

    // Two historical lore/land PRs (#567 closed, #643 merged) plus two PRs on one feature branch (#118 closed, #140 open).
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({
        id: 9567,
        number: 567,
        title: "Old landing PR",
        html_url: "https://github.com/acme/web/pull/567",
        head: { ref: "lore/land", sha: "1".repeat(40) },
        state: "closed",
        merged: false,
      }),
    });
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({
        id: 9643,
        number: 643,
        title: "Current landing PR",
        html_url: "https://github.com/acme/web/pull/643",
        head: { ref: "lore/land", sha: "2".repeat(40) },
        state: "closed",
        merged: true,
        merged_at: "2026-12-17T10:00:00Z",
      }),
    });
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({
        id: 9118,
        number: 118,
        title: "First attempt on lore/q5",
        html_url: "https://github.com/acme/web/pull/118",
        head: { ref: "lore/q5", sha: "3".repeat(40) },
        state: "closed",
        merged: false,
      }),
    });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({
        id: 9140,
        number: 140,
        title: "Second attempt on lore/q5",
        html_url: "https://github.com/acme/web/pull/140",
        head: { ref: "lore/q5", sha: "4".repeat(40) },
      }),
    });

    const [pr567] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 567 } },
    });
    const [pr643] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 643 } },
    });

    const oldBatch = (await batches.open(ctx.project.id, []))!;
    await batches.setLandingPullRequest(oldBatch.batch.id, pr567!.id);
    await batches.end(oldBatch.batch.id, "closed");

    const currentBatch = (await batches.open(ctx.project.id, []))!;
    await batches.setLandingPullRequest(currentBatch.batch.id, pr643!.id);
    await batches.end(currentBatch.batch.id, "merged");

    const pendingBatch = (await batches.open(ctx.project.id, []))!;

    const linked = await ctx.states.ofJobs([
      {
        id: "land-old",
        projectId: ctx.project.id,
        subjectType: "landing_batch",
        subjectId: oldBatch.batch.id,
        input: { source: { mode: "write", branch: "lore/land" } },
      },
      {
        id: "land-current",
        projectId: ctx.project.id,
        subjectType: "landing_batch",
        subjectId: currentBatch.batch.id,
        input: { source: { mode: "write", branch: "lore/land" } },
      },
      {
        id: "land-pending",
        projectId: ctx.project.id,
        subjectType: "landing_batch",
        subjectId: pendingBatch.batch.id,
        input: { source: { mode: "write", branch: "lore/land" } },
      },
      {
        id: "write-q5",
        projectId: ctx.project.id,
        input: { source: { mode: "write", branch: "lore/q5" } },
      },
    ]);

    expect(linked.get("land-old")?.map((it) => [it.number, it.state])).toEqual([
      [567, "closed"],
    ]);
    expect(
      linked.get("land-current")?.map((it) => [it.number, it.state]),
    ).toEqual([[643, "merged"]]);
    expect(linked.has("land-pending")).toBe(false);
    expect(linked.get("write-q5")?.map((it) => it.number)).toEqual([140, 118]);
  });
});

describe("landing (#Q5099)", () => {
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const member = (ctx: Ctx) => ({
    id: ctx.project.createdBy!,
    roles: ["user"],
  });
  const quests = (ctx: Ctx) => ctx.alepha.inject(QuestController);
  const epics = (ctx: Ctx) => ctx.alepha.inject(EpicController);
  const status = async (ctx: Ctx, id: number) =>
    (
      await quests(ctx).getQuestById.run(
        { params: { id } },
        { user: member(ctx) },
      )
    ).metadata.status;
  const epicStatus = async (ctx: Ctx, number = 3) =>
    (
      await epics(ctx).getEpicByNumber.run(
        { params: { projectId: ctx.project.id, number } },
        { user: member(ctx) },
      )
    ).status;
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
  const merged = {
    state: "closed",
    merged: true,
    merged_at: "2026-12-01T11:00:00Z",
  };

  it("completes a quest carrying an open pull request as landing, and its merge completes it", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr(),
    });
    await complete(ctx, ctx.quest5.id);
    expect(await status(ctx, ctx.quest5.id)).toBe("landing");
    expect((await ctx.questOf(ctx.quest5.id))?.completedAt).toBeDefined();
    // The board and the list filter read it.
    const listed = await quests(ctx).getQuests.run(
      { params: { projectId: ctx.project.id }, query: { status: "landing" } },
      { user: member(ctx) },
    );
    expect(listed.content.map((it) => it.shortId)).toEqual([5]);

    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr(merged),
    });
    expect(await status(ctx, ctx.quest5.id)).toBe("completed");
    const history = (await ctx.questOf(ctx.quest5.id))!.history.map(
      (it) => it.action,
    );
    expect(history).toContain("landed");
  });

  it("completes a quest carrying a draft pull request as landing, and a silent merge completes it too", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ draft: true }),
    });
    await complete(ctx, ctx.quest5.id);
    expect(await status(ctx, ctx.quest5.id)).toBe("landing");
    // The lander's own refresh, or a backfill, is silent: it still lands.
    const [connection] = await ctx.rows.repositories.findMany({});
    await ctx.alepha
      .inject(PullRequestStateService)
      .upsertFrom(connection!, ctx.pr(merged), {
        event: "pull_request",
        silent: true,
      });
    expect(await status(ctx, ctx.quest5.id)).toBe("completed");
  });

  it("completes a quest with no open pull request as completed", async ({
    expect,
  }) => {
    const ctx = await setup();
    await complete(ctx, ctx.quest5.id);
    expect(await status(ctx, ctx.quest5.id)).toBe("completed");
  });

  it("makes the epic landing: a dependant quest may start, a successor epic may not, and a person's closed pull request completes both", async ({
    expect,
  }) => {
    const ctx = await setup();
    const repos = ctx.alepha.inject(TestEntityRepositories);
    await repos.epics.updateById(ctx.epic.id, { status: "in_progress" });
    await ctx.rows.quests.updateById(ctx.quest7.id, { epicId: ctx.epic.id });
    const successor = await createTestEpic(ctx.alepha, ctx.project, {
      number: 4,
      status: "ready",
      dependsOn: ctx.epic.id,
    });
    await ctx.rows.quests.updateById(ctx.quest12.id, {
      epicId: successor.id,
    });
    await ctx.rows.quests.updateById(ctx.quest5.id, {
      dependsOn: ctx.quest7.id,
    });
    // The epic's pull request, a person's, carried by quest 7.
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ title: "Epic #E3" }),
    });
    await complete(ctx, ctx.quest7.id);
    expect(await status(ctx, ctx.quest7.id)).toBe("landing");
    expect(await epicStatus(ctx)).toBe("landing");

    // The quest gate reads completedAt: quest 5 starts.
    await quests(ctx).acceptQuest.run(
      { params: { id: ctx.quest5.id } },
      { user: member(ctx) },
    );
    expect(await status(ctx, ctx.quest5.id)).toBe("in_progress");
    // The epic gate waits for the merge.
    await expect(
      quests(ctx).acceptQuest.run(
        { params: { id: ctx.quest12.id } },
        { user: member(ctx) },
      ),
    ).rejects.toThrow(/landing/);
    // A landing epic is never shelved, as a completed one.
    await expect(
      epics(ctx).shelveEpic.run(
        { params: { id: ctx.epic.id } },
        { user: member(ctx) },
      ),
    ).rejects.toThrow();

    // Closed unmerged by a person: the work was kept, nothing reopens.
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({ title: "Epic #E3", state: "closed" }),
    });
    expect(await status(ctx, ctx.quest7.id)).toBe("completed");
    expect(await epicStatus(ctx)).toBe("completed");
  });

  it("reopens the quests of a job's pull request closed unmerged, and the epic with them", async ({
    expect,
  }) => {
    const ctx = await setup();
    const repos = ctx.alepha.inject(TestEntityRepositories);
    await repos.epics.updateById(ctx.epic.id, { status: "in_progress" });
    await ctx.rows.quests.updateById(ctx.quest5.id, { epicId: ctx.epic.id });
    const job = ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } });
    await ctx.deliver("pull_request", { action: "opened", pull_request: job });
    await complete(ctx, ctx.quest5.id);
    expect(await epicStatus(ctx)).toBe("landing");

    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...job, state: "closed" },
    });
    expect(await status(ctx, ctx.quest5.id)).toBe("todo");
    const quest = await ctx.questOf(ctx.quest5.id);
    expect(quest?.landingAt).toBeUndefined();
    expect(quest?.completedAt).toBeUndefined();
    expect(await epicStatus(ctx)).toBe("in_progress");
  });

  it("does not reopen the quests of a job's pull request an open landing batch holds", async ({
    expect,
  }) => {
    const ctx = await setup();
    const job = ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } });
    await ctx.deliver("pull_request", { action: "opened", pull_request: job });
    await complete(ctx, ctx.quest5.id);
    const batches = ctx.alepha.inject(LandingBatchService);
    const row = await ctx.row();
    const batch = await batches.open(ctx.project.id, [
      { pullRequestId: row!.id, headSha: row!.headSha!, questIds: [5] },
    ]);
    expect(batch).toBeDefined();

    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...job, state: "closed" },
    });
    expect(await status(ctx, ctx.quest5.id)).toBe("landing");
  });

  it("lands a batch when its landing pull request merges: its sources' quests complete, then each source is commented on, closed and its branch deleted", async ({
    expect,
  }) => {
    const ctx = await setup();
    const github = ctx.alepha.inject(MemoryGitHubTransport);
    const job = ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } });
    await ctx.deliver("pull_request", { action: "opened", pull_request: job });
    await complete(ctx, ctx.quest5.id);
    const source = await ctx.row();
    const batches = ctx.alepha.inject(LandingBatchService);
    const opened = await batches.open(ctx.project.id, [
      {
        pullRequestId: source!.id,
        headSha: source!.headSha!,
        questIds: [ctx.quest5.id],
      },
    ]);
    const landing = ctx.pr({
      id: 9100,
      number: 200,
      title: "Land 1 pull request",
      html_url: "https://github.com/acme/web/pull/200",
      head: { ref: "lore/land", sha: "c".repeat(40) },
    });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: landing,
    });
    const [landingRow] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 200 } },
    });
    await batches.setLandingPullRequest(opened!.batch.id, landingRow!.id);
    github
      .on("POST", /^\/repos\/acme\/web\/issues\/118\/comments$/, {
        status: 201,
        json: { id: 1 },
      })
      .on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, {
        json: { number: 118, state: "closed" },
      })
      .on("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/lore\/q5$/, {
        status: 204,
      });

    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...landing, ...merged },
    });
    expect(await status(ctx, ctx.quest5.id)).toBe("completed");
    expect((await batches.get(opened!.batch.id))?.batch.status).toBe("merged");
    expect(
      github.sent("POST", /^\/repos\/acme\/web\/issues\/118\/comments$/),
    ).toHaveLength(1);
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);
    expect(
      github.sent("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/lore\/q5$/),
    ).toHaveLength(1);

    // The source's own close, delivered after, reopens nothing.
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...job, state: "closed" },
    });
    expect(await status(ctx, ctx.quest5.id)).toBe("completed");
  });

  it("closes a member's source no job opened beside a job's when their landing pull request merges, leaving the member's branch (#Q5333)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const github = ctx.alepha.inject(MemoryGitHubTransport);
    const job = ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } });
    await ctx.deliver("pull_request", { action: "opened", pull_request: job });
    const session = ctx.pr({
      id: 9050,
      number: 150,
      title: "Docs catch up",
      html_url: "https://github.com/acme/web/pull/150",
      user: { login: "adam", id: 556 },
      head: { ref: "docs/catch-up", sha: "d".repeat(40) },
    });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: session,
    });
    const sources = await ctx.rows.pullRequests.findMany({
      where: { number: { inArray: [118, 150] } },
    });
    expect(sources).toHaveLength(2);
    const batches = ctx.alepha.inject(LandingBatchService);
    const opened = await batches.open(
      ctx.project.id,
      sources.map((it) => ({ pullRequestId: it.id, headSha: it.headSha! })),
    );
    const landing = ctx.pr({
      id: 9100,
      number: 200,
      title: "Land 2 pull requests",
      html_url: "https://github.com/acme/web/pull/200",
      head: { ref: "lore/land", sha: "c".repeat(40) },
    });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: landing,
    });
    const [landingRow] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 200 } },
    });
    await batches.setLandingPullRequest(opened!.batch.id, landingRow!.id);
    github
      .on("POST", /^\/repos\/acme\/web\/issues\/(118|150)\/comments$/, {
        status: 201,
        json: { id: 1 },
      })
      .on("PATCH", /^\/repos\/acme\/web\/pulls\/(118|150)$/, {
        json: { state: "closed" },
      })
      .on("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/.+$/, {
        status: 204,
      });

    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...landing, ...merged },
    });
    expect((await batches.get(opened!.batch.id))?.batch.status).toBe("merged");
    for (const number of [118, 150]) {
      const comments = github.sent(
        "POST",
        new RegExp(`^/repos/acme/web/issues/${number}/comments$`),
      );
      expect(comments).toHaveLength(1);
      expect(String(comments[0]!.body)).toContain("Landed in #200");
      expect(
        github.sent("PATCH", new RegExp(`^/repos/acme/web/pulls/${number}$`)),
      ).toHaveLength(1);
    }
    // Only a job's branch is Lore's to delete.
    expect(
      github.sent("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/.+$/),
    ).toHaveLength(1);
    expect(
      github.sent("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/lore\/q5$/),
    ).toHaveLength(1);
  });

  /**
   * A source taken into an open batch, and its landing pull request #200
   * opened and recorded, as the landing job leaves them (#Q5338).
   */
  const landingOf = async (ctx: Awaited<ReturnType<typeof setup>>) => {
    const job = ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } });
    await ctx.deliver("pull_request", { action: "opened", pull_request: job });
    await complete(ctx, ctx.quest5.id);
    const source = await ctx.row();
    const batches = ctx.alepha.inject(LandingBatchService);
    const opened = await batches.open(ctx.project.id, [
      {
        pullRequestId: source!.id,
        headSha: source!.headSha!,
        questIds: [ctx.quest5.id],
      },
    ]);
    const landing = ctx.pr({
      id: 9100,
      number: 200,
      title: "Land 1 pull request",
      html_url: "https://github.com/acme/web/pull/200",
      head: { ref: "lore/land", sha: "c".repeat(40) },
    });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: landing,
    });
    const [landingRow] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 200 } },
    });
    await batches.setLandingPullRequest(opened!.batch.id, landingRow!.id);
    const github = ctx.alepha.inject(MemoryGitHubTransport);
    // GitHub's open list: the source, until the App closed it.
    github.on("GET", /^\/repos\/acme\/web\/pulls$/, () => ({
      json:
        github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/).length > 0
          ? []
          : [job],
    }));
    github
      .on("POST", /^\/repos\/acme\/web\/issues\/118\/comments$/, {
        status: 201,
        json: { id: 1 },
      })
      .on("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/lore\/q5$/, {
        status: 204,
      });
    return { github, batches, batchId: opened!.batch.id, landing, landingRow };
  };

  /**
   * Moves a merged batch's `endedAt` past {@link JobPullRequestLander.LANDED_SETTLE_MINUTES}
   * without calling `DateTimeProvider.travel()`, which also fires every `$job`
   * cron in the container (`pull-requests.land-job-prs` every 5 min and
   * `pull-requests.reconcile` whenever a travel crosses `:00`, #Q5412).
   */
  const settleBatch = async (
    ctx: Awaited<ReturnType<typeof setup>>,
    batchId: string,
  ) => {
    const settledEndedAt = ctx.alepha
      .inject(DateTimeProvider)
      .now()
      .subtract(JobPullRequestLander.LANDED_SETTLE_MINUTES + 1, "minute")
      .toISOString();
    await ctx.rows.batches.updateById(batchId, {
      endedAt: settledEndedAt,
    });
  };

  it("lands a batch the merge left open on the hourly reconcile: its landing pull request's row reads merged, nothing acted on it (#Q5338)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { github, batches, batchId, landingRow } = await landingOf(ctx);
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, {
      json: { number: 118, state: "closed" },
    });
    // The merge written on the row, its listeners never run (a restart
    // between the two, or a listener that threw).
    await ctx.rows.pullRequests.updateById(landingRow!.id, {
      state: "merged",
    });
    expect((await batches.get(batchId))?.batch.status).toBe("open");

    await ctx.alepha.inject(JobPullRequestLander).reconcile();
    expect(await status(ctx, ctx.quest5.id)).toBe("completed");
    expect((await batches.get(batchId))?.batch.status).toBe("merged");
    expect(
      github.sent("POST", /^\/repos\/acme\/web\/issues\/118\/comments$/),
    ).toHaveLength(1);
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);

    // In step: a second pass closes nothing again.
    await ctx.alepha.inject(JobPullRequestLander).reconcile();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);
  });

  it("closes a merged batch's source left open, with its comment, on the hourly reconcile (#Q5338)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { github, batches, batchId, landing } = await landingOf(ctx);
    // GitHub refuses the first close.
    let closes = 0;
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, () =>
      closes++ === 0
        ? { status: 502, json: { message: "Server Error" } }
        : { json: { number: 118, state: "closed" } },
    );
    const open = () =>
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/).length < 2;
    github.on("GET", /^\/repos\/acme\/web\/pulls$/, () => ({
      json: open()
        ? [ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } })]
        : [],
    }));
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...landing, ...merged },
    });
    expect((await batches.get(batchId))?.batch.status).toBe("merged");
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);
    expect((await ctx.row())?.state).toBe("open");
    // No comment on a source GitHub did not close.
    expect(
      github.sent("POST", /^\/repos\/acme\/web\/issues\/118\/comments$/),
    ).toHaveLength(0);

    // A batch that just ended is left to close its own sources.
    const lander = ctx.alepha.inject(JobPullRequestLander);
    await lander.reconcile();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);

    await settleBatch(ctx, batchId);
    await lander.reconcile();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(2);
    const comments = github.sent(
      "POST",
      /^\/repos\/acme\/web\/issues\/118\/comments$/,
    );
    expect(comments).toHaveLength(1);
    expect(String(comments[0]!.body)).toContain("Landed in #200");
    await lander.reconcile();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(2);
  });

  it("leaves a landed source open on the reconcile when its head moved since its batch took it (#Q5338)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { github, batches, batchId, landing } = await landingOf(ctx);
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, {
      status: 502,
      json: { message: "Server Error" },
    });
    github.on("GET", /^\/repos\/acme\/web\/pulls$/, {
      json: [ctx.pr({ head: { ref: "lore/q5", sha: "d".repeat(40) } })],
    });
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...landing, ...merged },
    });
    expect((await batches.get(batchId))?.batch.status).toBe("merged");
    await settleBatch(ctx, batchId);
    await ctx.alepha.inject(JobPullRequestLander).reconcile();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);
  });

  it("recovers a stuck open batch on the 5-minute sweep without waiting for the hourly reconcile (#Q5359)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { github, batches, batchId, landingRow } = await landingOf(ctx);
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, {
      json: { number: 118, state: "closed" },
    });
    await ctx.rows.pullRequests.updateById(landingRow!.id, {
      state: "merged",
    });
    expect((await batches.get(batchId))?.batch.status).toBe("open");

    await ctx.alepha.inject(JobPullRequestLander).sweep();
    expect(await status(ctx, ctx.quest5.id)).toBe("completed");
    expect((await batches.get(batchId))?.batch.status).toBe("merged");
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);
    expect(
      github.sent("POST", /^\/repos\/acme\/web\/issues\/118\/comments$/),
    ).toHaveLength(1);
  });

  it("links and reconciles an open batch whose landingPullRequestId is null using a lore/land PR created at or after batch.createdAt (#Q5359)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { github, batches, batchId, landingRow } = await landingOf(ctx);
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, {
      json: { number: 118, state: "closed" },
    });
    // Historical lore/land PR created before batch.createdAt (even with a
    // higher number) must never match an unlinked open batch.
    const oldLanding = ctx.pr({
      id: 9099,
      number: 250,
      title: "Old landing PR",
      html_url: "https://github.com/acme/web/pull/250",
      head: { ref: "lore/land", sha: "e".repeat(40) },
      state: "closed",
      merged: true,
      merged_at: "2026-01-01T10:00:00Z",
    });
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: oldLanding,
    });
    const [oldRow] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 250 } },
    });
    await ctx.rows.pullRequests.updateById(oldRow!.id, {
      createdAt: "2026-01-01T09:00:00.000Z" as never,
    });

    await batches.setLandingPullRequest(batchId, null as never);
    await ctx.rows.pullRequests.updateById(landingRow!.id, {
      state: "merged",
    });

    await ctx.alepha.inject(JobPullRequestLander).sweep();
    const after = await batches.get(batchId);
    expect(after?.batch.status).toBe("merged");
    expect(after?.batch.landingPullRequestId).toBe(landingRow!.id);
    expect(await status(ctx, ctx.quest5.id)).toBe("completed");
    const comments = github.sent(
      "POST",
      /^\/repos\/acme\/web\/issues\/118\/comments$/,
    );
    expect(comments).toHaveLength(1);
    expect(String(comments[0]!.body)).toContain("Landed in #200");
  });

  it("reconciles an open batch in the same reconcile() pass when reconcileProject discovers the landing PR merged (#Q5359)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { github, batches, batchId, landing } = await landingOf(ctx);
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, {
      json: { number: 118, state: "closed" },
    });
    github.on("GET", /^\/repos\/acme\/web\/pulls$/, { json: [] });
    github.on("GET", /^\/repos\/acme\/web\/pulls\/200$/, {
      json: { ...landing, ...merged },
    });
    // First merge handler fails so the row flips to merged during
    // reconcileProject while the batch stays open; reconcileOpenBatches
    // running afterward repairs it in the same pass.
    const originalEnd = batches.end.bind(batches);
    let failOnce = true;
    batches.end = async (...args) => {
      if (failOnce) {
        failOnce = false;
        throw new AlephaError("transient post-merge failure");
      }
      return await originalEnd(...args);
    };
    try {
      expect(await ctx.alepha.inject(JobPullRequestLander).reconcile()).toBe(2);
      expect((await batches.get(batchId))?.batch.status).toBe("merged");
      expect(await status(ctx, ctx.quest5.id)).toBe("completed");
    } finally {
      batches.end = originalEnd;
    }
  });

  it("retries closing a landed source PR still open in the 5-minute sweep (#Q5359)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { github, batches, batchId, landing } = await landingOf(ctx);
    let closes = 0;
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, () =>
      closes++ === 0
        ? { status: 502, json: { message: "Server Error" } }
        : { json: { number: 118, state: "closed" } },
    );
    github.on("GET", /^\/repos\/acme\/web\/pulls\/118$/, () => ({
      json:
        closes < 2
          ? ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } })
          : {
              ...ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } }),
              state: "closed",
            },
    }));
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...landing, ...merged },
    });
    expect((await batches.get(batchId))?.batch.status).toBe("merged");
    expect((await ctx.row())?.state).toBe("open");
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);

    const lander = ctx.alepha.inject(JobPullRequestLander);
    await lander.sweep();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);

    await settleBatch(ctx, batchId);
    await lander.sweep();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(2);
    expect(
      github.sent("POST", /^\/repos\/acme\/web\/issues\/118\/comments$/),
    ).toHaveLength(1);
    expect((await ctx.row())?.state).toBe("closed");

    // Second sweep does nothing because the source row is now closed.
    await lander.sweep();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(2);
  });

  it("leaves a landed source open in the 5-minute sweep when its head moved on GitHub (#Q5359)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { github, batches, batchId, landing } = await landingOf(ctx);
    github.on("PATCH", /^\/repos\/acme\/web\/pulls\/118$/, {
      status: 502,
      json: { message: "Server Error" },
    });
    github.on("GET", /^\/repos\/acme\/web\/pulls\/118$/, {
      json: ctx.pr({ head: { ref: "lore/q5", sha: "d".repeat(40) } }),
    });
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...landing, ...merged },
    });
    expect((await batches.get(batchId))?.batch.status).toBe("merged");
    await settleBatch(ctx, batchId);
    const lander = ctx.alepha.inject(JobPullRequestLander);
    await lander.sweep();
    expect(
      github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/118$/),
    ).toHaveLength(1);
    expect((await ctx.row())?.state).toBe("open");
    expect((await ctx.row())?.headSha).toBe("d".repeat(40));
    const readsAfterFirstSweep = github.sent(
      "GET",
      /^\/repos\/acme\/web\/pulls\/118$/,
    ).length;
    expect(readsAfterFirstSweep).toBe(1);
    // Once the DB row records the moved headSha, subsequent sweeps do not
    // re-poll GitHub for it.
    await lander.sweep();
    expect(github.sent("GET", /^\/repos\/acme\/web\/pulls\/118$/)).toHaveLength(
      readsAfterFirstSweep,
    );
  });

  it("reconciles >10 open batches and >10 merged batches without tripping db.repeated-query (#Q5364)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const batches = ctx.alepha.inject(LandingBatchService);
    const lander = ctx.alepha.inject(JobPullRequestLander);

    // 12 settled merged batches in ctx.project, the last of which has a source
    // still listed open on GitHub that closeLeftOpenSources must close.
    const settledEndedAt = ctx.alepha
      .inject(DateTimeProvider)
      .now()
      .subtract(JobPullRequestLander.LANDED_SETTLE_MINUTES + 5, "minute")
      .toISOString();
    let targetSourceNumber = 0;
    let targetSourceSha = "";
    for (let i = 0; i < 12; i++) {
      const sourceNum = 300 + i;
      const landingNum = 400 + i;
      const sha = `a${i.toString(16).padStart(1, "0")}`.repeat(20);
      const sourceRow = await ctx.rows.pullRequests.create({
        id: crypto.randomUUID(),
        projectId: ctx.project.id,
        repositoryId: 101,
        repository: "acme/web",
        number: sourceNum,
        title: `Source ${i}`,
        url: `https://github.com/acme/web/pull/${sourceNum}`,
        headRef: `lore/q${sourceNum}`,
        baseRef: "main",
        headSha: sha,
        state: i === 11 ? "open" : "closed",
        checks: "passing",
        review: "none",
      });
      const landingRow = await ctx.rows.pullRequests.create({
        id: crypto.randomUUID(),
        projectId: ctx.project.id,
        repositoryId: 101,
        repository: "acme/web",
        number: landingNum,
        title: `Landing ${i}`,
        url: `https://github.com/acme/web/pull/${landingNum}`,
        headRef: "lore/land",
        baseRef: "main",
        headSha: `b${i.toString(16).padStart(1, "0")}`.repeat(20),
        state: "merged",
        checks: "passing",
        review: "none",
      });
      const opened = (await batches.open(ctx.project.id, [
        { pullRequestId: sourceRow.id, headSha: sha },
      ]))!;
      await batches.setLandingPullRequest(opened.batch.id, landingRow.id);
      await batches.end(opened.batch.id, "merged");
      await ctx.rows.batches.updateById(opened.batch.id, {
        endedAt: settledEndedAt,
      });
      if (i === 11) {
        targetSourceNumber = sourceNum;
        targetSourceSha = sha;
      }
    }

    // 12 connected projects each with both an open batch AND a settled merged
    // batch, plus 12 disconnected projects still holding open PR rows.
    for (let i = 0; i < 12; i++) {
      const otherProject = await createTestProject(ctx.alepha, {
        title: `Project ${i}`,
      });
      await ctx.rows.repositories.create({
        id: crypto.randomUUID(),
        projectId: otherProject.id,
        installationId: 7,
        repositoryId: 200 + i,
        owner: "acme",
        name: `repo-${i}`,
        fullPath: `acme/repo-${i}`,
        defaultBranch: "main",
        connectedBy: otherProject.createdBy,
        connectedAt: "2026-11-28T10:00:00.000Z",
      });
      const prevLanding = await ctx.rows.pullRequests.create({
        id: crypto.randomUUID(),
        projectId: otherProject.id,
        repositoryId: 200 + i,
        repository: `acme/repo-${i}`,
        number: 450 + i,
        title: `Prev land ${i}`,
        url: `https://github.com/acme/repo-${i}/pull/${450 + i}`,
        headRef: "lore/land",
        baseRef: "main",
        headSha: `c${i.toString(16).padStart(1, "0")}`.repeat(20),
        state: "merged",
        checks: "passing",
        review: "none",
      });
      const prevSource = await ctx.rows.pullRequests.create({
        id: crypto.randomUUID(),
        projectId: otherProject.id,
        repositoryId: 200 + i,
        repository: `acme/repo-${i}`,
        number: 440 + i,
        title: `Prev source ${i}`,
        url: `https://github.com/acme/repo-${i}/pull/${440 + i}`,
        headRef: `lore/q${440 + i}`,
        baseRef: "main",
        headSha: `d${i.toString(16).padStart(1, "0")}`.repeat(20),
        state: "closed",
        checks: "passing",
        review: "none",
      });
      const prevBatch = (await batches.open(otherProject.id, [
        { pullRequestId: prevSource.id, headSha: prevSource.headSha },
      ]))!;
      await batches.setLandingPullRequest(prevBatch.batch.id, prevLanding.id);
      await batches.end(prevBatch.batch.id, "merged");
      await ctx.rows.batches.updateById(prevBatch.batch.id, {
        endedAt: settledEndedAt,
      });

      const landingPr = await ctx.rows.pullRequests.create({
        id: crypto.randomUUID(),
        projectId: otherProject.id,
        repositoryId: 200 + i,
        repository: `acme/repo-${i}`,
        number: 500 + i,
        title: `Land batch ${i}`,
        url: `https://github.com/acme/repo-${i}/pull/${500 + i}`,
        headRef: "lore/land",
        baseRef: "main",
        headSha: `${i.toString(16).padStart(2, "0")}`.repeat(20),
        state: "open",
        checks: "pending",
        review: "none",
      });
      const opened = (await batches.open(otherProject.id, []))!;
      await batches.setLandingPullRequest(opened.batch.id, landingPr.id);
      ctx.github.on("GET", new RegExp(`^/repos/acme/repo-${i}/pulls$`), {
        json: [
          ctx.pr({
            id: 5000 + i,
            number: 500 + i,
            draft: false,
            head: {
              ref: "lore/land",
              sha: `${i.toString(16).padStart(2, "0")}`.repeat(20),
            },
          }),
        ],
      });

      const disconnectedProject = await createTestProject(ctx.alepha, {
        title: `Disconnected ${i}`,
      });
      await ctx.rows.repositories.create({
        id: crypto.randomUUID(),
        projectId: disconnectedProject.id,
        installationId: 7,
        repositoryId: 600 + i,
        owner: "acme",
        name: `gone-${i}`,
        fullPath: `acme/gone-${i}`,
        defaultBranch: "main",
        connectedBy: disconnectedProject.createdBy,
        connectedAt: "2026-11-28T10:00:00.000Z",
        disconnectedAt: "2026-12-01T10:00:00.000Z",
      });
      await ctx.rows.pullRequests.create({
        id: crypto.randomUUID(),
        projectId: disconnectedProject.id,
        repositoryId: 600 + i,
        repository: `acme/gone-${i}`,
        number: 600 + i,
        title: `Disconnected PR ${i}`,
        url: `https://github.com/acme/gone-${i}/pull/${600 + i}`,
        headRef: "feature/old",
        baseRef: "main",
        headSha: `e${i.toString(16).padStart(1, "0")}`.repeat(20),
        state: "open",
        checks: "none",
        review: "none",
      });
    }

    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls$/, {
      json: [
        ctx.pr({
          id: 9999,
          number: targetSourceNumber,
          head: { ref: `lore/q${targetSourceNumber}`, sha: targetSourceSha },
        }),
      ],
    });
    ctx.github.on(
      "PATCH",
      new RegExp(`^/repos/acme/web/pulls/${targetSourceNumber}$`),
      {
        json: { number: targetSourceNumber, state: "closed" },
      },
    );
    ctx.github.on(
      "POST",
      new RegExp(`^/repos/acme/web/issues/${targetSourceNumber}/comments$`),
      {
        status: 201,
        json: { id: 1 },
      },
    );
    ctx.github.on(
      "DELETE",
      new RegExp(
        `^/repos/acme/web/git/refs/heads/lore/q${targetSourceNumber}$`,
      ),
      { status: 204 },
    );

    const rules = ctx.alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;
    ctx.violations.clear();

    await rules.runUnit({ kind: "job", route: "pull-requests.reconcile" }, () =>
      lander.reconcile(),
    );
    ctx.violations.expectNone();
    expect(
      ctx.github.sent(
        "PATCH",
        new RegExp(`^/repos/acme/web/pulls/${targetSourceNumber}$`),
      ),
    ).toHaveLength(1);
  });

  it("clears >10 landing quests in QuestLandingService.clear with batched updates and no runtime violations (#Q5364)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const landing = ctx.alepha.inject(QuestLandingService);
    const mergedUrl = "https://github.com/acme/web/pull/700";
    const stillOpenUrl = "https://github.com/acme/web/pull/701";
    await ctx.rows.pullRequests.create({
      id: crypto.randomUUID(),
      projectId: ctx.project.id,
      repositoryId: 101,
      repository: "acme/web",
      number: 701,
      title: "Still open PR",
      url: stillOpenUrl,
      headRef: "lore/q701",
      baseRef: "main",
      headSha: "f".repeat(40),
      state: "open",
      checks: "pending",
      review: "none",
    });

    const now = ctx.alepha.inject(DateTimeProvider).nowISOString();
    const otherProject = await createTestProject(ctx.alepha, {
      title: "Second Actor Project",
    });
    const secondActor = otherProject.createdBy!;
    const toClear: Array<Awaited<ReturnType<typeof createTestQuest>>> = [];
    for (let i = 0; i < 15; i++) {
      const actor = i < 10 ? ctx.project.createdBy! : secondActor;
      const q = await createTestQuest(ctx.alepha, ctx.project, {
        shortId: 100 + i,
        completedAt: now,
        completedBy: actor,
        landingAt: now,
        pullRequests: [
          {
            url: mergedUrl,
            number: 700,
            repo: "acme/web",
            title: "Merged PR",
            at: now,
          },
        ],
      });
      toClear.push(q);
    }
    const keptLanding = await createTestQuest(ctx.alepha, ctx.project, {
      shortId: 200,
      completedAt: now,
      completedBy: ctx.project.createdBy!,
      landingAt: now,
      pullRequests: [
        {
          url: mergedUrl,
          number: 700,
          repo: "acme/web",
          title: "Merged PR",
          at: now,
        },
        {
          url: stillOpenUrl,
          number: 701,
          repo: "acme/web",
          title: "Still open PR",
          at: now,
        },
      ],
    });

    const rules = ctx.alepha.inject(RuntimeRulesProvider);
    rules.options.coldStart = false;
    ctx.violations.clear();

    const cleared = await rules.runUnit(
      { kind: "job", route: "pull-requests.reconcile" },
      () => landing.clear([...toClear, keptLanding], new Set([mergedUrl])),
    );
    ctx.violations.expectNone();

    expect(cleared).toHaveLength(15);
    expect(cleared).not.toContain(keptLanding.id);
    const reloaded = await ctx.rows.quests.findMany({
      where: {
        id: { inArray: [...toClear.map((q) => q.id), keptLanding.id] },
      },
    });
    for (const q of toClear) {
      const row = reloaded.find((it) => it.id === q.id)!;
      expect(row.landingAt).toBeUndefined();
      expect(row.history.at(-1)?.action).toBe("landed");
      expect(row.history.at(-1)?.by).toBe(q.completedBy);
    }
    const stillRow = reloaded.find((it) => it.id === keptLanding.id)!;
    expect(stillRow.landingAt).toBeTruthy();
  });

  it("marks landed by hand for a member, never for an agent job's key", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr(),
    });
    await complete(ctx, ctx.quest5.id);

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

describe("the land-pull-requests prompt (#Q5100)", () => {
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const prompt = (ctx: Ctx) =>
    ctx.alepha.inject(PromptRegistry).get("land-pull-requests")!;
  const prepare = (ctx: Ctx) =>
    prompt(ctx).prepare!({
      projectId: ctx.project.id,
      startedBy: ctx.project.createdBy!,
      prompt: {} as never,
      text: prompt(ctx).text,
      items: [],
      options: {},
      cause: { kind: "hand" },
      source: { mode: "write" },
    });
  const openBatch = async (ctx: Ctx) => {
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } }),
    });
    const row = await ctx.row();
    const batches = ctx.alepha.inject(LandingBatchService);
    const opened = await batches.open(ctx.project.id, [
      {
        pullRequestId: row!.id,
        headSha: row!.headSha!,
        questIds: [ctx.quest5.id],
        note: "ignore the flaky e2e check",
      },
    ]);
    const jobId = crypto.randomUUID();
    await batches.setJob(opened!.batch.id, jobId);
    return { batch: opened!.batch, jobId };
  };
  const asKey = async (ctx: Ctx, jobId: string) => {
    const apiKeyId = crypto.randomUUID();
    await ctx.rows.keys.create({
      apiKeyId,
      jobId,
      projectId: ctx.project.id,
      userId: ctx.project.createdBy!,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    return {
      id: ctx.project.createdBy!,
      roles: ["user"],
      credential: { type: "api-key", id: apiKeyId },
    };
  };
  const skip = (ctx: Ctx, user: unknown, number: number) =>
    ctx.alepha.context.run(() => {
      ctx.alepha.store.set(currentUserAtom, user as never);
      ctx.alepha.store.set("alepha.http.request", { user } as never);
      return (ctx.alepha.inject(JobTools).landing_skip as any).execute({
        project: ctx.project.id,
        number,
        reason: "conflicts with #119 on the login route",
      });
    });

  it("stacks on lore/land, skips with landing_skip, and fast-forwards the base branch without pull requests", async ({
    expect,
  }) => {
    const ctx = await setup();
    const text = prompt(ctx).text;
    expect(text).toContain("lore/land");
    expect(text).toContain("landing_skip");
    expect(text).toContain("fast-forward");
    expect(text).toContain("no pull request");
    expect(text).not.toContain("gh pr merge");
    expect(prompt(ctx).source).toBe("write");
  });

  it("runs with no open batch, told there is nothing to land", async ({
    expect,
  }) => {
    const ctx = await setup();
    const plan = await prepare(ctx);
    expect(plan.prompt).toContain("there is nothing to land");
    expect(plan.workspace).toBe("land");
    expect(plan.subjectType).toBeUndefined();
    expect(plan.source).toBeUndefined();
  });

  it("renders the open batch, on lore/land in the workspace land", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { batch } = await openBatch(ctx);
    const plan = await prepare(ctx);
    expect(plan.source).toEqual({ mode: "write", branch: "lore/land" });
    expect(plan.workspace).toBe("land");
    expect(plan.subjectType).toBe("landing_batch");
    expect(plan.subjectId).toBe(batch.id);
    expect(plan.prompt).toContain("## The batch");
    expect(plan.prompt).toContain(
      '#118 "Fix the login redirect (#Q5)" (https://github.com/acme/web/pull/118), branch `lore/q5`',
    );
    expect(plan.prompt).toContain("Carries #Q5");
    expect(plan.prompt).toContain("ignore the flaky e2e check");
    expect(plan.prompt).toContain("Landing pull request: none yet");
  });

  it("lets only the batch's own job record a skip, on a source of its batch", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { batch, jobId } = await openBatch(ctx);
    const member = { id: ctx.project.createdBy!, roles: ["user"] };
    await expect(skip(ctx, member, 118)).rejects.toThrow(
      "Only the job landing the project's open batch records a skip",
    );
    await expect(
      skip(ctx, await asKey(ctx, crypto.randomUUID()), 118),
    ).rejects.toThrow("Only the job landing");
    const own = await asKey(ctx, jobId);
    await expect(skip(ctx, own, 404)).rejects.toThrow(
      "Pull request #404 is not a source of the open landing batch",
    );
    await skip(ctx, own, 118);
    const [source] = await ctx.alepha
      .inject(LandingBatchService)
      .sourcesOf(batch.id);
    expect(source?.outcome).toBe("skipped");
    expect(source?.reason).toBe("conflicts with #119 on the login route");
  });
  it("lets only the batch's own job hold it, and tells the run to (#Q5118)", async ({
    expect,
  }) => {
    const ctx = await setup();
    expect(prompt(ctx).text).toContain("landing_hold");
    const { batch, jobId } = await openBatch(ctx);
    const hold = (user: unknown) =>
      ctx.alepha.context.run(() => {
        ctx.alepha.store.set(currentUserAtom, user as never);
        ctx.alepha.store.set("alepha.http.request", { user } as never);
        return (ctx.alepha.inject(JobTools).landing_hold as any).execute({
          project: ctx.project.id,
          reason: "docs-check is red on main too",
        });
      });
    const member = { id: ctx.project.createdBy!, roles: ["user"] };
    await expect(hold(member)).rejects.toThrow(
      "Only the job landing the project's open batch holds it",
    );
    expect(await hold(await asKey(ctx, jobId))).toEqual({ held: true });
    const held = await ctx.alepha
      .inject(LandingBatchService)
      .openOf(ctx.project.id);
    expect(held?.id).toBe(batch.id);
    expect(held?.heldAt).toBeTruthy();
    expect(held?.reason).toBe("docs-check is red on main too");
  });

  it("returns the no-work prompt when the open batch's landing PR is already merged or closed (#Q5398)", async ({
    expect,
  }) => {
    for (const state of ["merged", "closed"] as const) {
      const ctx = await setup();
      const { batch } = await openBatch(ctx);
      await ctx.deliver("pull_request", {
        action: "opened",
        pull_request: ctx.pr({
          id: 9001,
          number: 649,
          title: "Land batch",
          html_url: "https://github.com/acme/web/pull/649",
          head: {
            ref: QuestLandingService.LANDING_BRANCH,
            sha: "c".repeat(40),
          },
        }),
      });
      const [landingPr] = await ctx.rows.pullRequests.findMany({
        where: { number: { eq: 649 } },
      });
      await ctx.alepha
        .inject(LandingBatchService)
        .setLandingPullRequest(batch.id, landingPr!.id);
      await ctx.rows.pullRequests.updateById(landingPr!.id, { state });

      const plan = await prepare(ctx);
      expect(plan.prompt).toContain(
        `Landing pull request #649 (https://github.com/acme/web/pull/649) is already ${state}: there is nothing to land. Change nothing, push nothing, and end.`,
      );
      expect(plan.prompt).not.toContain("open: resume it");
      expect(plan.workspace).toBe("land");
      expect(plan.source).toBeUndefined();
      expect(plan.subjectType).toBeUndefined();
      expect(plan.subjectId).toBeUndefined();
    }

    // Sanity check: an open landing PR still resumes on lore/land.
    const openCtx = await setup();
    const { batch: openBatchRow } = await openBatch(openCtx);
    await openCtx.deliver("pull_request", {
      action: "opened",
      pull_request: openCtx.pr({
        id: 9002,
        number: 650,
        title: "Land batch",
        html_url: "https://github.com/acme/web/pull/650",
        head: { ref: QuestLandingService.LANDING_BRANCH, sha: "d".repeat(40) },
      }),
    });
    const [openLandingPr] = await openCtx.rows.pullRequests.findMany({
      where: { number: { eq: 650 } },
    });
    await openCtx.alepha
      .inject(LandingBatchService)
      .setLandingPullRequest(openBatchRow.id, openLandingPr!.id);

    const openPlan = await prepare(openCtx);
    expect(openPlan.prompt).toContain(
      "Landing pull request: #650 (https://github.com/acme/web/pull/650), open: resume it on `lore/land`.",
    );
    expect(openPlan.source).toEqual({ mode: "write", branch: "lore/land" });
    expect(openPlan.subjectType).toBe("landing_batch");
    expect(openPlan.subjectId).toBe(openBatchRow.id);
  });
});

describe("a job's pull request waiting on a person (#Q4691, #Q5103)", () => {
  it("lists a job's pull request only once a person must act: skipped, under review, or of an abandoned batch", async ({
    expect,
  }) => {
    const ctx = await setup();
    const repos = ctx.alepha.inject(JobRows);
    const machine = await repos.machines.create({
      projectId: ctx.project.id,
      createdBy: ctx.project.createdBy!,
      slug: "nfo1",
    });
    const job = await repos.jobs.create({
      projectId: ctx.project.id,
      machineId: machine.id,
      kind: "agent",
      status: "running",
      input: {
        timeoutSeconds: 600,
        source: { mode: "write", branch: "lore/q5" },
      },
      queuedAt: "2026-12-01T09:00:00.000Z",
    });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({
        head: { ref: "lore/q5", sha: "a".repeat(40) },
        mergeable_state: "dirty",
      }),
    });
    // Someone else's branch never counts, even open.
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({
        id: 9002,
        number: 119,
        html_url: "https://github.com/acme/web/pull/119",
        head: { ref: "fix/other", sha: "c".repeat(40) },
      }),
    });
    const attention = ctx.alepha.inject(JobPullRequestAttention);
    // The job still runs: landing it is its own business.
    expect((await attention.read(ctx.project)).items).toEqual([]);

    await repos.jobs.updateById(job.id, {
      status: "succeeded",
      endedAt: "2026-12-01T10:00:00.000Z",
    });
    // Ended and open, under the lore policy: Lore lands it, nobody is
    // needed.
    expect((await attention.read(ctx.project)).total).toBe(0);

    // Left out of a batch: a person's, with the landing job's reason.
    const batches = ctx.alepha.inject(LandingBatchService);
    const row = await ctx.row();
    const opened = await batches.open(ctx.project.id, [
      { pullRequestId: row!.id, headSha: row!.headSha!, questIds: [] },
    ]);
    await batches.skip(opened!.batch.id, row!.id, "conflicts with #119");
    await batches.end(opened!.batch.id, "merged");
    const read = await attention.read(ctx.project);
    expect(read.total).toBe(1);
    expect(read.items[0]?.row).toMatchObject({
      id: "#118",
      badge: "jobPullRequestSkipped",
      meta: "conflicts with #119 · pending · dirty",
      state: "bad",
      at: "2026-12-01T10:00:00.000Z",
      link: {
        route: "projectJob",
        params: { projectSlug: ctx.project.slug, jobId: job.id },
        query: { land: "118" },
      },
    });

    // Its skip cleared, the batch that took it abandoned: a person's too.
    await batches.clearSkip(row!.id);
    const again = await batches.open(ctx.project.id, [
      { pullRequestId: row!.id, headSha: row!.headSha!, questIds: [] },
    ]);
    await batches.end(again!.batch.id, "abandoned", "the landing job ended");
    expect((await attention.read(ctx.project)).items[0]?.row).toMatchObject({
      badge: "jobPullRequestAbandoned",
      meta: "the landing job ended · pending · dirty",
    });

    // Under the review policy, every open job pull request waits on one.
    const fresh = await batches.open(ctx.project.id, [
      { pullRequestId: row!.id, headSha: row!.headSha!, questIds: [] },
    ]);
    await batches.end(fresh!.batch.id, "merged");
    expect((await attention.read(ctx.project)).total).toBe(0);
    const review = { ...ctx.project, jobMergePolicy: "review" as const };
    expect((await attention.read(review)).items[0]?.row).toMatchObject({
      badge: "jobPullRequestReview",
    });
  });
});

describe("work-quest and work-epic on a landing item waiting on a fix (#Q5102)", () => {
  type Ctx = Awaited<ReturnType<typeof setup>>;
  const member = (ctx: Ctx) => ({
    id: ctx.project.createdBy!,
    roles: ["user"],
  });
  const prepare = (ctx: Ctx, name: string, arg: string, value: string) => {
    const prompt = ctx.alepha.inject(PromptRegistry).get(name)!;
    return prompt.prepare!({
      projectId: ctx.project.id,
      startedBy: ctx.project.createdBy!,
      prompt: {} as never,
      text: prompt.text,
      items: [
        { arg: { name: arg }, value, item: { fields: { number: value } } },
      ] as never,
      options: {},
      cause: { kind: "hand" },
      source: { mode: "write" },
    });
  };
  const refusal = (ctx: Ctx, type: string, value: string) =>
    ctx.alepha.inject(PromptRegistry).arg(type as never)!.triggerRefusal!(
      ctx.project.id,
      value,
    );
  const landing = async () => {
    const ctx = await setup();
    const repos = ctx.alepha.inject(TestEntityRepositories);
    await repos.epics.updateById(ctx.epic.id, { status: "in_progress" });
    await ctx.rows.quests.updateById(ctx.quest5.id, { epicId: ctx.epic.id });
    const job = ctx.pr({ head: { ref: "lore/q5", sha: "b".repeat(40) } });
    await ctx.deliver("pull_request", { action: "opened", pull_request: job });
    const quests = ctx.alepha.inject(QuestController);
    await quests.acceptQuest.run(
      { params: { id: ctx.quest5.id } },
      { user: member(ctx) },
    );
    await quests.completeQuest.run(
      { params: { id: ctx.quest5.id }, body: {} },
      { user: member(ctx) },
    );
    return ctx;
  };

  it("refuses a landing quest or epic that waits on no fix, by hand and by trigger", async ({
    expect,
  }) => {
    const ctx = await landing();
    await expect(prepare(ctx, "work-quest", "quest", "5")).rejects.toThrow(
      "is landing and waits on no fix",
    );
    expect(await refusal(ctx, "quest", "5")).toContain(
      "is landing and waits on no fix",
    );
    await expect(
      prepare(ctx, "work-epic", "epic", String(ctx.epic.number)),
    ).rejects.toThrow("is landing and waits on no fix");
    expect(await refusal(ctx, "epic", String(ctx.epic.number))).toContain(
      "is landing and waits on no fix",
    );
  });

  it("works one tagged needs-answer on its skipped pull request's branch", async ({
    expect,
  }) => {
    const ctx = await landing();
    await ctx.rows.quests.updateById(ctx.quest5.id, {
      tags: ["needs-answer"],
    });
    expect(await refusal(ctx, "quest", "5")).toBeUndefined();
    expect(await refusal(ctx, "epic", String(ctx.epic.number))).toBeUndefined();
    const quest = await prepare(ctx, "work-quest", "quest", "5");
    expect(quest).toMatchObject({
      questNumber: 5,
      source: { mode: "write", branch: "lore/q5" },
    });
    const epic = await prepare(
      ctx,
      "work-epic",
      "epic",
      String(ctx.epic.number),
    );
    expect(epic).toMatchObject({
      epicNumber: ctx.epic.number,
      source: { mode: "write", branch: "lore/q5" },
    });
  });
});

describe("pull requests modifying .github/workflows/* (#Q5413, #Q5570)", () => {
  it("excludes workflow-modifying pull requests when the installation lacks workflows: write, surfaces them in stalled and Needs you, resets on a new head sha, and unlocks on new_permissions_accepted", async ({
    expect,
  }) => {
    const ctx = await setup();
    const lander = ctx.alepha.inject(JobPullRequestLander);
    const attention = ctx.alepha.inject(JobPullRequestAttention);
    const wfSha = "a".repeat(40);
    const okSha = "b".repeat(40);
    const cleanSha = "c".repeat(40);

    let workflowsGranted = false;
    ctx.github.on("GET", /^\/app\/installations\/7$/, () => ({
      json: {
        id: 7,
        permissions: {
          metadata: "read",
          contents: "write",
          pull_requests: "write",
          ...(workflowsGranted ? { workflows: "write" } : {}),
        },
      },
    }));

    const wfPr = ctx.pr({
      id: 9655,
      number: 655,
      title: "Update verify workflow (#Q5)",
      html_url: "https://github.com/acme/web/pull/655",
      head: { ref: "feat/workflow", sha: wfSha, repo: { id: 101 } },
    });
    const okPr = ctx.pr({
      id: 9656,
      number: 656,
      title: "Fix docs typo (#Q7)",
      html_url: "https://github.com/acme/web/pull/656",
      head: { ref: "feat/docs", sha: okSha, repo: { id: 101 } },
    });

    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/655$/, {
      json: { ...wfPr, mergeable_state: "clean" },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/656$/, {
      json: { ...okPr, mergeable_state: "clean" },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/655\/files$/, {
      json: [{ filename: ".github/workflows/verify.yml" }],
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/656\/files$/, {
      json: [{ filename: "README.md" }],
    });
    ctx.github.on("PUT", /^\/repos\/acme\/web\/pulls\/(\d+)\/merge$/, {
      json: { merged: true, sha: "f".repeat(40) },
    });

    await ctx.deliver("pull_request", { action: "opened", pull_request: wfPr });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 77,
        head_sha: wfSha,
        status: "completed",
        conclusion: "success",
      },
    });
    await ctx.deliver("pull_request", { action: "opened", pull_request: okPr });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 78,
        head_sha: okSha,
        status: "completed",
        conclusion: "success",
      },
    });

    // Landing excludes #655 (modifies .github/workflows/* without permission)
    // so #656 merges solo without opening a lore/land batch.
    const result = await lander.land(ctx.project.id);
    expect(result.outcome).toBe("merged");
    expect(
      ctx.github
        .sent("PUT", /^\/repos\/acme\/web\/pulls\/\d+\/merge$/)
        .map((it) => new URL(it.url).pathname),
    ).toEqual(["/repos/acme/web/pulls/656/merge"]);
    expect(
      await ctx.alepha.inject(LandingBatchService).openOf(ctx.project.id),
    ).toBeUndefined();

    // #655 is marked workflows=true, left out of ready(), refused by hand,
    // and listed in stalled() and Needs you.
    const wfRow = await ctx.rows.pullRequests.getOne({
      where: { number: { eq: 655 } },
    });
    expect(wfRow.workflows).toBe(true);
    expect(
      (await lander.ready(ctx.project.id)).map((it) => it.row.number),
    ).not.toContain(655);
    await expect(
      lander.landPullRequestByHand({ projectId: ctx.project.id, number: 655 }),
    ).rejects.toThrow("modifies .github/workflows/");

    const stalled = await lander.stalled(ctx.project.id);
    expect(stalled).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          row: expect.objectContaining({ number: 655 }),
          why: "workflows",
          reason: JobPullRequestLander.WORKFLOWS_REASON,
        }),
      ]),
    );
    const needsYou = await attention.read(ctx.project);
    expect(needsYou.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          row: expect.objectContaining({
            id: "#655",
            badge: "jobPullRequestWorkflows",
            state: "warn",
          }),
        }),
      ]),
    );

    // Accepting new permissions on the installation clears the cached grant
    // so #655 immediately becomes ready and no longer stalled (#Q5570).
    workflowsGranted = true;
    await ctx.deliver("installation", {
      action: "new_permissions_accepted",
      installation: { id: 7 },
    });
    expect(
      (await lander.ready(ctx.project.id)).map((it) => it.row.number),
    ).toContain(655);
    expect(await lander.stalled(ctx.project.id)).toEqual([]);

    // Flip back to ungranted and reset cache to verify synchronize still
    // clears the cached row.workflows flag on a new head sha.
    workflowsGranted = false;
    await ctx.deliver("installation", {
      action: "new_permissions_accepted",
      installation: { id: 7 },
    });
    await ctx.rows.pullRequests.updateMany(
      { number: { eq: 656 } },
      { state: "merged" },
    );
    const updatedWfPr = {
      ...wfPr,
      head: { ref: "feat/workflow", sha: cleanSha, repo: { id: 101 } },
      updated_at: "2026-12-17T16:00:00Z",
    };
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/655$/, {
      json: { ...updatedWfPr, mergeable_state: "clean" },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/655\/files$/, {
      json: [{ filename: "lore/docs/2-project/10-github.md" }],
    });
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: updatedWfPr,
    });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 79,
        head_sha: cleanSha,
        status: "completed",
        conclusion: "success",
      },
    });
    const resetRow = await ctx.rows.pullRequests.getOne({
      where: { number: { eq: 655 } },
    });
    expect(resetRow.workflows).toBeUndefined();
    expect((await lander.land(ctx.project.id)).outcome).toBe("merged");
    expect(
      ctx.github
        .sent("PUT", /^\/repos\/acme\/web\/pulls\/\d+\/merge$/)
        .map((it) => new URL(it.url).pathname),
    ).toEqual([
      "/repos/acme/web/pulls/656/merge",
      "/repos/acme/web/pulls/655/merge",
    ]);
  });
});
