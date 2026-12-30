import { generateKeyPairSync } from "node:crypto";

import {
  GitHubTransport,
  GitHubWebhookHandlers,
  type GitHubWebhookContext,
  JobCiRunController,
  JobKeyService,
} from "@lore/core/api";
import { jobKeys, projectRepositories } from "@lore/core/schemas";
import { MemoryGitHubTransport } from "@lore/core/testing";
import { WorkflowController } from "@lore/ship/api";
import { workflowDispatches } from "@lore/ship/schemas";
import { Alepha } from "alepha";
import { audits } from "alepha/api/audits";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import {
  AlephaSecurity,
  currentUserAtom,
  type UserAccountToken,
} from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestMember,
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class Rows {
  repositories = $repository(projectRepositories);
  dispatches = $repository(workflowDispatches);
  keys = $repository(jobKeys);
  audits = $repository(audits);
}

const pkcs1 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const RELEASE = `name: Release
on:
  workflow_dispatch:
    inputs:
      dry_run:
        description: Build and check, publish nothing
        type: boolean
        default: true
      bump:
        type: choice
        required: true
        options: [patch, minor, major]
      note:
        type: string
jobs:
  release:
    runs-on: ubuntu-latest
    steps: []
`;

const VERIFY = `name: Verify
on: [push, pull_request]
jobs: {}
`;

const DEPLOY = `name: Deploy
on: workflow_dispatch
jobs: {}
`;

/**
 * Starting a GitHub workflow from Lore (#Q4366): the dispatchable
 * workflows and their inputs, a dispatch checked against them, re-run and
 * cancel, the permission, the activity, the job key's refusal, and the
 * run matched to the request that started it.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-github-workflows-spec",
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
  alepha.with(AlephaMcp);
  bootLore(alepha, ["api", "mcp"]);
  const entities = alepha.inject(TestEntityRepositories);
  const rows = alepha.inject(Rows);
  await alepha.start();

  const project = await createTestProject(alepha, { title: "Acme web" });
  const owner: UserAccountToken = {
    id: project.createdBy!,
    roles: ["user"],
  };
  const github = alepha.inject(MemoryGitHubTransport);
  let minted = 0;
  github.on("POST", /^\/app\/installations\/7\/access_tokens$/, (request) => {
    minted++;
    const body = JSON.parse(String(request.body ?? "{}"));
    return {
      status: 201,
      json: {
        token: `ghs_token${minted}`,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        permissions: body.permissions,
      },
    };
  });
  github.on("GET", /^\/repos\/acme\/web\/actions\/workflows$/, {
    json: {
      total_count: 4,
      workflows: [
        {
          id: 11,
          name: "Release",
          path: ".github/workflows/release.yml",
          state: "active",
        },
        {
          id: 12,
          name: "Verify",
          path: ".github/workflows/verify.yml",
          state: "active",
        },
        {
          id: 13,
          name: "Deploy",
          path: ".github/workflows/deploy.yml",
          state: "active",
        },
        {
          id: 14,
          name: "Old",
          path: ".github/workflows/old.yml",
          state: "disabled_manually",
        },
      ],
    },
  });
  const file = (text: string) => ({
    json: { content: Buffer.from(text).toString("base64"), encoding: "base64" },
  });
  github.on(
    "GET",
    /^\/repos\/acme\/web\/contents\/.github\/workflows\/release.yml$/,
    file(RELEASE),
  );
  github.on(
    "GET",
    /^\/repos\/acme\/web\/contents\/.github\/workflows\/verify.yml$/,
    file(VERIFY),
  );
  github.on(
    "GET",
    /^\/repos\/acme\/web\/contents\/.github\/workflows\/deploy.yml$/,
    file(DEPLOY),
  );
  github.on("GET", /^\/repos\/acme\/web\/actions\/runs$/, {
    json: {
      workflow_runs: [
        {
          id: 501,
          workflow_id: 11,
          name: "Release",
          head_branch: "main",
          event: "workflow_dispatch",
          status: "completed",
          conclusion: "failure",
          html_url: "https://github.com/acme/web/actions/runs/501",
          created_at: "2026-11-28T10:05:00Z",
          actor: { login: "lore-acme[bot]" },
        },
      ],
    },
  });
  github.on(
    "POST",
    /^\/repos\/acme\/web\/actions\/workflows\/(\d+)\/dispatches$/,
    { status: 204 },
  );
  github.on(
    "POST",
    /^\/repos\/acme\/web\/actions\/runs\/(\d+)\/(rerun|rerun-failed-jobs|cancel)$/,
    { status: 201 },
  );

  const connect = async () =>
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
  const api = alepha.inject(WorkflowController);
  const as = (user: UserAccountToken) => ({ user });
  const run = (payload: Record<string, unknown>, action = "requested") => {
    const context = {
      delivery: crypto.randomUUID(),
      event: "workflow_run",
      action,
      installationId: 7,
      payload: { workflow_run: payload },
    };
    return context;
  };
  const handle = async (context: Record<string, unknown>) => {
    const connection = (await rows.repositories.findMany({}))[0];
    for (const handler of alepha
      .inject(GitHubWebhookHandlers)
      .handlersOf("workflow_run")) {
      await handler.handle({
        ...context,
        connection,
      } as unknown as GitHubWebhookContext);
    }
  };
  return {
    alepha,
    entities,
    rows,
    project,
    owner,
    github,
    connect,
    api,
    as,
    run,
    handle,
  };
};

const RUN_ID = 49_985_309_916;

describe("GitHub workflows from Lore", () => {
  it("lists the active workflows that declare workflow_dispatch, with their inputs, and the recent runs", async ({
    expect,
  }) => {
    const w = await setup();
    await w.connect();
    const it = (
      await w.api.getWorkflows.fetch(
        { params: { projectId: w.project.id } },
        w.as(w.owner),
      )
    ).data;
    expect(it.connected).toBe(true);
    expect(it.repository).toBe("acme/web");
    expect(it.workflows.map((wf) => wf.name)).toEqual(["Release", "Deploy"]);
    expect(it.workflows[0].inputs).toEqual([
      {
        name: "dry_run",
        description: "Build and check, publish nothing",
        required: false,
        type: "boolean",
        default: "true",
      },
      {
        name: "bump",
        required: true,
        type: "choice",
        options: ["patch", "minor", "major"],
      },
      { name: "note", required: false, type: "string" },
    ]);
    expect(it.workflows[1].inputs).toEqual([]);
    expect(it.runs).toEqual([
      expect.objectContaining({
        id: 501,
        conclusion: "failure",
        workflowId: 11,
      }),
    ]);
  });

  it("says a project not connected is not, and refuses to start anything there", async ({
    expect,
  }) => {
    const w = await setup();
    const it = (
      await w.api.getWorkflows.fetch(
        { params: { projectId: w.project.id } },
        w.as(w.owner),
      )
    ).data;
    expect(it).toEqual({ connected: false, workflows: [], runs: [] });
    await expect(
      w.api.dispatchWorkflow.fetch(
        {
          params: { projectId: w.project.id },
          body: { workflowId: 11, ref: "main" },
        },
        w.as(w.owner),
      ),
    ).rejects.toThrow("not connected to GitHub");
  });

  // GitHub's run ids are past 2^31 (49,985,309,916 in December 2026): a
  // 32-bit column fails the lookup on Postgres, and with it every
  // workflow_run delivery (#Q5348).
  it("dispatches with checked inputs on an actions:write token, writes the activity, and links the run GitHub starts", async ({
    expect,
  }) => {
    const w = await setup();
    await w.connect();
    const dispatch = (inputs: Record<string, string>) =>
      w.api.dispatchWorkflow.fetch(
        {
          params: { projectId: w.project.id },
          body: { workflowId: 11, ref: "main", inputs },
        },
        w.as(w.owner),
      );
    await expect(dispatch({ bump: "patch", shell: "x" })).rejects.toThrow(
      'has no input "shell"',
    );
    await expect(dispatch({ note: "hi" })).rejects.toThrow(
      'needs its input "bump"',
    );
    await expect(dispatch({ bump: "huge" })).rejects.toThrow(
      "is one of: patch, minor, major",
    );
    await expect(dispatch({ bump: "minor", dry_run: "yes" })).rejects.toThrow(
      "is true or false",
    );
    expect(w.github.sent("POST", /dispatches$/)).toHaveLength(0);

    const { id } = (await dispatch({ bump: "minor", dry_run: "true" })).data;
    const [sent] = w.github.sent("POST", /\/workflows\/11\/dispatches$/);
    expect(JSON.parse(String(sent.body))).toEqual({
      ref: "main",
      inputs: { bump: "minor", dry_run: "true" },
    });
    const mints = w.github
      .sent("POST", /access_tokens$/)
      .map((it) => JSON.parse(String(it.body)).permissions);
    expect(mints).toContainEqual({ actions: "write" });

    const [audit] = await w.rows.audits.findMany({
      where: { type: { eq: "github" }, action: { eq: "dispatch" } },
    });
    expect(audit).toMatchObject({
      userId: w.owner.id,
      resourceType: "github-workflow",
      resourceId: "11",
      description: "Release on main",
      metadata: {
        ref: "main",
        inputs: { bump: "minor", dry_run: "true" },
        dispatchId: id,
      },
    });

    // A push run of the same workflow is not it; the dispatch run is.
    const requestedAt = (await w.rows.dispatches.findById(id))!.requestedAt;
    const later = new Date(Date.parse(requestedAt) + 5_000).toISOString();
    await w.handle(
      w.run({
        id: 700,
        workflow_id: 11,
        event: "push",
        head_branch: "main",
        status: "queued",
        created_at: later,
        html_url: "https://github.com/acme/web/actions/runs/700",
      }),
    );
    expect((await w.rows.dispatches.findById(id))!.runId).toBeUndefined();
    await w.handle(
      w.run({
        id: RUN_ID,
        workflow_id: 11,
        event: "workflow_dispatch",
        head_branch: "main",
        status: "queued",
        created_at: later,
        html_url: `https://github.com/acme/web/actions/runs/${RUN_ID}`,
      }),
    );
    expect(await w.rows.dispatches.findById(id)).toMatchObject({
      runId: RUN_ID,
      runStatus: "queued",
      runUrl: `https://github.com/acme/web/actions/runs/${RUN_ID}`,
    });
    await w.handle(
      w.run(
        {
          id: RUN_ID,
          workflow_id: 11,
          event: "workflow_dispatch",
          head_branch: "main",
          status: "completed",
          conclusion: "success",
          created_at: later,
        },
        "completed",
      ),
    );
    expect(await w.rows.dispatches.findById(id)).toMatchObject({
      runId: RUN_ID,
      runStatus: "completed",
      runConclusion: "success",
    });
  });

  it("re-runs a run, its failed jobs, and cancels one, each on the activity", async ({
    expect,
  }) => {
    const w = await setup();
    await w.connect();
    const params = { projectId: w.project.id, runId: 501 };
    await w.api.rerunWorkflowRun.fetch(
      { params, body: { failedOnly: true } },
      w.as(w.owner),
    );
    await w.api.rerunWorkflowRun.fetch({ params, body: {} }, w.as(w.owner));
    await w.api.cancelWorkflowRun.fetch({ params }, w.as(w.owner));
    expect(
      w.github
        .sent("POST", /\/actions\/runs\/501\//)
        .map((it) => new URL(it.url).pathname.split("/").pop()),
    ).toEqual(["rerun-failed-jobs", "rerun", "cancel"]);
    const rows = await w.rows.audits.findMany({
      where: { type: { eq: "github" }, resourceId: { eq: "501" } },
    });
    expect(rows.map((it) => it.action).sort()).toEqual([
      "cancel",
      "rerun",
      "rerun",
    ]);
  });

  it("refuses a member without deploy:workflow, and an agent job's key whatever its rank", async ({
    expect,
  }) => {
    const w = await setup();
    await w.connect();
    const user = await w.entities.users.create({});
    await createTestMember(w.alepha, w.project, user.id, { rank: "member" });
    const member: UserAccountToken = { id: user.id, roles: ["user"] };
    // A member reads the section, and starts nothing.
    await w.api.getWorkflows.fetch(
      { params: { projectId: w.project.id } },
      w.as(member),
    );
    await expect(
      w.api.dispatchWorkflow.fetch(
        {
          params: { projectId: w.project.id },
          body: { workflowId: 13, ref: "main" },
        },
        w.as(member),
      ),
    ).rejects.toThrow();

    // The owner's own job key: refused all the same.
    const apiKeyId = crypto.randomUUID();
    await w.rows.keys.create({
      apiKeyId,
      jobId: crypto.randomUUID(),
      projectId: w.project.id,
      userId: w.owner.id,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const job = {
      ...w.owner,
      credential: { type: "api-key", id: apiKeyId },
    } as UserAccountToken;
    // As `workflow_run` calls it under the key: the action itself, in the
    // MCP request that carries the key.
    const underKey = <R>(fn: () => Promise<R>): Promise<R> =>
      w.alepha.context.run(() => {
        w.alepha.store.set(currentUserAtom, job);
        w.alepha.store.set("alepha.http.request", { user: job } as never);
        return fn();
      });
    await expect(
      underKey(() =>
        w.api.dispatchWorkflow({
          params: { projectId: w.project.id },
          body: { workflowId: 13, ref: "main" },
        }),
      ),
    ).rejects.toThrow("An agent job cannot start");
    await expect(
      underKey(() =>
        w.api.cancelWorkflowRun({
          params: { projectId: w.project.id, runId: 501 },
        }),
      ),
    ).rejects.toThrow("An agent job cannot start");
    expect(w.github.sent("POST", /dispatches$|cancel$/)).toHaveLength(0);
  });
});

/**
 * What a session reads of the workflow its job started (#Q6572): the run's
 * jobs and steps from GitHub, at a cost that does not grow with its readers.
 */
describe("The GitHub runs of an agent job", () => {
  const START = Date.parse("2026-12-30T10:00:00.000Z");
  const iso = (seconds: number) =>
    new Date(START + seconds * 1000).toISOString();
  const step = (name: string, from?: number, to?: number, bad = false) => ({
    name,
    status:
      from === undefined
        ? "pending"
        : to === undefined
          ? "in_progress"
          : "completed",
    conclusion: to === undefined ? null : bad ? "failure" : "success",
    started_at: from === undefined ? null : iso(from),
    completed_at: to === undefined ? null : iso(to),
  });
  const job = (
    id: number,
    name: string,
    steps: ReturnType<typeof step>[],
    from: number,
    to?: number,
  ) => ({
    id,
    name,
    status: to === undefined ? "in_progress" : "completed",
    conclusion:
      to === undefined
        ? null
        : steps.some((it) => it.conclusion === "failure")
          ? "failure"
          : "success",
    started_at: iso(from),
    completed_at: to === undefined ? null : iso(to),
    html_url: `https://github.com/acme/web/actions/runs/${RUN_ID}/job/${id}`,
    steps,
  });
  const run = (id: number, status: string, conclusion?: string) => ({
    id,
    workflow_id: 13,
    name: "Deploy",
    display_title: "Deploy (dry run)",
    head_branch: "main",
    event: "workflow_dispatch",
    status,
    conclusion: conclusion ?? null,
    html_url: `https://github.com/acme/web/actions/runs/${id}`,
    created_at: iso(2),
    run_started_at: iso(2),
    updated_at: iso(60),
  });

  const started = async () => {
    const w = await setup();
    await w.connect();
    const time = w.alepha.inject(DateTimeProvider);
    time.pause();
    const jobId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const apiKeyId = crypto.randomUUID();
    await w.rows.keys.create({
      apiKeyId,
      jobId,
      projectId: w.project.id,
      userId: w.owner.id,
      chatSessionId: sessionId,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const caller = {
      ...w.owner,
      credential: { type: "api-key", id: apiKeyId },
    } as UserAccountToken;
    const { id } = await w.alepha.context.run(() => {
      w.alepha.store.set(currentUserAtom, caller);
      w.alepha.store.set("alepha.http.request", { user: caller } as never);
      w.alepha.context.set(JobKeyService.CHAT_CALL_KEY, {
        call: { sessionId, userId: w.owner.id, tool: "workflow_run" },
      } as never);
      return w.api.dispatchWorkflow({
        params: { projectId: w.project.id },
        body: { workflowId: 13, ref: "main" },
      });
    });
    // The clock of this spec's GitHub.
    await w.rows.dispatches.updateById(id, { requestedAt: iso(0) });
    const now = async (seconds: number) =>
      await time.travel(START + seconds * 1000 - time.nowMillis());
    const read = async (jobIds: string | undefined = jobId) =>
      (
        await w.alepha.inject(JobCiRunController).listJobCiRuns.fetch(
          {
            params: { projectId: w.project.id },
            query: jobIds ? { jobIds } : {},
          },
          w.as(w.owner),
        )
      ).data.runs;
    const reads = () =>
      w.github.sent("GET", new RegExp(`/actions/runs/${RUN_ID}(/jobs)?$`))
        .length;
    return { ...w, id, jobId, now, read, reads };
  };

  it("shows a run nobody was told of yet, then its jobs, and those to come from the last passed run", async ({
    expect,
  }) => {
    const w = await started();
    await w.now(3);
    w.github.on("GET", /^\/repos\/acme\/web\/actions\/workflows\/13\/runs$/, {
      json: { workflow_runs: [] },
    });
    expect(await w.read()).toEqual([
      {
        ci: "github",
        id: w.id,
        jobId: w.jobId,
        name: "Deploy",
        ref: "main",
        status: "starting",
        requestedAt: iso(0),
        jobs: [],
      },
    ]);

    // GitHub has it, and its delivery never came.
    w.github.on(
      "GET",
      /^\/repos\/acme\/web\/actions\/workflows\/13\/runs$/,
      (request) => ({
        json: {
          workflow_runs: new URL(request.url).searchParams.get("status")
            ? [run(600, "completed", "success")]
            : [run(RUN_ID, "in_progress")],
        },
      }),
    );
    w.github.on("GET", new RegExp(`^/repos/acme/web/actions/runs/${RUN_ID}$`), {
      json: run(RUN_ID, "in_progress"),
    });
    w.github.on("GET", /^\/repos\/acme\/web\/actions\/runs\/600\/jobs$/, {
      json: {
        jobs: [
          job(1, "build", [step("Setup", 2, 5), step("Build", 5, 35)], 2, 35),
          job(2, "ship", [step("Push", 35, 60)], 35, 60),
        ],
      },
    });
    w.github.on(
      "GET",
      new RegExp(`^/repos/acme/web/actions/runs/${RUN_ID}/jobs$`),
      {
        json: {
          jobs: [job(9, "build", [step("Setup", 4, 6), step("Build", 6)], 4)],
        },
      },
    );
    await w.now(20);
    const [read] = await w.read();
    expect(read).toEqual({
      ci: "github",
      id: w.id,
      jobId: w.jobId,
      name: "Deploy (dry run)",
      ref: "main",
      status: "running",
      url: `https://github.com/acme/web/actions/runs/${RUN_ID}`,
      requestedAt: iso(0),
      startedAt: iso(2),
      usualMs: 58_000,
      jobs: [
        {
          id: "9",
          name: "build",
          state: "running",
          startedAt: iso(4),
          usualMs: 33_000,
          url: `https://github.com/acme/web/actions/runs/${RUN_ID}/job/9`,
          steps: [
            {
              name: "Setup",
              state: "passed",
              startedAt: iso(4),
              ms: 2000,
              usualMs: 3000,
            },
            {
              name: "Build",
              state: "running",
              startedAt: iso(6),
              usualMs: 30_000,
            },
          ],
        },
        {
          id: "next:ship",
          name: "ship",
          state: "pending",
          usualMs: 25_000,
          steps: [{ name: "Push", state: "pending", usualMs: 25_000 }],
        },
      ],
    });
    expect((await w.read("")).map((it) => it.id)).toEqual([w.id]);
  });

  it("reads a live run once for everybody, and one that ended never again", async ({
    expect,
  }) => {
    const w = await started();
    await w.rows.dispatches.updateById(w.id, {
      runId: RUN_ID,
      runStatus: "in_progress",
    });
    const jobs = new RegExp(`^/repos/acme/web/actions/runs/${RUN_ID}/jobs$`);
    const it = new RegExp(`^/repos/acme/web/actions/runs/${RUN_ID}$`);
    w.github.on("GET", /\/workflows\/13\/runs$/, {
      json: { workflow_runs: [] },
    });
    w.github.on("GET", it, { json: run(RUN_ID, "in_progress") });
    w.github.on("GET", jobs, {
      json: { jobs: [job(9, "build", [step("Build", 4)], 4)] },
    });
    await w.now(10);
    await Promise.all([w.read(), w.read(), w.read()]);
    await w.read();
    expect(w.reads()).toBe(2);

    w.github.on("GET", it, { json: run(RUN_ID, "completed", "failure") });
    w.github.on("GET", jobs, {
      json: { jobs: [job(9, "build", [step("Build", 4, 14, true)], 4, 15)] },
    });
    await w.now(20);
    const [ended] = await w.read();
    expect(ended).toMatchObject({ status: "failed", endedAt: iso(15) });
    expect(ended?.jobs[0]?.steps[0]?.state).toBe("failed");
    expect(w.reads()).toBe(4);
    // Its delivery was lost: what GitHub said is kept, and it moves no more.
    expect(await w.rows.dispatches.findById(w.id)).toMatchObject({
      runStatus: "completed",
      runConclusion: "failure",
    });
    expect(await w.read("")).toEqual([]);
    await w.now(3_000);
    await w.read();
    expect(w.reads()).toBe(4);

    // Run again from GitHub: it moves again.
    await w.rows.dispatches.updateById(w.id, { runStatus: "queued" });
    w.github.on("GET", it, { json: run(RUN_ID, "in_progress") });
    w.github.on("GET", jobs, {
      json: { jobs: [job(10, "build", [step("Build", 3_000)], 3_000)] },
    });
    expect((await w.read())[0]?.status).toBe("running");
  });

  it("keeps what Lore knows when GitHub does not answer", async ({
    expect,
  }) => {
    const w = await started();
    await w.rows.dispatches.updateById(w.id, {
      runId: RUN_ID,
      runStatus: "in_progress",
      runUrl: `https://github.com/acme/web/actions/runs/${RUN_ID}`,
    });
    await w.now(10);
    expect(await w.read()).toEqual([
      {
        ci: "github",
        id: w.id,
        jobId: w.jobId,
        name: "Deploy",
        ref: "main",
        status: "running",
        url: `https://github.com/acme/web/actions/runs/${RUN_ID}`,
        requestedAt: iso(0),
        jobs: [],
      },
    ]);
  });

  it("drops a request that never got a run", async ({ expect }) => {
    const w = await started();
    w.github.on("GET", /\/workflows\/13\/runs$/, {
      json: { workflow_runs: [] },
    });
    await w.now(16 * 60);
    expect(await w.read()).toEqual([]);
  });
});
