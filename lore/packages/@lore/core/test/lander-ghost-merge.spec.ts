import { Alepha, AlephaError } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import { hostJobs } from "../src/api/entities/hostJobs.ts";
import { machines } from "../src/api/entities/machines.ts";
import { projectRepositories } from "../src/api/entities/projectRepositories.ts";
import { pullRequests } from "../src/api/entities/pullRequests.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import {
  type AgentBuiltinRun,
  type AgentJobRequest,
  AgentJobs,
} from "../src/api/services/AgentJobs.ts";
import {
  type CodeForgeCompareResult,
  type CodeForgeProvider,
  type CodeForgePullRequest,
  CodeForgeRegistry,
} from "../src/api/services/CodeForgeRegistry.ts";
import { GitHubClient } from "../src/api/services/GitHubClient.ts";
import {
  type GitHubHttpRequest,
  type GitHubHttpResponse,
  GitHubTransport,
} from "../src/api/services/GitHubTransport.ts";
import { JobPullRequestLander } from "../src/api/services/JobPullRequestLander.ts";
import { LandingBatchService } from "../src/api/services/LandingBatchService.ts";
import {
  type PullRequestChange,
  PullRequestStateService,
} from "../src/api/services/PullRequestStateService.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  repositories = $repository(projectRepositories);
  pullRequests = $repository(pullRequests);
  machines = $repository(machines);
  jobs = $repository(hostJobs);
}

class StubGitHubTransport extends GitHubTransport {
  public readonly requests: GitHubHttpRequest[] = [];
  public handler: (
    request: GitHubHttpRequest,
  ) => GitHubHttpResponse | Promise<GitHubHttpResponse> = (request) => {
    throw new AlephaError(
      `Unexpected GitHubTransport call: ${request.method} ${request.url}`,
    );
  };

  public override async send(
    request: GitHubHttpRequest,
  ): Promise<GitHubHttpResponse> {
    this.requests.push(request);
    return await this.handler(request);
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
      queuedAt: "2026-12-18T00:20:00.000Z",
    });
    return { jobId: row.id };
  }

  public override async start(_request: AgentJobRequest): Promise<never> {
    throw new AlephaError("Unexpected AgentJobs.start call");
  }
}

const HEAD_SOURCE_A = "1".repeat(40);
const HEAD_SOURCE_B = "2".repeat(40);
const HEAD_LAND = "3".repeat(40);
const TREE_MERGE_BASE = "a".repeat(40);
const TREE_LANDED = "b".repeat(40);
const TREE_OTHER = "c".repeat(40);
const FORGE_URL = "https://forge.example.test";

const started: Alepha[] = [];

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-lander-ghost-merge-spec",
    },
  });
  started.push(alepha);
  alepha.with({ provide: GitHubTransport, use: StubGitHubTransport });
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

  const prs = new Map<number, CodeForgePullRequest>();
  const comments: Array<{ number: number; body: string }> = [];
  const closed: number[] = [];
  const deletedBranches: string[] = [];
  let compareResult: CodeForgeCompareResult = {
    aheadBy: 6,
    behindBy: 6,
    baseTreeSha: TREE_LANDED,
    headTreeSha: TREE_LANDED,
    mergeBaseTreeSha: TREE_MERGE_BASE,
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
    getPullRequest: async (_row, number) => prs.get(number),
    pullRequestRef: (number) => `pulls/${number}/head`,
    verifyWebhook: async () => true,
    compareCommits: async () => compareResult,
    mergePullRequest: async () => ({ status: "merged", sha: "9".repeat(40) }),
    commentOnPullRequest: async (_row, number, body) => {
      comments.push({ number, body });
    },
    closePullRequest: async (_row, number) => {
      closed.push(number);
      const pr = prs.get(number);
      if (pr) prs.set(number, { ...pr, state: "closed" });
    },
    deleteBranch: async (_row, branch) => {
      deletedBranches.push(branch);
    },
  };
  alepha.inject(CodeForgeRegistry).register(provider);

  const project = await createTestProject(alepha, { title: "Acme ghost" });
  const machine = await rows.machines.create({
    id: crypto.randomUUID(),
    projectId: project.id,
    slug: "runner-1",
    lastSeenAt: "2026-12-18T00:00:00.000Z",
    modules: ["runners"],
  });
  const agentJobs = alepha.inject(RecordingAgentJobs);
  agentJobs.machineId = machine.id;

  const connection = await rows.repositories.create({
    id: crypto.randomUUID(),
    projectId: project.id,
    codeProvider: "gitlab",
    baseUrl: FORGE_URL,
    repositoryId: 701,
    owner: "acme",
    name: "web",
    fullPath: "acme/web",
    defaultBranch: "main",
    connectedBy: project.createdBy,
    connectedAt: "2026-12-18T00:00:00.000Z",
  });

  const states = alepha.inject(PullRequestStateService);
  const batches = alepha.inject(LandingBatchService);
  const lander = alepha.inject(JobPullRequestLander);

  const seedPullRequest = async (
    pr: CodeForgePullRequest,
    checks: "passing" | "pending" | "failing" | "none" = "passing",
  ) => {
    prs.set(pr.number, pr);
    const row = await states.upsertFromForge(connection, pr, {
      event: "pull_request",
      action: "opened",
      silent: true,
    });
    if (!row) throw new AlephaError("Failed to seed PR row");
    return await rows.pullRequests.updateById(row.id, { checks });
  };

  const openBatchWithLandingPr = async (
    options: {
      mergeableState?: string;
      checks?: "passing" | "pending" | "failing" | "none";
      skipSecond?: boolean;
    } = {},
  ) => {
    const sourceA = await seedPullRequest({
      externalId: 1001,
      number: 101,
      title: "Source A",
      url: `${FORGE_URL}/acme/web/pulls/101`,
      state: "open",
      headRef: "lore/q101",
      headSha: HEAD_SOURCE_A,
      baseRef: "main",
      mergeableState: "clean",
    });
    const sourceB = await seedPullRequest({
      externalId: 1002,
      number: 102,
      title: "Source B",
      url: `${FORGE_URL}/acme/web/pulls/102`,
      state: "open",
      headRef: "lore/q102",
      headSha: HEAD_SOURCE_B,
      baseRef: "main",
      mergeableState: "clean",
    });
    const landing = await seedPullRequest(
      {
        externalId: 1701,
        number: 701,
        title: "Land batch",
        url: `${FORGE_URL}/acme/web/pulls/701`,
        state: "open",
        headRef: JobPullRequestLander.LANDING_BRANCH,
        headSha: HEAD_LAND,
        baseRef: "main",
        mergeableState: options.mergeableState ?? "clean",
      },
      options.checks ?? "passing",
    );
    const opened = await batches.open(project.id, [
      { pullRequestId: sourceA.id, headSha: HEAD_SOURCE_A },
      { pullRequestId: sourceB.id, headSha: HEAD_SOURCE_B },
    ]);
    if (!opened) throw new AlephaError("Failed to open batch");
    if (options.skipSecond) {
      await batches.skip(opened.batch.id, sourceB.id, "conflict");
    }
    const endedJob = await rows.jobs.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      machineId: machine.id,
      kind: "agent",
      status: "succeeded",
      prompt: JobPullRequestLander.LANDING_PROMPT,
      startedBy: project.createdBy,
      input: {
        timeoutSeconds: 600,
        source: { mode: "write", branch: JobPullRequestLander.LANDING_BRANCH },
      },
      subjectType: JobPullRequestLander.LANDING_SUBJECT,
      subjectId: opened.batch.id,
      queuedAt: "2026-12-18T00:10:00.000Z",
      endedAt: "2026-12-18T00:15:00.000Z",
    });
    await batches.rerun(opened.batch.id, endedJob.id);
    await batches.setLandingPullRequest(opened.batch.id, landing.id);
    return { batchId: opened.batch.id, sourceA, sourceB, landing };
  };

  return {
    alepha,
    rows,
    project,
    connection,
    provider,
    prs,
    comments,
    closed,
    deletedBranches,
    setCompare: (next: CodeForgeCompareResult) => {
      compareResult = next;
    },
    agentJobs,
    states,
    batches,
    lander,
    openBatchWithLandingPr,
  };
};

describe("JobPullRequestLander ghost-merge reconciliation (#Q5533)", () => {
  afterEach(async () => {
    while (started.length > 0) {
      await started.pop()?.stop();
    }
  });
  it("reconciles a ghost-merged landing PR instead of spawning redundant runs", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { batchId, sourceA, sourceB, landing } =
      await ctx.openBatchWithLandingPr({ skipSecond: true });
    const changes: PullRequestChange[] = [];
    ctx.states.onPullRequest(async (change) => {
      changes.push(change);
    });

    const outcome = await ctx.lander.checkLanding(ctx.project.id);

    expect(outcome).toBe("merged");
    expect(ctx.agentJobs.builtins).toHaveLength(0);

    // Batch ended as merged; non-skipped source marked landed, skipped kept skipped.
    const ended = await ctx.batches.get(batchId);
    expect(ended?.batch.status).toBe("merged");
    expect(ended?.batch.runs).toBe(1);
    expect(
      ended?.sources.find((s) => s.pullRequestId === sourceA.id)?.outcome,
    ).toBe("landed");
    expect(
      ended?.sources.find((s) => s.pullRequestId === sourceB.id)?.outcome,
    ).toBe("skipped");

    // Landing row marked merged and listeners notified with the open -> merged transition.
    const updatedLanding = await ctx.rows.pullRequests.getById(landing.id);
    expect(updatedLanding.state).toBe("merged");
    expect(updatedLanding.mergedAt).toBeTruthy();
    expect(
      changes.some(
        (c) =>
          c.row.id === landing.id &&
          c.before?.state === "open" &&
          c.row.state === "merged",
      ),
    ).toBe(true);

    // Non-skipped source closed + branch deleted, skipped source left alone,
    // and superseded landing PR commented on and closed on the forge.
    expect(ctx.closed).toEqual([101, 701]);
    expect(ctx.deletedBranches).toEqual(["lore/q101"]);
    expect(ctx.comments.map((c) => c.number)).toEqual([101, 701]);
    expect(ctx.comments[1]?.body).toMatch(/already matches `main`/);

    // Subsequent checkLanding sees no open batch and does nothing.
    expect(await ctx.lander.checkLanding(ctx.project.id)).toBe("nothing");
    expect(ctx.agentJobs.builtins).toHaveLength(0);
  });

  it("reconciles a ghost-merged landing PR even when mergeableState reports behind or dirty (including pending checks)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { batchId } = await ctx.openBatchWithLandingPr({
      mergeableState: "behind",
      checks: "pending",
    });

    const outcome = await ctx.lander.checkLanding(ctx.project.id);

    expect(outcome).toBe("merged");
    expect(ctx.agentJobs.builtins).toHaveLength(0);
    expect((await ctx.batches.get(batchId))?.batch.status).toBe("merged");
    expect(ctx.closed).toContain(701);
  });

  it("does not double-close sources and preserves diagnostic reason when a pull-request listener already ends the batch", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { batchId, sourceA, landing } = await ctx.openBatchWithLandingPr({
      skipSecond: true,
    });
    // Simulate QuestLandingService ending the batch without a reason and closing landed sources on merged.
    ctx.states.onPullRequest(async (change) => {
      if (change.row.id === landing.id && change.row.state === "merged") {
        await ctx.batches.end(batchId, "merged");
        await ctx.lander.closeLandedSource(ctx.project.id, sourceA, change.row);
      }
    });

    const outcome = await ctx.lander.checkLanding(ctx.project.id);

    expect(outcome).toBe("merged");
    expect(ctx.closed).toEqual([101, 701]);
    expect(ctx.comments.map((c) => c.number)).toEqual([101, 701]);
    expect((await ctx.batches.get(batchId))?.batch.reason).toMatch(
      /ghost-merged/,
    );
  });

  it("keeps a ghost-merged PR merged when the follow-up closed webhook arrives and guards concurrent reconciliation", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { landing } = await ctx.openBatchWithLandingPr({ skipSecond: true });
    const changes: PullRequestChange[] = [];
    ctx.states.onPullRequest(async (change) => {
      changes.push(change);
    });

    // Two concurrent checkLanding calls only claim, retell, comment, and close once.
    await Promise.all([
      ctx.lander.checkLanding(ctx.project.id),
      ctx.lander.checkLanding(ctx.project.id),
    ]);
    expect(ctx.comments.filter((c) => c.number === 701)).toHaveLength(1);
    expect(ctx.closed.filter((n) => n === 701)).toHaveLength(1);
    expect(
      changes.filter(
        (c) => c.row.id === landing.id && c.row.state === "merged",
      ),
    ).toHaveLength(1);

    // Closing the PR on GitHub delivers a `closed` (`merged: false`) webhook:
    // the row stays `merged` and never regresses to `closed`.
    changes.length = 0;
    const afterClose = await ctx.states.upsertFromForge(
      ctx.connection,
      {
        externalId: 1701,
        number: 701,
        title: "Land batch",
        url: `${FORGE_URL}/acme/web/pulls/701`,
        state: "closed",
        headRef: JobPullRequestLander.LANDING_BRANCH,
        headSha: HEAD_LAND,
        baseRef: "main",
        closedAt: "2026-12-18T00:20:00.000Z",
        updatedAt: "2026-12-18T00:20:00.000Z",
      },
      { event: "pull_request", action: "closed" },
    );
    expect(afterClose?.state).toBe("merged");
    expect(afterClose?.mergedAt).toBeTruthy();
    expect(
      changes.some(
        (c) => c.before?.state === "merged" && c.row.state === "closed",
      ),
    ).toBe(false);
  });

  it("prevents a delayed concurrent refresh() from overwriting state='merged' back to 'open' (#Q5670)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { landing } = await ctx.openBatchWithLandingPr({ skipSecond: true });
    const changes: PullRequestChange[] = [];
    let releaseSecondRefresh!: () => void;
    const secondRefreshGate = new Promise<void>((resolve) => {
      releaseSecondRefresh = resolve;
    });
    ctx.states.onPullRequest(async (change) => {
      changes.push(change);
      if (change.row.id === landing.id && change.row.state === "merged") {
        releaseSecondRefresh();
      }
    });

    // Simulate the Postgres interleaving where call B reads `state: "open"`
    // from the forge, pauses while call A reconciles the row to `merged`,
    // and then runs `upsertFromForge` with the stale `"open"` snapshot.
    const staleOpenSnapshot = { ...ctx.prs.get(701)! };
    let getCalls = 0;
    const baseGet = ctx.provider.getPullRequest.bind(ctx.provider);
    ctx.provider.getPullRequest = async (connection, number) => {
      getCalls += 1;
      if (number === 701 && getCalls === 2) {
        await secondRefreshGate;
        return staleOpenSnapshot;
      }
      return await baseGet(connection, number);
    };

    const outcomes = await Promise.all([
      ctx.lander.checkLanding(ctx.project.id),
      ctx.lander.checkLanding(ctx.project.id),
    ]);

    expect(outcomes.sort()).toEqual(["merged", "waiting"]);
    expect(ctx.comments.filter((c) => c.number === 701)).toHaveLength(1);
    expect(ctx.closed.filter((n) => n === 701)).toHaveLength(1);
    expect(
      changes.filter(
        (c) => c.row.id === landing.id && c.row.state === "merged",
      ),
    ).toHaveLength(1);
    const persisted = await ctx.rows.pullRequests.getById(landing.id);
    expect(persisted.state).toBe("merged");
  });

  it("still starts a rerun when behindBy > 0 and tree SHAs differ", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { batchId } = await ctx.openBatchWithLandingPr();
    ctx.setCompare({
      aheadBy: 6,
      behindBy: 2,
      baseTreeSha: TREE_OTHER,
      headTreeSha: TREE_LANDED,
      mergeBaseTreeSha: TREE_MERGE_BASE,
    });

    const outcome = await ctx.lander.checkLanding(ctx.project.id);

    expect(outcome).toBe("landing");
    expect(ctx.agentJobs.builtins).toHaveLength(1);
    expect((await ctx.batches.get(batchId))?.batch.status).toBe("open");
    expect(ctx.closed).toEqual([]);
  });

  it("does not treat an empty-tree-change PR or zero-commit PR as ghost-merged", async ({
    expect,
  }) => {
    const ctx = await setup();
    const { batchId } = await ctx.openBatchWithLandingPr();
    // Empty commit: head tree equals both base tree and merge-base tree.
    ctx.setCompare({
      aheadBy: 1,
      behindBy: 1,
      baseTreeSha: TREE_MERGE_BASE,
      headTreeSha: TREE_MERGE_BASE,
      mergeBaseTreeSha: TREE_MERGE_BASE,
    });

    const outcomeEmpty = await ctx.lander.checkLanding(ctx.project.id);
    expect(outcomeEmpty).toBe("landing");
    expect(ctx.agentJobs.builtins).toHaveLength(1);
    expect((await ctx.batches.get(batchId))?.batch.status).toBe("open");

    // Zero ahead commits: not a diverged ghost-merge.
    const ctxZero = await setup();
    await ctxZero.openBatchWithLandingPr();
    ctxZero.setCompare({
      aheadBy: 0,
      behindBy: 3,
      baseTreeSha: TREE_LANDED,
      headTreeSha: TREE_LANDED,
      mergeBaseTreeSha: TREE_MERGE_BASE,
    });
    const outcomeZero = await ctxZero.lander.checkLanding(ctxZero.project.id);
    expect(outcomeZero).toBe("landing");
    expect(ctxZero.agentJobs.builtins).toHaveLength(1);
  });

  it("reads base, head, and merge-base tree SHAs in GitHubClient.compareCommits with truncated fallback", async ({
    expect,
  }) => {
    const ctx = await setup();
    const transport = ctx.alepha.inject(StubGitHubTransport);
    const client = ctx.alepha.inject(GitHubClient);

    transport.handler = () => ({
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ahead_by: 2,
        behind_by: 2,
        base_commit: { commit: { tree: { sha: TREE_LANDED } } },
        merge_base_commit: { commit: { tree: { sha: TREE_MERGE_BASE } } },
        commits: [
          { sha: "4".repeat(40), commit: { tree: { sha: TREE_OTHER } } },
          { sha: HEAD_LAND, commit: { tree: { sha: TREE_LANDED } } },
        ],
      }),
    });

    const direct = await client.compareCommits(
      "tok",
      { owner: "acme", name: "web" },
      "main",
      HEAD_LAND,
    );
    expect(direct).toEqual({
      aheadBy: 2,
      behindBy: 2,
      baseTreeSha: TREE_LANDED,
      headTreeSha: TREE_LANDED,
      mergeBaseTreeSha: TREE_MERGE_BASE,
    });
    expect(transport.requests).toHaveLength(1);

    // Truncated commits list (>250 commits): falls back to reading head commit.
    transport.requests.length = 0;
    transport.handler = (req) => {
      if (req.url.includes("/compare/")) {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ahead_by: 300,
            behind_by: 300,
            base_commit: { commit: { tree: { sha: TREE_LANDED } } },
            merge_base_commit: { commit: { tree: { sha: TREE_MERGE_BASE } } },
            commits: [
              { sha: "5".repeat(40), commit: { tree: { sha: TREE_OTHER } } },
            ],
          }),
        };
      }
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ commit: { tree: { sha: TREE_LANDED } } }),
      };
    };

    const truncated = await client.compareCommits(
      "tok",
      { owner: "acme", name: "web" },
      "main",
      HEAD_LAND,
    );
    expect(truncated).toEqual({
      aheadBy: 300,
      behindBy: 300,
      baseTreeSha: TREE_LANDED,
      headTreeSha: TREE_LANDED,
      mergeBaseTreeSha: TREE_MERGE_BASE,
    });
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.url).toContain(`/commits/${HEAD_LAND}`);
  });
});
