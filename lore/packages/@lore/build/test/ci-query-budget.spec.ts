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
  CodeCommitStatusService,
  LoreCodeForgeProvider,
} from "../src/api/index.ts";
import { ciDispatched } from "../src/testing/index.ts";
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
 * batching, scheduler pool reads, and inline commit indexing must keep
 * `POST /:project/:repo.git/git-receive-pack` (enqueuing a 4-job run) under
 * the 60-query `db.too-many-queries` runtime rule budget. The `pr_create`
 * half went with Lore's pull requests (#Q5778).
 */
describe("Lore CI query budget on git-receive-pack (#Q5677)", () => {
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

  it("emits zero db.too-many-queries violations on a git-receive-pack that enqueues a 4-job CI pipeline", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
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
      cloneUrl: `${baseUrl}/${ctx.projectSlug}.git`,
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

    // 4-job DAG CI pipeline triggered on a push to the branch.
    await pipelines.create(
      ctx.projectId,
      {
        slug: "verify",
        name: "Verify",
        triggers: { push: { branches: ["feat/budget"] } },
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

    // Push multiple new commits to feat/budget over git smart HTTP,
    // enqueuing a 4-job run.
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
    await ciDispatched(ctx.alepha);

    const runsAfterPush = await orchestrator.listRuns(ctx.projectId, {});
    expect(runsAfterPush).toHaveLength(1);
    expect(runsAfterPush[0].status).toBe("running");

    const run = await orchestrator.getRun(ctx.projectId, runsAfterPush[0].id);
    expect(run.jobs).toHaveLength(4);
  });

  it("batches upserts and deduplicates contexts in CodeCommitStatusService.setStatuses", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo({
      providers: [RuntimeViolationRecorder],
    });
    const statuses = ctx.alepha.inject(CodeCommitStatusService);
    const sha = ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    const first = await statuses.setStatuses(ctx.repository, sha, ctx.owner, [
      { context: "ci/lint", state: "pending", description: "queued" },
      { context: "ci/test", state: "pending", description: "queued" },
      { context: "ci/lint", state: "passing", description: "ok" },
    ]);
    expect(first).toHaveLength(3);
    expect(first[0].state).toBe("passing");
    expect(first[1].state).toBe("pending");
    expect(first[2].state).toBe("passing");

    const listed = await statuses.listStatuses(ctx.repository, sha);
    expect(listed).toHaveLength(2);
    expect(listed.find((s) => s.context === "ci/lint")?.state).toBe("passing");
    expect(listed.find((s) => s.context === "ci/test")?.state).toBe("pending");

    // Re-writing unchanged statuses keeps rows intact and updates changed ones.
    const second = await statuses.setStatuses(ctx.repository, sha, ctx.owner, [
      { context: "ci/lint", state: "passing", description: "ok" },
      { context: "ci/test", state: "failing", description: "failed" },
    ]);
    expect(second.find((s) => s.context === "ci/test")?.state).toBe("failing");
  });

  it("retries setStatuses when a concurrent writer creates the same context first (#Q5728)", async ({
    expect,
  }) => {
    ctx = await bootCodeRepo();
    const statuses = ctx.alepha.inject(CodeCommitStatusService);
    const sha = ctx.history.commit("init", { "README.md": "v1\n" });
    ctx.history.push();

    // The other writer's row lands between this call's read and its insert,
    // so its insert hits the unique index once.
    const rows = (statuses as any).statuses;
    const createMany = rows.createMany.bind(rows);
    let raced = false;
    rows.createMany = async (items: any[]) => {
      if (!raced) {
        raced = true;
        await createMany(
          items.map((item) => ({
            ...item,
            id: crypto.randomUUID(),
            state: "pending",
            description: "run 1",
          })),
        );
      }
      return createMany(items);
    };

    const saved = await statuses.setStatuses(ctx.repository, sha, ctx.owner, [
      { context: "ci/build", state: "passing", description: "run 2" },
    ]);
    expect(raced).toBe(true);
    expect(saved[0]?.state).toBe("passing");
    const listed = await statuses.listStatuses(ctx.repository, sha);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.description).toBe("run 2");
  });
});
