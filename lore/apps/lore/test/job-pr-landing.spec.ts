import { generateKeyPairSync } from "node:crypto";

import {
  type AgentBuiltinRun,
  AgentJobs,
  type AgentJobRequest,
  GitHubDeliveryService,
  GitHubTransport,
  GitHubWebhookSignature,
  HostJobController,
  type HostJobSummary,
  JobPullRequestLander,
  LandingBatchService,
  ProjectController,
} from "@lore/core/api";
import {
  githubDeliveries,
  hostJobs,
  machines,
  projectRepositories,
  projects,
  pullRequests,
} from "@lore/core/schemas";
import { MemoryGitHubTransport } from "@lore/core/testing";
import { quests } from "@lore/plan/schemas";
import { AgentRunPreamble } from "@lore/prompts/api";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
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
  repositories = $repository(projectRepositories);
  pullRequests = $repository(pullRequests);
  projects = $repository(projects);
  quests = $repository(quests);
  machines = $repository(machines);
  jobs = $repository(hostJobs);
}

/**
 * The agent job port, as a spec sees it: every request recorded, and a
 * running job row written for it, so the lander counts its follow-ups.
 */
class RecordingAgentJobs extends AgentJobs {
  public readonly started: AgentJobRequest[] = [];
  public machineId?: string;
  /**
   * What `start` throws instead, as the real port does with no Agent host
   * or Prompts off.
   */
  public refusal?: Error;
  protected readonly rows = $repository(hostJobs);

  public readonly builtins: AgentBuiltinRun[] = [];

  /**
   * The landing job, as the real runner would start it: its job row on
   * `lore/land`, its subject the batch.
   */
  override async runBuiltin(request: AgentBuiltinRun) {
    if (this.refusal) throw this.refusal;
    this.builtins.push(request);
    const row = await this.rows.create({
      projectId: request.projectId,
      machineId: this.machineId!,
      kind: "agent",
      status: "running",
      startedBy: request.startedBy,
      input: {
        timeoutSeconds: 600,
        source: { mode: "write", branch: "lore/land" },
      },
      subjectType: JobPullRequestLander.LANDING_SUBJECT,
      subjectId: "batch",
      queuedAt: new Date().toISOString(),
    });
    return { jobId: row.id };
  }

  override async start(request: AgentJobRequest) {
    if (this.refusal) throw this.refusal;
    this.started.push(request);
    const row = await this.rows.create({
      projectId: request.projectId,
      machineId: this.machineId!,
      kind: "agent",
      status: "running",
      input: {
        timeoutSeconds: 600,
        source: { mode: "write", branch: request.source!.branch! },
      },
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      queuedAt: new Date().toISOString(),
    });
    return { id: row.id } as never;
  }
}

const SECRET = "webhook-secret";
const HEAD = "a".repeat(40);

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
 * Lore lands the pull requests its agent jobs leave open (#Q4690), driven
 * by signed deliveries over HTTP and GitHub's scripted answers.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-job-pr-landing-spec",
      GITHUB_APP_ID: "4242",
      GITHUB_APP_SLUG: "lore-acme",
      GITHUB_APP_CLIENT_ID: "Iv1.acme",
      GITHUB_APP_CLIENT_SECRET: "client-secret",
      GITHUB_APP_WEBHOOK_SECRET: SECRET,
      GITHUB_APP_PRIVATE_KEY: pkcs1,
    },
  });
  alepha.with({ provide: GitHubTransport, use: MemoryGitHubTransport });
  alepha.with({ provide: AgentJobs, use: RecordingAgentJobs });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);
  alepha.inject(TestEntityRepositories);
  const rows = alepha.inject(Rows);
  const lander = alepha.inject(JobPullRequestLander);
  await alepha.start();

  const project = await createTestProject(alepha, {
    title: "Acme web",
    capabilities: [{ key: "plan" }, { key: "prompts" }],
  });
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
  const machine = await rows.machines.create({
    projectId: project.id,
    createdBy: project.createdBy!,
    slug: "nfo1",
  });
  const agentJobs = alepha.inject(RecordingAgentJobs);
  agentJobs.machineId = machine.id;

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
  // GitHub's own view of each pull request, as a spec sets it.
  const live = new Map<number, Record<string, unknown>>();
  github.on("GET", /^\/repos\/acme\/web\/pulls\/(\d+)$/, (_request, match) => ({
    json: {
      node_id: `PR_${match[1]}`,
      ...live.get(Number(match[1])),
    },
  }));
  github.on("PUT", /^\/repos\/acme\/web\/pulls\/(\d+)\/merge$/, {
    json: { merged: true, sha: "f".repeat(40) },
  });
  github.on("POST", /^\/repos\/acme\/web\/issues\/(\d+)\/comments$/, {
    status: 201,
    json: { id: 1 },
  });
  github.on("PATCH", /^\/repos\/acme\/web\/pulls\/(\d+)$/, {
    json: { state: "closed" },
  });
  github.on("DELETE", /^\/repos\/acme\/web\/git\/refs\/heads\/.+$/, {
    status: 204,
  });

  const url = `${alepha.inject(NodeHttpServerProvider).hostname}/api/github/webhook`;
  const signer = alepha.inject(GitHubWebhookSignature);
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
    user: { login: "lore-acme[bot]", id: 123456 },
    head: { ref: "lore/q5", sha: HEAD, repo: { id: 101 } },
    base: { ref: "main" },
    ...over,
  });
  /**
   * A pull request opened, with its checks green, as GitHub reports it.
   */
  const open = async (
    over: Record<string, unknown> = {},
    mergeable = "clean",
  ) => {
    const data = pr(over);
    live.set(data.number as number, { ...data, mergeable_state: mergeable });
    await deliver("pull_request", { action: "opened", pull_request: data });
    await deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 77,
        head_sha: (data.head as { sha: string }).sha,
        status: "completed",
        conclusion: "success",
      },
    });
  };
  const job = (
    status: "running" | "succeeded" | "failed" | "cancelled",
    branch = "lore/q5",
  ) =>
    rows.jobs.create({
      projectId: project.id,
      machineId: machine.id,
      kind: "agent",
      status,
      startedBy: project.createdBy!,
      input: { timeoutSeconds: 600, source: { mode: "write", branch } },
      queuedAt: new Date().toISOString(),
      ...(status === "running" ? {} : { endedAt: new Date().toISOString() }),
    });
  const merges = () =>
    github.sent("PUT", /^\/repos\/acme\/web\/pulls\/\d+\/merge$/);
  const batches = alepha.inject(LandingBatchService);
  const projectRow = () =>
    rows.projects.getOne({ where: { id: { eq: project.id } } });
  /**
   * The wait runs out: its due time put in the past, then the delayed job's
   * handler.
   */
  const expire = async () => {
    const at = (await projectRow()).landingDueAt;
    if (at) {
      await rows.projects.updateById(project.id, {
        landingDueAt: new Date(Date.parse(at) - 10 * 60_000).toISOString(),
      });
    }
    return lander.landDue(project.id);
  };
  /**
   * A job's end, as the host reports it.
   */
  const ended = async (
    jobId: string,
    status: HostJobSummary["status"] = "succeeded",
  ) => {
    const row = await rows.jobs.getOne({ where: { id: { eq: jobId } } });
    await rows.jobs.updateById(jobId, {
      status,
      endedAt: new Date().toISOString(),
    });
    await alepha.events.emit("host:job:ended", {
      job: {
        id: row.id,
        projectId: row.projectId,
        kind: "agent",
        status,
        queuedAt: row.queuedAt,
        input: row.input,
        ...(row.subjectType ? { subjectType: row.subjectType } : {}),
        ...(row.subjectId ? { subjectId: row.subjectId } : {}),
      } as HostJobSummary,
    });
  };
  /**
   * A second job pull request, on quest 6's branch.
   */
  const second = () => ({
    id: 9010,
    number: 130,
    title: "Fix the logout (#Q6)",
    html_url: "https://github.com/acme/web/pull/130",
    head: { ref: "lore/q6", sha: "e".repeat(40), repo: { id: 101 } },
  });
  /**
   * The landing pull request the landing job opens.
   */
  const landingPr = (over: Record<string, unknown> = {}) =>
    pr({
      id: 9200,
      number: 200,
      title: "Land #118, #130",
      html_url: "https://github.com/acme/web/pull/200",
      head: { ref: "lore/land", sha: "9".repeat(40), repo: { id: 101 } },
      ...over,
    });
  return {
    alepha,
    rows,
    lander,
    project,
    quest5,
    github,
    live,
    deliver,
    pr,
    open,
    job,
    merges,
    agentJobs,
    batches,
    projectRow,
    expire,
    ended,
    second,
    landingPr,
  };
};

describe("the lander: the wait, then one decision (#Q5101)", () => {
  it("merges a lone pull request, green and clean, once the wait ran out, at the sha it checked, and starts no job", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    // Armed, not merged: the wait comes first.
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
    expect(ctx.merges()).toHaveLength(0);
    expect(await ctx.lander.landDue(ctx.project.id)).toBe("nothing");
    expect(await ctx.expire()).toBe("merged");
    const sent = ctx.merges();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain("/repos/acme/web/pulls/118/merge");
    expect(JSON.parse(sent[0]!.body as string)).toEqual({
      merge_method: "rebase",
      sha: HEAD,
    });
    expect(ctx.agentJobs.builtins).toHaveLength(0);
    expect(ctx.agentJobs.started).toHaveLength(0);
    // Claimed: a second run of the job finds nothing due.
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
    expect(await ctx.lander.landDue(ctx.project.id)).toBe("nothing");
  });

  it("gives three pull requests ready minutes apart one batch: each edge pushes the wait back", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    const first = (await ctx.projectRow()).landingDueAt!;
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    const pushed = (await ctx.projectRow()).landingDueAt!;
    expect(pushed >= first).toBe(true);
    await ctx.job("succeeded", "lore/q7");
    await ctx.open({
      id: 9011,
      number: 131,
      title: "Fix the signup (#Q7)",
      html_url: "https://github.com/acme/web/pull/131",
      head: { ref: "lore/q7", sha: "8".repeat(40), repo: { id: 101 } },
    });
    expect(await ctx.expire()).toBe("landing");
    expect(ctx.merges()).toHaveLength(0);
    const batch = await ctx.batches.openOf(ctx.project.id);
    const found = await ctx.batches.get(batch!.id);
    expect(found!.sources).toHaveLength(3);
    expect(found!.batch.runs).toBe(1);
    expect(ctx.agentJobs.builtins).toEqual([
      {
        projectId: ctx.project.id,
        name: "land-pull-requests",
        startedBy: ctx.project.createdBy,
        cause: { kind: "landing" },
      },
    ]);
    // The source of quest 5 records the quest it carries.
    const quest5Source = found!.sources.find((it) =>
      it.questIds?.includes(ctx.quest5.id),
    );
    expect(quest5Source).toBeTruthy();
  });

  it("is not re-armed by a sweep or by the landing job's own end, and is by a write job's end", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    expect(await ctx.expire()).toBe("landing");
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
    await ctx.lander.sweep();
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
    // The landing job ends without a landing pull request: every source
    // skipped. The batch ends, and nothing re-arms.
    const batch = await ctx.batches.openOf(ctx.project.id);
    await ctx.ended(batch!.jobId!, "failed");
    expect((await ctx.batches.get(batch!.id))!.batch.status).toBe("abandoned");
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
    // A write job's end does.
    const other = await ctx.job("running", "lore/q9");
    await ctx.ended(other.id);
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
  });

  it("never retakes a pull request skipped at its head sha, until its branch moves", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    await ctx.expire();
    const batch = await ctx.batches.openOf(ctx.project.id);
    const [row118] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 118 } },
    });
    await ctx.batches.skip(batch!.id, row118!.id, "conflicts with #130");
    await ctx.batches.end(batch!.id, "closed");
    // Re-armed by the batch's end, with #130 only.
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
    const ready = await ctx.lander.ready(ctx.project.id);
    expect(ready.map((it) => it.row.number)).toEqual([130]);
    // A new push on #118 brings it back.
    const moved = ctx.pr({
      head: { ref: "lore/q5", sha: "7".repeat(40), repo: { id: 101 } },
    });
    ctx.live.set(118, { ...moved, mergeable_state: "clean" });
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: moved,
    });
    expect(
      (await ctx.lander.ready(ctx.project.id)).map((it) => it.row.number),
    ).toEqual([118, 130]);
  });

  it("merges nothing, lone pull requests included, while a batch is open", async ({
    expect,
  }) => {
    const ctx = await setup();
    const held = await ctx.batches.open(ctx.project.id, []);
    await ctx.job("succeeded");
    await ctx.open();
    expect(await ctx.expire()).toBe("nothing");
    expect(ctx.merges()).toHaveLength(0);
    // The batch's end re-arms the wait for what is still ready.
    await ctx.batches.end(held!.batch.id, "merged");
    expect(await ctx.expire()).toBe("merged");
  });

  it("starts one landing job when two isolates decide at once", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    const at = (await ctx.projectRow()).landingDueAt!;
    await ctx.rows.projects.updateById(ctx.project.id, {
      landingDueAt: new Date(Date.parse(at) - 10 * 60_000).toISOString(),
    });
    const both = await Promise.all([
      ctx.lander.landDue(ctx.project.id),
      ctx.lander.landDue(ctx.project.id),
    ]);
    expect(both.filter((it) => it === "landing")).toHaveLength(1);
    expect(ctx.agentJobs.builtins).toHaveLength(1);
    // Two decisions past the claim (Land now and the wait) open one batch.
    const again = await Promise.all([
      ctx.lander.land(ctx.project.id),
      ctx.lander.land(ctx.project.id),
    ]);
    expect(again.map((it) => it.outcome)).toEqual(["nothing", "nothing"]);
    expect(ctx.agentJobs.builtins).toHaveLength(1);
  });

  it("gives a lone pull request with a red check or a conflict the landing job, as a batch of one", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open({}, "dirty");
    expect(await ctx.expire()).toBe("landing");
    expect(ctx.merges()).toHaveLength(0);
    const batch = await ctx.batches.openOf(ctx.project.id);
    expect((await ctx.batches.sourcesOf(batch!.id)).length).toBe(1);
  });

  it("waits on a lone pull request whose checks still run, and merges it when their delivery says green", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    const data = ctx.pr();
    ctx.live.set(118, { ...data, mergeable_state: "clean" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    expect(await ctx.expire()).toBe("waiting");
    expect(ctx.merges()).toHaveLength(0);
    expect(ctx.agentJobs.builtins).toHaveLength(0);
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 77,
        head_sha: HEAD,
        status: "completed",
        conclusion: "success",
      },
    });
    expect(ctx.merges()).toHaveLength(1);
  });

  it("reads again the checks a row still reads as pending, and merges it once GitHub says green (#Q5089)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    // Suite 82's completion never reached the row: lost, or overwritten by
    // a check run of it handled at the same time.
    const data = ctx.pr();
    ctx.live.set(118, { ...data, mergeable_state: "clean" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    await ctx.deliver("check_run", {
      action: "created",
      check_run: {
        id: 501,
        name: "test",
        head_sha: HEAD,
        status: "in_progress",
        check_suite: { id: 82 },
      },
    });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 81,
        head_sha: HEAD,
        status: "completed",
        conclusion: "success",
      },
    });
    const row = async () =>
      (
        await ctx.rows.pullRequests.findMany({
          where: { number: { eq: 118 } },
        })
      )[0]!;
    expect((await row()).checks).toBe("pending");

    // GitHub, asked, says every run finished green.
    ctx.github.on("GET", /^\/repos\/acme\/web\/commits\/a+\/statuses$/, {
      json: [],
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/commits\/a+\/check-runs$/, {
      json: {
        total_count: 2,
        check_runs: [
          {
            id: 500,
            name: "checks",
            status: "completed",
            conclusion: "success",
            check_suite: { id: 81 },
          },
          {
            id: 501,
            name: "test",
            status: "completed",
            conclusion: "success",
            check_suite: { id: 82 },
          },
        ],
      },
    });
    expect(await ctx.expire()).toBe("merged");
    expect((await row()).checks).toBe("passing");
    const sent = ctx.merges();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain("/repos/acme/web/pulls/118/merge");
  });

  it("reads a lone pull request's pending checks again after the wait when their delivery is lost, and lands it (#Q5142)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    const data = ctx.pr();
    ctx.live.set(118, { ...data, mergeable_state: "clean" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    // GitHub has nothing yet: the checks still run.
    ctx.github.on("GET", /^\/repos\/acme\/web\/commits\/a+\/statuses$/, {
      json: [],
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/commits\/a+\/check-runs$/, {
      json: { total_count: 0, check_runs: [] },
    });
    expect(await ctx.expire()).toBe("waiting");
    const [row] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 118 } },
    });
    // Nothing armed: the recheck looks, not the wait.
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
    // Their completion is never delivered; GitHub, asked, says green.
    ctx.github.on("GET", /^\/repos\/acme\/web\/commits\/a+\/check-runs$/, {
      json: {
        total_count: 1,
        check_runs: [
          {
            id: 500,
            name: "checks",
            status: "completed",
            conclusion: "success",
            check_suite: { id: 81 },
          },
        ],
      },
    });
    expect(await ctx.lander.recheckLone(ctx.project.id, row!.id)).toBe(
      "merged",
    );
    expect(ctx.merges()).toHaveLength(1);
    // A recheck of a row no longer pending decides nothing.
    expect(await ctx.lander.recheckLone(ctx.project.id, row!.id)).toBe(
      "nothing",
    );
  });

  it("refuses a draft, a fork and a job that failed, and lands nothing under the review policy", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("failed");
    await ctx.open();
    // A fork naming its branch like a job's.
    await ctx.job("succeeded", "lore/q8");
    await ctx.open({
      id: 9004,
      number: 121,
      html_url: "https://github.com/acme/web/pull/121",
      head: { ref: "lore/q8", sha: "d".repeat(40), repo: { id: 999 } },
    });
    await ctx.job("succeeded", "lore/q6");
    await ctx.open({ ...ctx.second(), draft: true });
    expect(await ctx.lander.ready(ctx.project.id)).toEqual([]);
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();

    const controller = ctx.alepha.inject(ProjectController);
    const user = { id: ctx.project.createdBy!, roles: ["user"] };
    await controller.updateProjectById.run(
      { params: { id: ctx.project.id }, body: { jobMergePolicy: "review" } },
      { user },
    );
    await ctx.deliver("pull_request", {
      action: "ready_for_review",
      pull_request: ctx.second(),
    });
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
    expect(await ctx.lander.land(ctx.project.id)).toEqual({
      outcome: "nothing",
    });
  });

  it("lands a member's own pull request with no job behind it, alone once the wait ran out (#Q5189)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.open({
      id: 9003,
      number: 120,
      html_url: "https://github.com/acme/web/pull/120",
      user: { login: "adam", id: 556 },
      head: { ref: "fix/scope", sha: "c".repeat(40), repo: { id: 101 } },
    });
    // Opened green: the edge armed the wait.
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
    expect(await ctx.expire()).toBe("merged");
    const sent = ctx.merges();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain("/repos/acme/web/pulls/120/merge");
    expect(ctx.agentJobs.started).toHaveLength(0);
  });

  it("stacks a member's pull request and a job's into one batch (#Q5189)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.open({
      id: 9003,
      number: 120,
      html_url: "https://github.com/acme/web/pull/120",
      user: { login: "adam", id: 556 },
      head: { ref: "fix/scope", sha: "c".repeat(40), repo: { id: 101 } },
    });
    const ready = await ctx.lander.ready(ctx.project.id);
    expect(ready.map((it) => it.row.number).sort((a, b) => a - b)).toEqual([
      118, 120,
    ]);
    expect(ready.find((it) => it.row.number === 120)!.job).toBeUndefined();
    expect(await ctx.expire()).toBe("landing");
    expect(ctx.merges()).toHaveLength(0);
    const batch = await ctx.batches.openOf(ctx.project.id);
    const sources = await ctx.batches.sourcesOf(batch!.id);
    expect(sources).toHaveLength(2);
  });

  it("is re-armed daily for a member's pull request whose edge was lost (#Q5189)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.open({
      id: 9003,
      number: 120,
      html_url: "https://github.com/acme/web/pull/120",
      user: { login: "adam", id: 556 },
      head: { ref: "fix/scope", sha: "c".repeat(40), repo: { id: 101 } },
    });
    await ctx.rows.projects.updateById(ctx.project.id, {
      landingDueAt: null as never,
    });
    expect(await ctx.lander.rearm()).toEqual([ctx.project.id]);
    expect(await ctx.expire()).toBe("merged");
  });

  it("turns on GitHub's auto-merge under the github policy, and when a merge queue refuses the App", async ({
    expect,
  }) => {
    const ctx = await setup();
    const controller = ctx.alepha.inject(ProjectController);
    const user = { id: ctx.project.createdBy!, roles: ["user"] };
    await controller.updateProjectById.run(
      { params: { id: ctx.project.id }, body: { jobMergePolicy: "github" } },
      { user },
    );
    let refuse = false;
    ctx.github.on("POST", /^\/graphql$/, () =>
      refuse
        ? {
            json: {
              errors: [{ message: "Pull request is in clean status" }],
            },
          }
        : {
            json: {
              data: {
                enablePullRequestAutoMerge: { pullRequest: { number: 1 } },
              },
            },
          },
    );
    await ctx.job("succeeded");
    await ctx.open();
    expect(await ctx.expire()).toBe("auto-merge");
    expect(ctx.merges()).toHaveLength(0);

    // GitHub refuses auto-merge on a pull request already clean: the App
    // merges it then, as auto-merge would have at once.
    refuse = true;
    expect(await ctx.lander.land(ctx.project.id)).toEqual({
      outcome: "merged",
    });
    expect(ctx.merges()).toHaveLength(1);
    refuse = false;

    // Back to the default, on a repository with a merge queue.
    await controller.updateProjectById.run(
      { params: { id: ctx.project.id }, body: { jobMergePolicy: null } },
      { user },
    );
    ctx.github.on("PUT", /^\/repos\/acme\/web\/pulls\/(\d+)\/merge$/, {
      status: 405,
      json: { message: "Changes must be made through the merge queue" },
    });
    expect(await ctx.lander.land(ctx.project.id)).toEqual({
      outcome: "auto-merge",
    });
  });

  it("refuses to start a landing job with no Agent host, ending the batch abandoned", async ({
    expect,
  }) => {
    const ctx = await setup();
    ctx.agentJobs.refusal = new Error("No Agent host");
    await ctx.job("succeeded");
    await ctx.open({}, "dirty");
    expect(await ctx.expire()).toBe("nothing");
    expect(await ctx.batches.openOf(ctx.project.id)).toBeUndefined();
    const [ended] = await ctx.batches.recent(ctx.project.id);
    expect(ended).toMatchObject({ status: "abandoned" });
    expect(ended!.reason).toContain("No Agent host");
  });
});

describe("the landing pull request (#Q5101)", () => {
  /**
   * Two ready pull requests in one batch, its landing job at work and its
   * landing pull request opened.
   */
  const landing = async (mergeable = "clean") => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    await ctx.expire();
    const data = ctx.landingPr();
    ctx.live.set(200, { ...data, mergeable_state: mergeable });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 90,
        head_sha: "9".repeat(40),
        status: "completed",
        conclusion: "success",
      },
    });
    const batch = (await ctx.batches.openOf(ctx.project.id))!;
    return { ...ctx, batch };
  };

  it("is recorded on the batch, and merged by the App once its job ended green and clean", async ({
    expect,
  }) => {
    const ctx = await landing();
    expect(ctx.batch.landingPullRequestId).toBeTruthy();
    // Its job still runs: nothing merges.
    expect(ctx.merges()).toHaveLength(0);
    await ctx.ended(ctx.batch.jobId!);
    const sent = ctx.merges();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain("/pulls/200/merge");
  });

  it("is run again on the same batch when it stopped being mergeable, then given up on after its third run", async ({
    expect,
  }) => {
    const ctx = await landing("behind");
    await ctx.ended(ctx.batch.jobId!);
    expect(ctx.agentJobs.builtins).toHaveLength(2);
    let batch = (await ctx.batches.get(ctx.batch.id))!.batch;
    expect(batch.runs).toBe(2);
    await ctx.ended(batch.jobId!);
    expect(ctx.agentJobs.builtins).toHaveLength(3);
    batch = (await ctx.batches.get(ctx.batch.id))!.batch;
    await ctx.ended(batch.jobId!);
    // No fourth run: the landing pull request is closed with a comment.
    expect(ctx.agentJobs.builtins).toHaveLength(3);
    const ended = (await ctx.batches.get(ctx.batch.id))!;
    expect(ended.batch.status).toBe("abandoned");
    expect(ended.batch.reason).toContain("after 3 landing runs");
    expect(
      ctx.github.sent("POST", /^\/repos\/acme\/web\/issues\/200\/comments$/),
    ).toHaveLength(1);
    expect(
      ctx.github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/200$/),
    ).toHaveLength(1);
    // Its sources are skipped at their head, and quest 5 is flagged.
    expect(ended.sources.every((it) => it.outcome === "skipped")).toBe(true);
    expect(await ctx.lander.ready(ctx.project.id)).toEqual([]);
    const quest = await ctx.rows.quests.findById(ctx.quest5.id);
    expect(quest!.tags).toContain("needs-answer");
  });

  it("reads a red check again from GitHub before running again, and merges a landing pull request whose check was rerun green (#Q5202)", async ({
    expect,
  }) => {
    const ctx = await landing();
    // Lore holds a red the rerun on GitHub already replaced.
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 90,
        head_sha: "9".repeat(40),
        status: "completed",
        conclusion: "failure",
      },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/commits\/([^/]+)\/check-runs$/, {
      json: {
        check_runs: [
          {
            id: 501,
            name: "gate",
            status: "completed",
            conclusion: "success",
            check_suite: { id: 91 },
          },
        ],
      },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/commits\/([^/]+)\/statuses$/, {
      json: [],
    });
    await ctx.ended(ctx.batch.jobId!);
    // No second run: it merged.
    expect(ctx.agentJobs.builtins).toHaveLength(1);
    expect(ctx.merges().map((it) => it.url)).toEqual([
      expect.stringContaining("/pulls/200/merge"),
    ]);
  });

  it("ends the batch closed and closes its landing pull request, with no run, once every source merged outside it (#Q5202)", async ({
    expect,
  }) => {
    const ctx = await landing("dirty");
    // A member merged both sources by hand while the landing job worked.
    for (const data of [ctx.pr(), ctx.pr(ctx.second())]) {
      await ctx.deliver("pull_request", {
        action: "closed",
        pull_request: {
          ...data,
          state: "closed",
          merged: true,
          merged_at: "2026-12-15T14:13:00Z",
        },
      });
    }
    await ctx.ended(ctx.batch.jobId!);
    expect(ctx.agentJobs.builtins).toHaveLength(1);
    const ended = (await ctx.batches.get(ctx.batch.id))!;
    expect(ended.batch.status).toBe("closed");
    expect(ended.batch.reason).toContain("merged or closed outside it");
    expect(
      ctx.github.sent("PATCH", /^\/repos\/acme\/web\/pulls\/200$/),
    ).toHaveLength(1);
    expect(ctx.merges()).toHaveLength(0);
  });
});

describe("a landing batch held on the base's red (#Q5118)", () => {
  it("holds the batch without counting the run or giving it up, merges a green pull request beside it, and runs it again once the base receives a merge", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    await ctx.expire();
    const landing = ctx.landingPr();
    ctx.live.set(200, { ...landing, mergeable_state: "clean" });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: landing,
    });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 90,
        head_sha: "9".repeat(40),
        status: "completed",
        conclusion: "failure",
      },
    });
    let batch = (await ctx.batches.openOf(ctx.project.id))!;
    expect(batch.runs).toBe(1);

    // The run finds main red on the same check, holds the batch and ends.
    await ctx.batches.hold(batch.id, "docs-check is red on main too");
    await ctx.ended(batch.jobId!);
    batch = (await ctx.batches.openOf(ctx.project.id))!;
    expect(batch.heldAt).toBeTruthy();
    expect(batch.runs).toBe(0);
    // Land now's button stays on: a green pull request merges beside it.
    expect(await ctx.lander.openLanding(ctx.project.id)).toMatchObject({
      open: true,
      held: true,
    });
    expect(ctx.agentJobs.builtins).toHaveLength(1);
    // However often it is looked at, nothing runs and nothing is given up.
    for (let i = 0; i < 4; i++) {
      expect(await ctx.lander.checkLanding(ctx.project.id)).toBe("waiting");
      await ctx.lander.sweep();
    }
    expect(ctx.agentJobs.builtins).toHaveLength(1);
    expect((await ctx.batches.openOf(ctx.project.id))?.id).toBe(batch.id);

    // The base's fix, a job pull request green and clean, merges beside it.
    await ctx.job("succeeded", "lore/q7");
    const fix = {
      id: 9020,
      number: 140,
      title: "Fix the docs check (#Q7)",
      html_url: "https://github.com/acme/web/pull/140",
      head: { ref: "lore/q7", sha: "c".repeat(40), repo: { id: 101 } },
    };
    await ctx.open(fix);
    expect(await ctx.expire()).toBe("merged");
    const merged = ctx.merges();
    expect(merged).toHaveLength(1);
    expect(merged[0]!.url).toContain("/pulls/140/merge");

    // Its merge reaches main: the batch is released and run again.
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({
        ...fix,
        state: "closed",
        merged: true,
        merged_at: "2026-12-14T23:30:00Z",
      }),
    });
    batch = (await ctx.batches.openOf(ctx.project.id))!;
    expect(batch.heldAt).toBeUndefined();
    expect(batch.runs).toBe(1);
    expect(ctx.agentJobs.builtins).toHaveLength(2);
  });
});

describe("Land now, and Land the PR (#Q5101, #Q4696, #Q5087)", () => {
  const as = (ctx: Awaited<ReturnType<typeof setup>>) => {
    const controller = ctx.alepha.inject(HostJobController);
    const user = { id: ctx.project.createdBy!, roles: ["user"] };
    return {
      now: () =>
        controller.landNow.run(
          { params: { projectId: ctx.project.id } },
          { user },
        ),
      byNumber: (number: number, note?: string) =>
        controller.landProjectPullRequest.run(
          {
            params: { projectId: ctx.project.id, number },
            body: note ? { note } : {},
          },
          { user },
        ),
      fromJob: (jobId: string, number: number, note?: string) =>
        controller.landJobPullRequest.run(
          { params: { jobId, number }, body: note ? { note } : {} },
          { user },
        ),
    };
  };

  it("lands without the wait, and is refused when nothing is ready or while a batch is landing, naming its landing pull request", async ({
    expect,
  }) => {
    const ctx = await setup();
    const land = as(ctx);
    await expect(land.now()).rejects.toThrow(
      "No job pull request is ready to land",
    );
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    const started = await land.now();
    expect(started.outcome).toBe("landing");
    expect(started.jobId).toBeTruthy();
    expect(ctx.agentJobs.builtins[0]!.cause).toEqual({
      kind: "landing",
      byHand: true,
    });
    // The wait was skipped, not left to decide again.
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
    await expect(land.now()).rejects.toThrow(
      "its job has not opened its landing pull request yet",
    );
    const data = ctx.landingPr();
    ctx.live.set(200, { ...data, mergeable_state: "clean" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    await expect(land.now()).rejects.toThrow(
      "A batch is landing in pull request #200",
    );
    await expect(land.byNumber(118)).rejects.toThrow(
      "A batch is landing in pull request #200",
    );
  });

  it("Land the PR clears the pull request's skip, keeps the note under its source, and merges a lone green one at once", async ({
    expect,
  }) => {
    const ctx = await setup();
    const land = as(ctx);
    const job = await ctx.job("succeeded");
    await ctx.open({}, "dirty");
    await ctx.expire();
    const first = (await ctx.batches.openOf(ctx.project.id))!;
    const [row] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 118 } },
    });
    await ctx.batches.skip(first.id, row!.id, "the fee tiers conflict");
    await ctx.ended(first.jobId!);
    expect(await ctx.lander.ready(ctx.project.id)).toEqual([]);

    await expect(land.byNumber(119)).rejects.toThrow(
      "Pull request #119 is not one Lore knows on acme/web",
    );
    const answer = await land.fromJob(
      job.id,
      118,
      "the conflict is in the fee tiers",
    );
    expect(answer.outcome).toBe("landing");
    const batch = (await ctx.batches.openOf(ctx.project.id))!;
    const [source] = await ctx.batches.sourcesOf(batch.id);
    expect(source).toMatchObject({
      pullRequestId: row!.id,
      note: "the conflict is in the fee tiers",
    });
    await ctx.ended(batch.jobId!);

    // Clean now, and alone: merged at once, no job.
    ctx.live.set(118, { ...ctx.pr(), mergeable_state: "clean" });
    const before = ctx.agentJobs.builtins.length;
    expect(await land.byNumber(118)).toEqual({ outcome: "merged" });
    expect(ctx.agentJobs.builtins).toHaveLength(before);
    expect(ctx.merges()).toHaveLength(1);
  });

  it("Land the PR refuses with the reason: the job still runs, not the job's, a draft", async ({
    expect,
  }) => {
    const ctx = await setup();
    const land = as(ctx);
    const running = await ctx.job("running");
    await ctx.open();
    await expect(land.fromJob(running.id, 118)).rejects.toThrow(
      "This job is still running",
    );
    const other = await ctx.job("succeeded", "lore/q6");
    await expect(land.fromJob(other.id, 118)).rejects.toThrow(
      "Pull request #118 is not this job's",
    );
    await ctx.open({ ...ctx.second(), draft: true });
    await expect(land.fromJob(other.id, 130)).rejects.toThrow(
      "is a draft: mark it ready for review first",
    );
  });

  /**
   * A member's own pull request, a session's, no job behind it.
   */
  const session = (over: Record<string, unknown> = {}) => ({
    id: 9003,
    number: 120,
    title: "Docs catch up",
    html_url: "https://github.com/acme/web/pull/120",
    user: { login: "adam", id: 556 },
    head: { ref: "docs/catch-up", sha: "c".repeat(40), repo: { id: 101 } },
    ...over,
  });

  it("Land the PR by number lands a pull request no job opened, its skip cleared, and stacks it with a job's (#Q5333)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const land = as(ctx);
    await ctx.open(session());
    const [row] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 120 } },
    });
    // A landing run skipped it at its head: the lander's cycle leaves it.
    const opened = await ctx.batches.open(ctx.project.id, [
      { pullRequestId: row!.id, headSha: row!.headSha },
    ]);
    await ctx.batches.skip(opened!.batch.id, row!.id, "a conflict");
    await ctx.batches.end(
      opened!.batch.id,
      "abandoned",
      "every source skipped",
    );
    expect(await ctx.lander.ready(ctx.project.id)).toEqual([]);

    // Alone, green and clean: merged at once, no job, its skip gone.
    expect(await land.byNumber(120)).toEqual({ outcome: "merged" });
    expect(await ctx.batches.skippedAt(row!.id, row!.headSha)).toBeFalsy();
    const sent = ctx.merges();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain("/pulls/120/merge");
    expect(ctx.agentJobs.builtins).toHaveLength(0);

    // Beside a job's ready pull request: one batch, the note under it.
    const other = await setup();
    await other.job("succeeded");
    await other.open();
    await other.open(session());
    const answer = await as(other).byNumber(120, "the docs only");
    expect(answer.outcome).toBe("landing");
    const batch = (await other.batches.openOf(other.project.id))!;
    const sources = await other.batches.sourcesOf(batch.id);
    expect(sources).toHaveLength(2);
    const [mine] = await other.rows.pullRequests.findMany({
      where: { number: { eq: 120 } },
    });
    expect(sources.find((it) => it.pullRequestId === mine!.id)?.note).toBe(
      "the docs only",
    );
  });

  it("Land the PR by number refuses a pull request no job opened with what it lacks (#Q5333)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const land = as(ctx);
    await ctx.open(session({ draft: true }));
    await expect(land.byNumber(120)).rejects.toThrow(
      "Pull request #120 is a draft: mark it ready for review first",
    );
    await ctx.open(
      session({
        id: 9004,
        number: 121,
        html_url: "https://github.com/acme/web/pull/121",
        base: { ref: "develop" },
      }),
    );
    await expect(land.byNumber(121)).rejects.toThrow(
      "Pull request #121 goes into develop: Lore lands only into main",
    );
    await ctx.open(
      session({
        id: 9005,
        number: 122,
        html_url: "https://github.com/acme/web/pull/122",
        head: { ref: "lore/q9", sha: "d".repeat(40), repo: { id: 101 } },
      }),
    );
    await expect(land.byNumber(122)).rejects.toThrow(
      "is on a job's branch (lore/q9) no recent job opened",
    );
    await ctx.job("running", "lore/q9");
    await expect(land.byNumber(122)).rejects.toThrow(
      "A job is still working on lore/q9",
    );
    await ctx.open(
      session({
        id: 9007,
        number: 124,
        html_url: "https://github.com/acme/web/pull/124",
        head: { ref: "lore/land", sha: "e".repeat(40), repo: { id: 101 } },
      }),
    );
    await ctx.job("running", "lore/land");
    await expect(land.byNumber(124)).rejects.toThrow(
      "Pull request #124 is a landing pull request",
    );
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: { ...ctx.pr(session()), state: "closed" },
    });
    await expect(land.byNumber(120)).rejects.toThrow(
      "Pull request #120 is closed",
    );
    expect(ctx.merges()).toHaveLength(0);
  });
});

describe("what a job is told, and what main received (#Q4690)", () => {
  it("tells a write job how the project's pull requests land, above its prompt", async ({
    expect,
  }) => {
    const ctx = await setup();
    const preamble = ctx.alepha.inject(AgentRunPreamble);
    const write = {
      mode: "write" as const,
      branch: "lore/q5",
    };
    // One text whatever the policy: Quest Flow — no job pushes to base or opens a PR.
    for (const policy of [undefined, "review", "github"] as const) {
      const text = preamble.render(
        write,
        "https://github.com/acme/web",
        policy,
      );
      expect(text).toContain("Quest Flow (no pull requests)");
      expect(text).toContain(
        "Never push directly to the base branch, never open a pull request",
      );
      expect(text).not.toContain("gh pr merge");
    }
    // A read job does not land branches.
    expect(
      preamble.render({ mode: "read" }, "https://github.com/acme/web"),
    ).not.toContain("Quest Flow (no pull requests)");
  });

  it("records on the quest the commit main received from a merge Lore made", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.expire();
    expect(ctx.merges()).toHaveLength(1);
    // GitHub's push to main after the App's rebase merge.
    await ctx.deliver("push", {
      ref: "refs/heads/main",
      sender: { login: "lore-acme[bot]" },
      commits: [{ id: "f".repeat(40), message: "fix: the login redirect #Q5" }],
    });
    const quest = await ctx.rows.quests.findById(ctx.quest5.id);
    expect(quest!.commits).toEqual([
      expect.objectContaining({ sha: "f".repeat(40) }),
    ]);
  });
});

describe("a batch whose run is in flight or lost (#Q5101)", () => {
  it("waits on a run counted whose job is not recorded yet, never starting a second one", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open({}, "dirty");
    await ctx.expire();
    const batch = (await ctx.batches.openOf(ctx.project.id))!;
    const first = batch.jobId!;
    const data = ctx.landingPr();
    ctx.live.set(200, { ...data, mergeable_state: "behind" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    // Another isolate counted the next run and is starting it.
    expect(await ctx.batches.rerun(batch.id)).toBe(true);
    await ctx.ended(first);
    expect(await ctx.lander.checkLanding(ctx.project.id)).toBe("waiting");
    expect(ctx.agentJobs.builtins).toHaveLength(1);
  });

  it("ends a batch whose run never started once the sweep finds it orphaned", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open({}, "dirty");
    await ctx.expire();
    const batch = (await ctx.batches.openOf(ctx.project.id))!;
    // The run counted, its start lost before its job was recorded.
    expect(await ctx.batches.rerun(batch.id)).toBe(true);
    await ctx.lander.sweep();
    expect(await ctx.batches.openOf(ctx.project.id)).toBeDefined();
    await ctx.alepha
      .inject(DateTimeProvider)
      .travel(JobPullRequestLander.ORPHAN_HOURS + 1, "hours");
    await ctx.lander.sweep();
    expect(await ctx.batches.openOf(ctx.project.id)).toBeUndefined();
    const [ended] = await ctx.batches.recent(ctx.project.id);
    expect(ended).toMatchObject({ status: "abandoned" });
    expect(ended!.reason).toContain("never started");
  });

  it("arms the wait again when a batch is abandoned and a pull request outside it is ready", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open({}, "dirty");
    await ctx.expire();
    const batch = (await ctx.batches.openOf(ctx.project.id))!;
    // A second pull request becomes ready while the batch lands: its wait
    // runs out with the batch open, and nothing starts.
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    expect(await ctx.expire()).toBe("nothing");
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
    // The landing run fails before opening its landing pull request.
    await ctx.ended(batch.jobId!, "failed");
    expect(await ctx.batches.openOf(ctx.project.id)).toBeUndefined();
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
  });
});

describe("a pull request's state when GitHub's deliveries disagree (#Q5200)", () => {
  it("reads GitHub again when a push of the same second as ready_for_review says draft, so the pull request is ready and armed", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    const at = "2026-12-15T12:38:08Z";
    const draft = ctx.pr({ draft: true, updated_at: "2026-12-15T12:30:00Z" });
    ctx.live.set(118, { ...draft, mergeable_state: "clean" });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: draft,
    });
    // GitHub now: ready, at that second.
    ctx.live.set(118, {
      ...ctx.pr({ draft: false, updated_at: at }),
      mergeable_state: "clean",
    });
    await ctx.deliver("pull_request", {
      action: "ready_for_review",
      pull_request: ctx.pr({ draft: false, updated_at: at }),
    });
    await ctx.rows.projects.updateById(ctx.project.id, {
      landingDueAt: null as never,
    });
    // The push's payload, built while it was a draft, arrives last.
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({ draft: true, updated_at: at }),
    });
    const row = await ctx.rows.pullRequests.getOne({
      where: { number: { eq: 118 } },
    });
    expect(row.state).toBe("open");
    expect(
      ctx.github.sent("GET", /^\/repos\/acme\/web\/pulls\/118$/).length,
    ).toBeGreaterThan(0);
    // The draft turned ready is an edge: the wait is armed again.
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
  });

  it("keeps a real draft a draft when GitHub says so", async ({ expect }) => {
    const ctx = await setup();
    const at = "2026-12-15T12:38:08Z";
    const open = ctx.pr({ draft: false, updated_at: "2026-12-15T12:30:00Z" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: open });
    ctx.live.set(118, { ...ctx.pr({ draft: true, updated_at: at }) });
    await ctx.deliver("pull_request", {
      action: "converted_to_draft",
      pull_request: ctx.pr({ draft: true, updated_at: at }),
    });
    await ctx.deliver("pull_request", {
      action: "synchronize",
      pull_request: ctx.pr({ draft: false, updated_at: at }),
    });
    const row = await ctx.rows.pullRequests.getOne({
      where: { number: { eq: 118 } },
    });
    expect(row.state).toBe("draft");
  });

  it("fixes a row left a draft on the hourly reconcile, closes one GitHub no longer lists, and arms the wait", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ draft: true }),
    });
    const gone = ctx.pr({
      id: 9050,
      number: 150,
      html_url: "https://github.com/acme/web/pull/150",
      head: { ref: "feature/x", sha: "c".repeat(40), repo: { id: 101 } },
    });
    await ctx.deliver("pull_request", { action: "opened", pull_request: gone });
    await ctx.rows.projects.updateById(ctx.project.id, {
      landingDueAt: null as never,
    });
    // GitHub: #118 ready, #150 merged; no delivery said either.
    const ready = { ...ctx.pr({ draft: false }), mergeable_state: "clean" };
    ctx.live.set(118, ready);
    ctx.live.set(150, {
      ...gone,
      state: "closed",
      merged: true,
      merged_at: "2026-12-15T13:00:00Z",
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls$/, { json: [ready] });
    expect(await ctx.lander.reconcile()).toBe(2);
    const rows = await ctx.rows.pullRequests.findMany({
      where: { number: { inArray: [118, 150] } },
    });
    expect(rows.find((it) => it.number === 118)?.state).toBe("open");
    expect(rows.find((it) => it.number === 150)?.state).toBe("merged");
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
    // In step: a second pass fixes nothing.
    expect(await ctx.lander.reconcile()).toBe(0);
  });
});

describe("only a head verified on today's main merges (#Q5207)", () => {
  const behind = (ctx: Awaited<ReturnType<typeof setup>>, by: number) =>
    ctx.github.on("GET", /^\/repos\/acme\/web\/compare\/.+$/, {
      json: { ahead_by: 1, behind_by: by },
    });

  it("merges a lone pull request whose head holds the default branch's tip", async ({
    expect,
  }) => {
    const ctx = await setup();
    behind(ctx, 0);
    await ctx.job("succeeded");
    await ctx.open();
    expect(await ctx.expire()).toBe("merged");
    expect(
      ctx.github.sent("GET", /^\/repos\/acme\/web\/compare\/main\.\.\.a{40}$/),
    ).toHaveLength(1);
  });

  it("gives the landing job a lone pull request verified on an older main, never merging it", async ({
    expect,
  }) => {
    const ctx = await setup();
    behind(ctx, 2);
    await ctx.job("succeeded");
    await ctx.open();
    expect(await ctx.expire()).toBe("landing");
    expect(ctx.merges()).toHaveLength(0);
    expect(ctx.agentJobs.builtins).toHaveLength(1);
  });

  it("runs a green, clean landing pull request again when main moved past it", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    await ctx.expire();
    const data = ctx.landingPr();
    ctx.live.set(200, { ...data, mergeable_state: "clean" });
    await ctx.deliver("pull_request", { action: "opened", pull_request: data });
    await ctx.deliver("check_suite", {
      action: "completed",
      check_suite: {
        id: 90,
        head_sha: "9".repeat(40),
        status: "completed",
        conclusion: "success",
      },
    });
    behind(ctx, 1);
    const batch = (await ctx.batches.openOf(ctx.project.id))!;
    await ctx.ended(batch.jobId!);
    expect(ctx.merges()).toHaveLength(0);
    expect(ctx.agentJobs.builtins).toHaveLength(2);
  });
});

describe("a pull request another merger holds (#Q5201)", () => {
  it("leaves to GitHub one whose auto-merge a member turned on, and lands the other alone", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    // A member ran `gh pr merge --auto` on #130.
    ctx.live.set(130, {
      ...ctx.pr(ctx.second()),
      mergeable_state: "clean",
      auto_merge: { merge_method: "rebase" },
    });
    expect(await ctx.expire()).toBe("merged");
    expect(ctx.merges().map((it) => it.url)).toEqual([
      expect.stringContaining("/pulls/118/merge"),
    ]);
    expect(ctx.agentJobs.builtins).toHaveLength(0);
    expect(await ctx.batches.openOf(ctx.project.id)).toBeUndefined();
  });
});

describe("the pull requests nothing moves (#Q5203, #Q5205)", () => {
  it("lists a job's draft its job left, a failed job's pull request and a ready one no wait took, past two hours, with why, and in Needs you", async ({
    expect,
  }) => {
    const ctx = await setup();
    const old = "2026-01-01T10:00:00.000Z";
    // A job's draft, its job ended unfinished.
    const draftJob = await ctx.job("failed");
    await ctx.rows.jobs.updateById(draftJob.id, {
      reason: "unfinished: the review was not run",
    });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ draft: true, updated_at: old }),
    });
    // A job's open pull request, its job failed.
    const failedJob = await ctx.job("failed", "lore/q6");
    await ctx.rows.jobs.updateById(failedJob.id, { endedAt: old });
    await ctx.deliver("pull_request", {
      action: "opened",
      pull_request: ctx.pr({ ...ctx.second(), updated_at: old }),
    });
    // A member's own, ready, its edge lost: no wait armed.
    await ctx.open({
      id: 9050,
      number: 150,
      title: "Tidy the readme",
      html_url: "https://github.com/acme/web/pull/150",
      head: { ref: "feature/readme", sha: "c".repeat(40), repo: { id: 101 } },
      updated_at: old,
    });
    await ctx.rows.projects.updateById(ctx.project.id, {
      landingDueAt: null as never,
    });
    // Its job ended a moment ago: the draft may still be continued.
    expect(
      (await ctx.lander.stalled(ctx.project.id)).map((it) => it.row.number),
    ).not.toContain(118);
    await ctx.rows.jobs.updateById(draftJob.id, { endedAt: old });
    const stalled = await ctx.lander.stalled(ctx.project.id);
    expect(stalled.map((it) => [it.row.number, it.why, it.reason])).toEqual(
      expect.arrayContaining([
        [118, "unfinished", "unfinished: the review was not run"],
        [130, "failed", undefined],
        [150, "idle", undefined],
      ]),
    );
    expect(stalled).toHaveLength(3);

    const { JobPullRequestAttention } = await import("@lore/prompts/api");
    const read = await ctx.alepha
      .inject(JobPullRequestAttention)
      .read(ctx.project);
    expect(
      read.items
        .map((it) => it.row.badge)
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual([
      "jobPullRequestFailed",
      "jobPullRequestIdle",
      "jobPullRequestUnfinished",
    ]);
    const member = read.items.find((it) => it.row.id === "#150")!;
    expect(member.row.link).toEqual({
      route: "projectSettingsPromptJobs",
      params: { projectSlug: ctx.project.slug },
    });

    // Armed again, the ready one is the wait's: no longer stalled.
    await ctx.lander.rearm();
    expect(
      (await ctx.lander.stalled(ctx.project.id)).map((it) => it.row.number),
    ).not.toContain(150);
  });
});

describe("a job's draft a member marks ready after its job ended (#Q5221)", () => {
  it("is ready whatever the job's end: armed by its edge, re-armed daily, landed, and no longer stalled", async ({
    expect,
  }) => {
    const ctx = await setup();
    const job = await ctx.job("failed");
    const ended = new Date(Date.now() - 60 * 60_000).toISOString();
    await ctx.rows.jobs.updateById(job.id, {
      endedAt: ended,
      reason:
        "unfinished: the agent exited 0 with pull request #118 still a draft",
    });
    await ctx.open({ draft: true, updated_at: ended });
    expect(await ctx.lander.ready(ctx.project.id)).toEqual([]);
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();

    const at = new Date().toISOString();
    const ready = ctx.pr({ draft: false, updated_at: at });
    ctx.live.set(118, { ...ready, mergeable_state: "clean" });
    await ctx.deliver("pull_request", {
      action: "ready_for_review",
      pull_request: ready,
    });
    const row = await ctx.rows.pullRequests.getOne({
      where: { number: { eq: 118 } },
    });
    expect(row.readyAt).toBe(at);
    expect(
      (await ctx.lander.ready(ctx.project.id)).map((it) => it.row.number),
    ).toEqual([118]);
    // The edge armed the wait.
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
    expect(
      (await ctx.lander.stalled(ctx.project.id)).map((it) => it.why),
    ).not.toContain("failed");

    // The edge lost: the daily re-arm takes it too.
    await ctx.rows.projects.updateById(ctx.project.id, {
      landingDueAt: null as never,
    });
    expect(await ctx.lander.rearm()).toEqual([ctx.project.id]);
    expect(await ctx.expire()).toBe("merged");
    expect(ctx.merges()).toHaveLength(1);
  });

  it("keeps waiting a failed job's pull request the job opened ready itself, and one marked ready while a new job runs on its branch", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("failed");
    await ctx.open();
    expect(await ctx.lander.ready(ctx.project.id)).toEqual([]);
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();

    const failed = await ctx.job("failed", "lore/q6");
    await ctx.rows.jobs.updateById(failed.id, {
      endedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    });
    await ctx.open({ ...ctx.second(), draft: true });
    await ctx.job("running", "lore/q6");
    await ctx.deliver("pull_request", {
      action: "ready_for_review",
      pull_request: {
        ...ctx.pr(ctx.second()),
        updated_at: new Date().toISOString(),
      },
    });
    expect(await ctx.lander.ready(ctx.project.id)).toEqual([]);
  });
});

describe("the daily re-arm (#Q5176)", () => {
  it("arms the wait of a ready pull request whose edge was lost, which then lands, and a second pass the same day arms nothing", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    // The edge was lost: no wait armed, no batch open.
    await ctx.rows.projects.updateById(ctx.project.id, {
      landingDueAt: null as never,
    });
    expect(await ctx.lander.rearm()).toEqual([ctx.project.id]);
    expect((await ctx.projectRow()).landingDueAt).toBeTruthy();
    // The wait it armed is there: a second pass arms nothing.
    expect(await ctx.lander.rearm()).toEqual([]);
    expect(await ctx.expire()).toBe("merged");
    expect(ctx.merges()).toHaveLength(1);
    // Merged: GitHub says so, and the next pass finds nothing ready.
    ctx.live.set(118, { ...ctx.pr({ state: "closed", merged: true }) });
    await ctx.deliver("pull_request", {
      action: "closed",
      pull_request: ctx.pr({ state: "closed", merged: true }),
    });
    expect(await ctx.lander.rearm()).toEqual([]);
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
  });

  it("leaves alone a project with a batch open, frozen jobs, the review policy, or a pull request skipped at its head sha", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    const lose = () =>
      ctx.rows.projects.updateById(ctx.project.id, {
        landingDueAt: null as never,
      });
    await lose();

    // A batch open.
    const held = await ctx.batches.open(ctx.project.id, []);
    expect(await ctx.lander.rearm()).toEqual([]);
    await ctx.batches.end(held!.batch.id, "closed");
    await lose();

    // Frozen jobs.
    await ctx.rows.projects.updateById(ctx.project.id, {
      jobsFrozenAt: new Date().toISOString(),
    });
    expect(await ctx.lander.rearm()).toEqual([]);
    await ctx.rows.projects.updateById(ctx.project.id, {
      jobsFrozenAt: null as never,
    });

    // The review policy.
    await ctx.rows.projects.updateById(ctx.project.id, {
      jobMergePolicy: "review",
    });
    expect(await ctx.lander.rearm()).toEqual([]);
    await ctx.rows.projects.updateById(ctx.project.id, {
      jobMergePolicy: null as never,
    });

    // Skipped at its head sha.
    const [row118] = await ctx.rows.pullRequests.findMany({
      where: { number: { eq: 118 } },
    });
    const skipping = await ctx.batches.open(ctx.project.id, [
      { pullRequestId: row118!.id, headSha: row118!.headSha },
    ]);
    await ctx.batches.skip(skipping!.batch.id, row118!.id, "conflicts");
    await ctx.rows.projects.updateById(ctx.project.id, {
      landingDueAt: null as never,
    });
    await ctx.batches.end(skipping!.batch.id, "closed");
    await lose();
    expect(await ctx.lander.rearm()).toEqual([]);
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
  });
});

describe("pull requests modifying .github/workflows/* (#Q5413, #Q5570)", () => {
  it("lands workflow-modifying PRs when the installation grants workflows: write (#Q5570)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    ctx.github.on("GET", /^\/app\/installations\/7$/, {
      json: {
        id: 7,
        permissions: {
          metadata: "read",
          contents: "write",
          pull_requests: "write",
          workflows: "write",
        },
      },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/118\/files$/, {
      json: [{ filename: ".github/workflows/verify.yml" }],
    });

    // Even if an earlier check had stamped workflows=true on the row, the
    // lander still includes and merges it when workflows: write is granted.
    await ctx.rows.pullRequests.updateMany(
      { number: { eq: 118 } },
      { workflows: true },
    );

    expect(
      (await ctx.lander.ready(ctx.project.id)).map((it) => it.row.number),
    ).toEqual([118]);
    expect(await ctx.lander.stalled(ctx.project.id)).toEqual([]);
    expect(await ctx.expire()).toBe("merged");
    expect(ctx.merges().map((it) => new URL(it.url).pathname)).toEqual([
      "/repos/acme/web/pulls/118/merge",
    ]);
  });

  it("excludes a workflow-modifying PR from a batch, merges the other solo, reports it stalled, and skips it on re-arm when installation lacks workflows: write", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());

    ctx.github.on("GET", /^\/app\/installations\/7$/, {
      json: {
        id: 7,
        permissions: {
          metadata: "read",
          contents: "write",
          pull_requests: "write",
        },
      },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/118\/files$/, {
      json: [{ filename: "src/login.ts" }],
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/130\/files$/, {
      json: [{ filename: ".github/workflows/verify.yml" }],
    });

    expect(await ctx.expire()).toBe("merged");
    expect(ctx.merges().map((it) => new URL(it.url).pathname)).toEqual([
      "/repos/acme/web/pulls/118/merge",
    ]);
    expect(ctx.agentJobs.builtins).toHaveLength(0);
    expect(await ctx.batches.openOf(ctx.project.id)).toBeUndefined();

    // Mark #118 merged as GitHub would after the merge above.
    await ctx.rows.pullRequests.updateMany(
      { number: { eq: 118 } },
      { state: "merged" },
    );

    const stalled = await ctx.lander.stalled(ctx.project.id);
    expect(stalled.map((it) => [it.row.number, it.why])).toEqual([
      [130, "workflows"],
    ]);

    const { JobPullRequestAttention } = await import("@lore/prompts/api");
    const attention = await ctx.alepha
      .inject(JobPullRequestAttention)
      .read(ctx.project);
    const item = attention.items.find((it) => it.row.id === "#130")!;
    expect(item.row.badge).toBe("jobPullRequestWorkflows");
    expect(item.row.state).toBe("warn");
    expect(item.row.link?.query).toBeUndefined();

    // Re-arm leaves the workflow-modifying PR alone.
    expect(await ctx.lander.rearm()).toEqual([]);
    expect((await ctx.projectRow()).landingDueAt).toBeUndefined();
  });

  it("excludes a workflow-modifying PR from a multi-PR batch, refuses landing it by hand, and detects renames out of .github/workflows/ when installation lacks workflows: write", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.job("succeeded");
    await ctx.open();
    await ctx.job("succeeded", "lore/q6");
    await ctx.open(ctx.second());
    await ctx.open({
      id: 9050,
      number: 150,
      title: "Rename old workflow",
      html_url: "https://github.com/acme/web/pull/150",
      head: { ref: "feat/ci", sha: "c".repeat(40), repo: { id: 101 } },
    });

    ctx.github.on("GET", /^\/app\/installations\/7$/, {
      json: {
        id: 7,
        permissions: {
          metadata: "read",
          contents: "write",
          pull_requests: "write",
        },
      },
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/118\/files$/, {
      json: [{ filename: "src/a.ts" }],
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/130\/files$/, {
      json: [{ filename: "src/b.ts" }],
    });
    ctx.github.on("GET", /^\/repos\/acme\/web\/pulls\/150\/files$/, {
      json: [
        {
          filename: "docs/ci.yml",
          previous_filename: ".github/workflows/old.yml",
        },
      ],
    });

    expect(await ctx.expire()).toBe("landing");
    const batch = (await ctx.batches.openOf(ctx.project.id))!;
    const sources = await ctx.batches.sourcesOf(batch.id);
    const sourceRows = await ctx.rows.pullRequests.findMany({
      where: { id: { inArray: sources.map((it) => it.pullRequestId) } },
    });
    expect(sourceRows.map((it) => it.number).sort((a, b) => a - b)).toEqual([
      118, 130,
    ]);

    await expect(
      ctx.lander.landPullRequestByHand({
        projectId: ctx.project.id,
        number: 150,
      }),
    ).rejects.toThrow("modifies .github/workflows/");
  });
});
