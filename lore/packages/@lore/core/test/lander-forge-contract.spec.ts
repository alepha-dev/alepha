import { Alepha, AlephaError } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { type HostJob, hostJobs } from "../src/api/entities/hostJobs.ts";
import { machines } from "../src/api/entities/machines.ts";
import {
  type ProjectRepository,
  projectRepositories,
} from "../src/api/entities/projectRepositories.ts";
import { projects } from "../src/api/entities/projects.ts";
import { pullRequests } from "../src/api/entities/pullRequests.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import {
  type AgentBuiltinRun,
  type AgentJobRequest,
  AgentJobs,
} from "../src/api/services/AgentJobs.ts";
import {
  type CodeForgeAutoMergeResult,
  type CodeForgeMergeResult,
  type CodeForgeProvider,
  type CodeForgePullRequest,
  CodeForgeRegistry,
} from "../src/api/services/CodeForgeRegistry.ts";
import {
  GitHubTransport,
  type GitHubHttpRequest,
  type GitHubHttpResponse,
} from "../src/api/services/GitHubTransport.ts";
import { JobPullRequestApp } from "../src/api/services/JobPullRequestApp.ts";
import { JobPullRequestLander } from "../src/api/services/JobPullRequestLander.ts";
import { LandingBatchService } from "../src/api/services/LandingBatchService.ts";
import { PullRequestStateService } from "../src/api/services/PullRequestStateService.ts";
import { UnfinishedJobCheck } from "../src/api/services/UnfinishedJobCheck.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  repositories = $repository(projectRepositories);
  pullRequests = $repository(pullRequests);
  projects = $repository(projects);
  machines = $repository(machines);
  jobs = $repository(hostJobs);
}

/**
 * Fails immediately if any lander code path tries to call GitHub over HTTP
 * while driving a non-GitHub `CodeForgeProvider`.
 */
class ForbiddenGitHubTransport extends GitHubTransport {
  public override async send(
    request: GitHubHttpRequest,
  ): Promise<GitHubHttpResponse> {
    throw new AlephaError(
      `Unexpected GitHubTransport call: ${request.method} ${request.url}`,
    );
  }
}

class RecordingAgentJobs extends AgentJobs {
  public readonly builtins: AgentBuiltinRun[] = [];
  public machineId = "";
  protected readonly rows = $repository(hostJobs);

  public override async runBuiltin(request: AgentBuiltinRun) {
    this.builtins.push(request);
    const row = await this.rows.create({
      projectId: request.projectId,
      machineId: this.machineId,
      kind: "agent",
      status: "running",
      startedBy: request.startedBy,
      input: {
        timeoutSeconds: 600,
        source: { mode: "write", branch: "lore/land" },
      },
      subjectType: JobPullRequestLander.LANDING_SUBJECT,
      subjectId: "batch",
      queuedAt: "2026-12-17T12:00:00.000Z",
    });
    return { jobId: row.id };
  }

  public override async start(_request: AgentJobRequest): Promise<never> {
    throw new AlephaError("Unexpected AgentJobs.start call");
  }
}

const HEAD_A = "a".repeat(40);
const HEAD_B = "b".repeat(40);
const HEAD_LAND = "c".repeat(40);
const FORGE_URL = "https://forge.example.test";

interface FakeForgeState {
  prs: Map<number, CodeForgePullRequest>;
  behindBy: Map<string, number>;
  mergeHandler: (
    number: number,
    options: { sha: string; method?: "rebase" | "squash" | "merge" },
  ) => CodeForgeMergeResult;
  autoMergeHandler?: (number: number) => CodeForgeAutoMergeResult;
  getPullRequestError?: Error;
  merges: Array<{ number: number; sha: string; method?: string }>;
  comments: Array<{ number: number; body: string }>;
  closed: number[];
  deletedBranches: string[];
  autoMerged: number[];
}

const createFakeForge = (
  options: { withAutoMerge?: boolean } = {},
): { provider: CodeForgeProvider; state: FakeForgeState } => {
  const state: FakeForgeState = {
    prs: new Map(),
    behindBy: new Map(),
    mergeHandler: (number) => {
      const pr = state.prs.get(number);
      if (pr) {
        state.prs.set(number, {
          ...pr,
          state: "merged",
          mergedAt: "2026-12-17T12:05:00.000Z",
        });
      }
      return { status: "merged", sha: "9".repeat(40) };
    },
    ...(options.withAutoMerge
      ? {
          autoMergeHandler: (number: number) => {
            state.autoMerged.push(number);
            return { enabled: true as const };
          },
        }
      : {}),
    merges: [],
    comments: [],
    closed: [],
    deletedBranches: [],
    autoMerged: [],
  };

  const provider: CodeForgeProvider = {
    id: "gitlab",
    label: "FakeForge",
    supportsLanding: true,
    listRepositories: async () => [],
    getRepository: async () => {
      throw new AlephaError("not used");
    },
    mintGitToken: async () => {
      throw new AlephaError("not used");
    },
    getPullRequest: async (_row, number) => {
      if (state.getPullRequestError) throw state.getPullRequestError;
      return state.prs.get(number);
    },
    pullRequestRef: (number) => `pulls/${number}/head`,
    verifyWebhook: async () => true,
    listPullRequests: async (_row, opts) => {
      const want = opts?.state ?? "open";
      return [...state.prs.values()].filter((pr) =>
        want === "open"
          ? pr.state === "open" || pr.state === "draft"
          : want === "closed"
            ? pr.state === "closed" || pr.state === "merged"
            : true,
      );
    },
    compareCommits: async (_row, _base, head) => ({
      aheadBy: 1,
      behindBy: state.behindBy.get(head) ?? 0,
    }),
    mergePullRequest: async (_row, number, opts) => {
      state.merges.push({
        number,
        sha: opts.sha,
        ...(opts.method ? { method: opts.method } : {}),
      });
      return state.mergeHandler(number, opts);
    },
    commentOnPullRequest: async (_row, number, body) => {
      state.comments.push({ number, body });
    },
    closePullRequest: async (_row, number) => {
      state.closed.push(number);
      const pr = state.prs.get(number);
      if (pr) {
        state.prs.set(number, {
          ...pr,
          state: "closed",
          closedAt: "2026-12-17T12:06:00.000Z",
        });
      }
    },
    deleteBranch: async (_row, branch) => {
      state.deletedBranches.push(branch);
    },
    ...(options.withAutoMerge
      ? {
          enableAutoMerge: async (_row: ProjectRepository, number: number) =>
            state.autoMergeHandler!(number),
        }
      : {}),
  };

  return { provider, state };
};

const setup = async (options: {
  registerFake?: boolean;
  withAutoMerge?: boolean;
}) => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-lander-forge-contract",
    },
  });
  alepha.with({ provide: GitHubTransport, use: ForbiddenGitHubTransport });
  alepha.with({ provide: AgentJobs, use: RecordingAgentJobs });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreCoreApi);
  alepha.inject(CoreTestEntities);
  const rows = alepha.inject(Rows);
  await alepha.start();

  const fake = createFakeForge(
    options.withAutoMerge !== undefined
      ? { withAutoMerge: options.withAutoMerge }
      : {},
  );
  if (options.registerFake !== false) {
    alepha.inject(CodeForgeRegistry).register(fake.provider);
  }

  const project = await createTestProject(alepha, { title: "Acme forge" });
  const machine = await rows.machines.create({
    id: crypto.randomUUID(),
    projectId: project.id,
    slug: "runner-1",
    lastSeenAt: "2026-12-17T12:00:00.000Z",
    modules: ["runners"],
  });
  const agentJobs = alepha.inject(RecordingAgentJobs);
  agentJobs.machineId = machine.id;

  const connection = await rows.repositories.create({
    id: crypto.randomUUID(),
    projectId: project.id,
    codeProvider: "gitlab",
    baseUrl: FORGE_URL,
    repositoryId: 501,
    owner: "acme",
    name: "web",
    fullPath: "acme/web",
    defaultBranch: "main",
    connectedBy: project.createdBy,
    connectedAt: "2026-12-17T10:00:00.000Z",
  });

  const recordCompletedJob = async (branch: string): Promise<HostJob> =>
    await rows.jobs.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      machineId: machine.id,
      kind: "agent",
      status: "succeeded",
      prompt: "work-quest",
      startedBy: project.createdBy,
      input: {
        timeoutSeconds: 600,
        source: { mode: "write", branch },
      },
      subjectType: "quest",
      subjectId: branch,
      queuedAt: "2026-12-17T11:00:00.000Z",
      endedAt: "2026-12-17T11:30:00.000Z",
    });

  const seedPullRequest = async (
    pr: CodeForgePullRequest,
    checks: "passing" | "pending" | "failing" | "none" = "passing",
  ) => {
    fake.state.prs.set(pr.number, pr);
    const states = alepha.inject(PullRequestStateService);
    const row = await states.upsertFromForge(connection, pr, {
      event: "pull_request",
      action: "opened",
      silent: true,
    });
    if (!row) throw new AlephaError("Failed to seed PR row");
    return await rows.pullRequests.updateById(row.id, { checks });
  };

  return {
    alepha,
    rows,
    project,
    connection,
    fake: fake.state,
    agentJobs,
    lander: alepha.inject(JobPullRequestLander),
    app: alepha.inject(JobPullRequestApp),
    states: alepha.inject(PullRequestStateService),
    batches: alepha.inject(LandingBatchService),
    unfinished: alepha.inject(UnfinishedJobCheck),
    recordCompletedJob,
    seedPullRequest,
  };
};

describe("forge-agnostic lander contract (#Q5369)", () => {
  it("merges a lone green PR through a non-GitHub CodeForgeProvider with no refreshChecks and zero GitHub calls", async ({
    expect,
  }) => {
    const ctx = await setup({ registerFake: true });
    await ctx.recordCompletedJob("lore/q10");
    const row = await ctx.seedPullRequest({
      externalId: 1001,
      number: 10,
      title: "Add feature",
      url: `${FORGE_URL}/acme/web/pulls/10`,
      state: "open",
      headRef: "lore/q10",
      headSha: HEAD_A,
      baseRef: "main",
      mergeableState: "clean",
    });

    // refreshChecks is omitted on the fake forge: clean no-op keeping the row.
    const unchanged = await ctx.states.refreshChecks(ctx.connection, row);
    expect(unchanged.checks).toBe("passing");

    const outcome = await ctx.lander.landNow({ projectId: ctx.project.id });
    expect(outcome).toEqual({ outcome: "merged" });
    expect(ctx.fake.merges).toEqual([
      { number: 10, sha: HEAD_A, method: "rebase" },
    ]);
    expect(ctx.agentJobs.builtins).toHaveLength(0);
  });

  it("opens a batch when behind base, closes and comments sources on landing merge, and enforces the lore/* branch guard", async ({
    expect,
  }) => {
    const ctx = await setup({ registerFake: true });
    await ctx.recordCompletedJob("lore/q11");
    ctx.fake.behindBy.set(HEAD_A, 2);
    const sourceRow = await ctx.seedPullRequest({
      externalId: 1011,
      number: 11,
      title: "Behind base",
      url: `${FORGE_URL}/acme/web/pulls/11`,
      state: "open",
      headRef: "lore/q11",
      headSha: HEAD_A,
      baseRef: "main",
      mergeableState: "clean",
    });

    const outcome = await ctx.lander.landNow({ projectId: ctx.project.id });
    expect(outcome.outcome).toBe("landing");
    expect(ctx.agentJobs.builtins).toHaveLength(1);
    expect(ctx.fake.merges).toHaveLength(0);

    const openBatch = await ctx.batches.openOf(ctx.project.id);
    expect(openBatch).toBeDefined();

    // Close the landed source directly via the lander's source cleanup helper.
    const landingRow = await ctx.seedPullRequest({
      externalId: 1099,
      number: 99,
      title: "Landing batch",
      url: `${FORGE_URL}/acme/web/pulls/99`,
      state: "merged",
      headRef: "lore/land",
      headSha: HEAD_LAND,
      baseRef: "main",
      mergedAt: "2026-12-17T12:10:00.000Z",
    });
    const closed = await ctx.lander.closeLandedSource(
      ctx.project.id,
      sourceRow,
      landingRow,
    );
    expect(closed).toBe(true);
    expect(ctx.fake.closed).toEqual([11]);
    expect(ctx.fake.comments).toHaveLength(1);
    expect(ctx.fake.comments[0]?.number).toBe(11);
    expect(ctx.fake.deletedBranches).toEqual(["lore/q11"]);

    // JobPullRequestApp guards branch deletion for every forge before calling deleteBranch.
    await expect(ctx.app.deleteBranch(ctx.project.id, "main")).rejects.toThrow(
      /only a job's branch/,
    );
    await expect(
      ctx.app.deleteBranch(ctx.project.id, "lore/land"),
    ).rejects.toThrow(/only a job's branch/);
    await expect(
      ctx.app.deleteBranch(ctx.project.id, "lore/a..b"),
    ).rejects.toThrow(/only a job's branch/);
    await expect(
      ctx.app.deleteBranch(ctx.project.id, "lore/fork:branch"),
    ).rejects.toThrow(/only a job's branch/);
    expect(ctx.fake.deletedBranches).toEqual(["lore/q11"]);
  });

  it("handles structured CodeForgeMergeResult (queue -> auto-merge fallback, refused -> waiting) and optional enableAutoMerge", async ({
    expect,
  }) => {
    const withAuto = await setup({ registerFake: true, withAutoMerge: true });
    await withAuto.recordCompletedJob("lore/q12");
    await withAuto.seedPullRequest({
      externalId: 1012,
      number: 12,
      title: "Queued PR",
      url: `${FORGE_URL}/acme/web/pulls/12`,
      state: "open",
      headRef: "lore/q12",
      headSha: HEAD_A,
      baseRef: "main",
      mergeableState: "clean",
    });
    withAuto.fake.mergeHandler = () => ({ status: "queue" });

    expect(
      await withAuto.lander.landNow({ projectId: withAuto.project.id }),
    ).toEqual({ outcome: "auto-merge" });
    expect(withAuto.fake.autoMerged).toEqual([12]);

    withAuto.fake.mergeHandler = () => ({
      status: "refused",
      reason: "Review required",
    });
    expect(
      await withAuto.lander.landNow({ projectId: withAuto.project.id }),
    ).toEqual({ outcome: "waiting" });

    // Without enableAutoMerge on the forge, JobPullRequestApp answers a clean refusal.
    const noAuto = await setup({ registerFake: true, withAutoMerge: false });
    expect(await noAuto.app.enableAutoMerge(noAuto.project.id, 12)).toEqual({
      enabled: false,
      refusal: "FakeForge does not support auto-merge",
    });
  });

  it("reconciles open rows via listPullRequests/reread/upsertFromForge, prefixes fork headRef, and checks UnfinishedJobCheck drafts via CodeForgeRegistry", async ({
    expect,
  }) => {
    const ctx = await setup({ registerFake: true });
    const draftRow = await ctx.seedPullRequest({
      externalId: 1020,
      number: 20,
      title: "Draft turning ready",
      url: `${FORGE_URL}/acme/web/pulls/20`,
      state: "draft",
      headRef: "lore/q20",
      headSha: HEAD_A,
      baseRef: "main",
    });
    const mergedRow = await ctx.seedPullRequest({
      externalId: 1021,
      number: 21,
      title: "Merged silently",
      url: `${FORGE_URL}/acme/web/pulls/21`,
      state: "open",
      headRef: "lore/q21",
      headSha: HEAD_A,
      baseRef: "main",
    });

    // UnfinishedJobCheck reads draft status from the forge.
    const draftJob = await ctx.recordCompletedJob("lore/q20");
    const stepsJob = {
      id: draftJob.id,
      projectId: ctx.project.id,
      queuedAt: draftJob.queuedAt,
    };
    expect(await ctx.unfinished.reasonOf(draftJob, stepsJob)).toContain(
      "pull request #20 still a draft",
    );

    // When forge read fails, UnfinishedJobCheck falls back to the stored draft row.
    ctx.fake.getPullRequestError = new AlephaError("forge unavailable");
    expect(await ctx.unfinished.reasonOf(draftJob, stepsJob)).toContain(
      "pull request #20 still a draft",
    );
    ctx.fake.getPullRequestError = undefined;

    // Forge transitions #20 to open on a new head, and #21 to merged.
    ctx.fake.prs.set(20, {
      ...ctx.fake.prs.get(20)!,
      state: "open",
      headSha: HEAD_B,
      updatedAt: "2026-12-17T12:15:00.000Z",
    });
    ctx.fake.prs.set(21, {
      ...ctx.fake.prs.get(21)!,
      state: "merged",
      mergedAt: "2026-12-17T12:15:00.000Z",
    });

    // Once open on the forge, UnfinishedJobCheck treats the job as finished even before reconcile.
    expect(await ctx.unfinished.reasonOf(draftJob, stepsJob)).toBeUndefined();

    const fixed = await ctx.lander.reconcile();
    expect(fixed).toBe(2);

    const updatedDraft = await ctx.rows.pullRequests.getById(draftRow.id);
    const updatedMerged = await ctx.rows.pullRequests.getById(mergedRow.id);
    expect(updatedDraft.state).toBe("open");
    expect(updatedDraft.headSha).toBe(HEAD_B);
    expect(updatedMerged.state).toBe("merged");

    // Fork PRs without an owner prefix still get prefixed with `fork:` in upsertFromForge.
    const forkRow = await ctx.states.upsertFromForge(
      ctx.connection,
      {
        externalId: 1022,
        number: 22,
        title: "Fork PR",
        url: `${FORGE_URL}/acme/web/pulls/22`,
        state: "open",
        headRef: "lore/q22",
        headSha: HEAD_A,
        baseRef: "main",
        fork: true,
      },
      { event: "pull_request", action: "opened", silent: true },
    );
    expect(forkRow?.headRef).toBe("fork:lore/q22");
  });

  it("skips GitLab during reconcile and explicitly refuses direct lander operations on GitLab", async ({
    expect,
  }) => {
    const ctx = await setup({ registerFake: false });
    await ctx.rows.pullRequests.create({
      id: crypto.randomUUID(),
      projectId: ctx.project.id,
      codeProvider: "gitlab",
      baseUrl: FORGE_URL,
      repositoryId: ctx.connection.repositoryId,
      repository: ctx.connection.fullPath,
      externalId: 2001,
      number: 1,
      title: "GitLab MR",
      url: `${FORGE_URL}/acme/web/-/merge_requests/1`,
      headRef: "lore/q1",
      baseRef: "main",
      headSha: HEAD_A,
      state: "open",
      checks: "passing",
      review: "none",
      suites: {},
      statuses: {},
      failingChecks: [],
      githubUpdatedAt: "2020-01-01T00:00:00.000Z",
    });

    // Hourly reconcile, readiness, arming, daily rearm, and stalled skip non-landing forges cleanly.
    expect(await ctx.lander.reconcile()).toBe(0);
    expect(await ctx.lander.ready(ctx.project.id)).toEqual([]);
    expect(await ctx.lander.arm(ctx.project.id)).toBe(false);
    expect(await ctx.lander.rearm()).toEqual([]);
    expect(await ctx.lander.stalled(ctx.project.id)).toEqual([]);
    expect((await ctx.rows.projects.getById(ctx.project.id)).landingDueAt).toBe(
      undefined,
    );

    // Direct lander and app calls refuse explicitly.
    await expect(
      ctx.lander.landNow({ projectId: ctx.project.id }),
    ).rejects.toThrow(/not supported for GitLab yet/);
    await expect(
      ctx.lander.landPullRequestByHand({
        projectId: ctx.project.id,
        number: 1,
      }),
    ).rejects.toThrow(/not supported for GitLab yet/);
    await expect(ctx.app.comment(ctx.project.id, 1, "hi")).rejects.toThrow(
      /not supported for GitLab yet/,
    );
    await expect(ctx.app.close(ctx.project.id, 1)).rejects.toThrow(
      /not supported for GitLab yet/,
    );
    await expect(
      ctx.app.deleteBranch(ctx.project.id, "lore/q1"),
    ).rejects.toThrow(/not supported for GitLab yet/);
    expect(await ctx.app.enableAutoMerge(ctx.project.id, 1)).toEqual({
      enabled: false,
      refusal: "GitLab does not support auto-merge",
    });
  });
});
