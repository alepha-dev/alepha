import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  MachineCommandTransport,
  ProjectRepositoryService,
} from "@lore/core/api";
import type { Machine } from "@lore/core/schemas";
import { createTestMachine, setTestRunners } from "@lore/core/testing/machines";
import { RuntimeViolationRecorder } from "alepha";
import { ApiKeyController } from "alepha/api/keys";
import { NodeHttpServerProvider } from "alepha/server";
import { afterEach, describe, it } from "vitest";

import {
  CiOrchestratorService,
  CiPipelineService,
  CodePullRequestService,
  LoreCodeForgeProvider,
} from "../src/api/index.ts";
import { bootCodeRepo, type CodeRepoContext } from "./fixtures/codeRepo.ts";

const execFileAsync = promisify(execFile);

class RecordingTransport extends MachineCommandTransport {
  override async push(
    _machine: Machine,
    _frame: Parameters<MachineCommandTransport["push"]>[1],
  ): Promise<boolean> {
    return true;
  }
}

const runGit = async (
  cwd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> =>
  execFileAsync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "CI Tester",
      GIT_AUTHOR_EMAIL: "tester@example.app",
      GIT_COMMITTER_NAME: "CI Tester",
      GIT_COMMITTER_EMAIL: "tester@example.app",
    },
  });

/**
 * Regression guard for #Q5677: multi-job CI status synchronization, CI job
 * batching, scheduler pool reads, and inline commit indexing must keep both
 * `POST /mcp` (`pr_create`) and `POST /:project/:repo.git/git-receive-pack`
 * (superseding an active PR CI run and enqueuing a new one) under the 60-query
 * `db.too-many-queries` runtime rule budget.
 */
describe("Lore CI query budget on pr_create and git-receive-pack (#Q5677)", () => {
  let ctx: CodeRepoContext | undefined;
  let cloneDir: string | undefined;

  afterEach(async () => {
    await ctx?.stop();
    ctx = undefined;
    if (cloneDir) {
      await rm(cloneDir, { recursive: true, force: true });
      cloneDir = undefined;
    }
  });

  async function callMcp(
    world: CodeRepoContext,
    token: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    isError?: boolean;
    data?: Record<string, unknown>;
    text?: string;
  }> {
    const baseUrl = world.alepha.inject(NodeHttpServerProvider).hostname;
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
      error?: { message?: string };
    };
    const text = json.result?.content?.[0]?.text ?? json.error?.message;
    let data: Record<string, unknown> | undefined;
    if (text && !json.result?.isError) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-JSON
      }
    }
    return { isError: Boolean(json.result?.isError || json.error), data, text };
  }

  it("emits zero db.too-many-queries violations on pr_create and PR-branch git-receive-pack with a 4-job CI pipeline", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
      mcp: true,
      providers: [
        RuntimeViolationRecorder,
        { provide: MachineCommandTransport, use: RecordingTransport },
      ],
    });
    const violations = ctx.alepha.inject(RuntimeViolationRecorder);
    const pipelines = ctx.alepha.inject(CiPipelineService);
    const orchestrator = ctx.alepha.inject(CiOrchestratorService);
    const forge = ctx.alepha.inject(LoreCodeForgeProvider);
    const projectRepos = ctx.alepha.inject(ProjectRepositoryService);
    const baseUrl = ctx.alepha.inject(NodeHttpServerProvider).hostname;

    const repoInfo = await forge.getProjectRepository(
      ctx.projectId,
      { id: ctx.repository.id },
      { baseUrl },
    );
    await projectRepos.connectAccountless({
      projectId: ctx.projectId,
      user: ctx.owner,
      provider: "lore",
      baseUrl,
      repository: repoInfo,
      cloneUrl: `${baseUrl}/${ctx.projectSlug}/${ctx.repository.slug}.git`,
    });

    // Attach 2 online machines to exercise batched pool lookup.
    const m1 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-budget-1",
    });
    const m2 = await createTestMachine(ctx.alepha, {
      projectId: ctx.projectId,
      slug: "runner-budget-2",
    });
    await setTestRunners(ctx.alepha, m1.id, {
      lanes: { write: 2, read: 1, chat: 1 },
    });
    await setTestRunners(ctx.alepha, m2.id, {
      lanes: { write: 2, read: 1, chat: 1 },
    });

    const key = await ctx.alepha
      .inject(ApiKeyController)
      .createApiKey.fetch({ body: { name: "ci-budget" } }, { user: ctx.owner });
    const token = key.data.token;

    // Seed initial branch + feature branch.
    ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.checkout("-b", "feat/budget");
    ctx.history.commit("feat 1", { "src/a.ts": "export const a = 1;\n" });
    ctx.history.push();

    // 4-job DAG CI pipeline triggered on pull_request.
    await pipelines.create(
      ctx.projectId,
      ctx.repository.slug,
      {
        slug: "verify",
        name: "Verify",
        triggers: { pull_request: { branches: ["main"] } },
        jobs: {
          lint: { steps: [{ name: "Lint", run: "echo lint" }] },
          typecheck: { steps: [{ name: "Typecheck", run: "echo tc" }] },
          test: { steps: [{ name: "Test", run: "echo test" }] },
          build: {
            needs: ["lint", "typecheck", "test"],
            steps: [{ name: "Build", run: "echo build" }],
          },
        },
      },
      ctx.owner,
    );

    // 1. POST /mcp tools/call pr_create (without explicit repo, exercising target resolution too)
    violations.clear();
    const created = await callMcp(ctx, token, "pr_create", {
      project: ctx.projectId,
      title: "Budget PR",
      head: "feat/budget",
      base: "main",
    });
    expect(created.isError).toBe(false);
    expect(created.data?.number).toBe(1);
    violations.expectNone("db.too-many-queries");

    const runsAfterCreate = await orchestrator.listRuns(
      ctx.projectId,
      ctx.repository.slug,
      {},
    );
    expect(runsAfterCreate).toHaveLength(1);
    expect(runsAfterCreate[0].status).toBe("running");

    // 2. Push multiple new commits to feat/budget over git smart HTTP,
    //    superseding the active 4-job run and enqueuing a new 4-job run.
    cloneDir = await mkdtemp(join(tmpdir(), "lore-ci-budget-clone-"));
    const authUrl = `${baseUrl.replace("://", `://x-lore:${encodeURIComponent(token)}@`)}/${ctx.projectSlug}/${ctx.repository.slug}.git`;
    await runGit(cloneDir, ["clone", "-b", "feat/budget", authUrl, "repo"]);
    const repoDir = join(cloneDir, "repo");
    for (let i = 2; i <= 5; i++) {
      await writeFile(
        join(repoDir, `src/file-${i}.ts`),
        `export const v${i} = ${i};\n`,
      );
      await runGit(repoDir, ["add", "."]);
      await runGit(repoDir, ["commit", "-m", `feat ${i}`]);
    }

    violations.clear();
    await runGit(repoDir, ["push", "origin", "feat/budget"]);
    violations.expectNone("db.too-many-queries");

    const runsAfterPush = await orchestrator.listRuns(
      ctx.projectId,
      ctx.repository.slug,
      {},
    );
    expect(runsAfterPush).toHaveLength(2);
    expect(runsAfterPush[0].status).toBe("running");
    expect(runsAfterPush[1].status).toBe("cancelled");

    // Verify setStatuses created all 4 statuses on the latest head commit.
    const latestStatuses = await ctx.alepha
      .inject(CodePullRequestService)
      .listStatuses(ctx.repository, runsAfterPush[0].sha);
    expect(latestStatuses).toHaveLength(4);
  });

  it("batches upserts and deduplicates contexts in CodePullRequestService.setStatuses", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
      providers: [RuntimeViolationRecorder],
    });
    const prs = ctx.alepha.inject(CodePullRequestService);
    const sha = ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    const first = await prs.setStatuses(ctx.repository, sha, ctx.owner, [
      { context: "ci/lint", state: "pending", description: "queued" },
      { context: "ci/test", state: "pending", description: "queued" },
      { context: "ci/lint", state: "passing", description: "ok" },
    ]);
    expect(first).toHaveLength(3);
    expect(first[0].state).toBe("passing");
    expect(first[1].state).toBe("pending");
    expect(first[2].state).toBe("passing");

    const listed = await prs.listStatuses(ctx.repository, sha);
    expect(listed).toHaveLength(2);
    expect(listed.find((s) => s.context === "ci/lint")?.state).toBe("passing");
    expect(listed.find((s) => s.context === "ci/test")?.state).toBe("pending");

    // Re-writing unchanged statuses keeps rows intact and updates changed ones.
    const second = await prs.setStatuses(ctx.repository, sha, ctx.owner, [
      { context: "ci/lint", state: "passing", description: "ok" },
      { context: "ci/test", state: "failing", description: "failed" },
    ]);
    expect(second.find((s) => s.context === "ci/test")?.state).toBe("failing");
  });
});
