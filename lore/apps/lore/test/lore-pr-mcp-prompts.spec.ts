import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GitRepositoryService,
  LocalGitBackend,
  LoreCodeForgeProvider,
} from "@lore/build/api";
import { CodePullRequestTools } from "@lore/build/mcp";
import {
  JobKeyService,
  ProjectController,
  ProjectRepositoryService,
} from "@lore/core/api";
import {
  CapabilityRegistry,
  ChatToolPolicy,
  jobKeys,
  projects,
} from "@lore/core/schemas";
import { AgentRunPreamble, PromptService } from "@lore/prompts/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaMcp } from "alepha/mcp";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity, currentUserAtom } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import { GitHistory } from "../../../packages/@lore/build/test/fixtures/codeRepo.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import {
  TestEntityRepositories,
  createTestMemberByProjectId,
} from "./fixtures/entities.ts";

class PromptMcpProbe {
  public readonly projects = $repository(projects);
  public readonly jobKeyRows = $repository(jobKeys);
}

describe("Lore PR MCP tools, guardrails, capability gating & prompts (#Q5444)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function bootFixture() {
    const dir = mkdtempSync(join(tmpdir(), "lore-pr-mcp-"));
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        DATA_DIR: join(dir, "data"),
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(AlephaMcp);
    bootLore(alepha, ["api", "mcp"]);
    const probe = alepha.inject(PromptMcpProbe);
    alepha.inject(TestEntityRepositories);
    await alepha.start();
    cleanups.push(async () => {
      await alepha.stop();
      rmSync(dir, { recursive: true, force: true });
    });

    const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
    const faker = alepha.inject(FakeProvider);
    const makeUser = async () => {
      const fake = faker.generate(
        z.object({ username: z.string(), email: z.email() }),
      );
      const created = await alepha
        .inject(AdminUserController)
        .createUser.fetch(
          { body: { ...fake, roles: ["user"] } },
          { user: adminUser },
        );
      return { id: created.data.id, roles: created.data.roles };
    };
    const owner = await makeUser();
    const reviewer = await makeUser();

    const project = await alepha.inject(ProjectController).createProject.fetch(
      {
        body: {
          title: `McpPr ${crypto.randomUUID().slice(0, 8)}`,
          capabilities: [
            {
              key: "plan",
              options: { requirements: true, epics: true, feedback: true },
            },
            { key: "build" },
            { key: "prompts" },
          ],
        },
      },
      { user: owner },
    );
    const projectId = project.data.id;
    const projectSlug = project.data.slug!;
    await createTestMemberByProjectId(alepha, projectId, reviewer.id, {
      rank: "member",
    });

    // Enabling `build` on project creation already seeds the default repo
    // (#Q5629), so push commits to it rather than creating a second one.
    const [repo] = await alepha.inject(GitRepositoryService).list(projectId);
    const origin = alepha.inject(ServerProvider).hostname;
    const forge = alepha.inject(LoreCodeForgeProvider);
    const repoInfo = await forge.getProjectRepository(
      projectId,
      { id: repo.id },
      { baseUrl: origin },
    );
    await alepha.inject(ProjectRepositoryService).connectAccountless({
      projectId,
      user: owner,
      provider: "lore",
      baseUrl: origin,
      repository: repoInfo,
      cloneUrl: `${origin}/${projectSlug}/${repo.slug}.git`,
    });

    const backend = alepha.inject(LocalGitBackend);
    const history = new GitHistory(
      join(dir, "work"),
      backend.pathOf(repo.backendRef),
    );
    history.commit("init", { "README.md": "hello\n" });
    history.git("push", "--quiet", history.remote, "main");
    history.checkout("-b", "feat/mcp");
    const headSha = history.commit("feat: add mcp file", {
      "hello.ts": "export const hello = 'world';\n",
    });
    history.git("push", "--quiet", history.remote, "feat/mcp");

    const asUser = <R>(
      user: { id: string; roles: string[] },
      fn: () => Promise<R>,
    ): Promise<R> =>
      alepha.context.run(async () => {
        alepha.store.set(currentUserAtom, user);
        return await fn();
      });

    return {
      alepha,
      probe,
      owner,
      reviewer,
      project: project.data,
      projectId,
      repo,
      headSha,
      tools: alepha.inject(CodePullRequestTools),
      prompts: alepha.inject(PromptService),
      preamble: alepha.inject(AgentRunPreamble),
      jobKeys: alepha.inject(JobKeyService),
      asUser,
    };
  }

  it("exercises all 10 PR & status MCP tools, job-key refusals, ChatToolPolicy, and CapabilityRegistry", async ({
    expect,
  }) => {
    const ctx = await bootFixture();

    // 1. CapabilityRegistry build.mcpTools lists all 10 new tools.
    const buildCap = ctx.alepha.inject(CapabilityRegistry).get("build");
    for (const name of [
      "pr_create",
      "pr_get",
      "pr_list",
      "pr_update",
      "pr_ready",
      "pr_comment",
      "pr_review",
      "pr_close",
      "pr_merge",
      "code_status_set",
    ]) {
      expect(buildCap?.mcpTools).toContain(name);
    }

    // 2. ChatToolPolicy excludes pr_merge and code_status_set only.
    expect(ChatToolPolicy.isExcluded("pr_merge")).toBe(true);
    expect(ChatToolPolicy.isExcluded("code_status_set")).toBe(true);
    expect(ChatToolPolicy.isExcluded("pr_create")).toBe(false);
    expect(ChatToolPolicy.isExcluded("pr_get")).toBe(false);
    expect(ChatToolPolicy.isExcluded("pr_comment")).toBe(false);
    expect(ChatToolPolicy.isExcluded("pr_review")).toBe(false);

    // 3. Full MCP lifecycle as owner & reviewer.
    const created = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_create.execute({
        project: ctx.projectId,
        title: "Add hello.ts",
        head: "feat/mcp",
        draft: true,
      }),
    );
    expect(created.number).toBe(1);
    expect(created.state).toBe("draft");

    const updated = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_update.execute({
        project: ctx.projectId,
        number: 1,
        title: "Add hello.ts module",
        body: "Adds hello constant",
      }),
    );
    expect(updated.title).toBe("Add hello.ts module");

    const readied = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_ready.execute({
        project: ctx.projectId,
        number: 1,
      }),
    );
    expect(readied.state).toBe("open");

    const listed = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_list.execute({
        project: ctx.projectId,
        state: "open",
      }),
    );
    expect(listed.total).toBe(1);

    const status = await ctx.asUser(ctx.owner, () =>
      ctx.tools.code_status_set.execute({
        project: ctx.projectId,
        sha: ctx.headSha,
        context: "ci/verify",
        state: "passing",
        description: "All checks passed",
      }),
    );
    expect(status.state).toBe("passing");

    const inline = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_comment.execute({
        project: ctx.projectId,
        number: 1,
        body: "Nice constant",
        path: "hello.ts",
        side: "new",
        line: 1,
      }),
    );
    expect(inline.path).toBe("hello.ts");

    const resolved = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_comment.execute({
        project: ctx.projectId,
        number: 1,
        commentId: inline.id,
        resolved: true,
      }),
    );
    expect(resolved.resolvedAt).toBeDefined();

    const review = await ctx.asUser(ctx.reviewer, () =>
      ctx.tools.pr_review.execute({
        project: ctx.projectId,
        number: 1,
        state: "commented",
        body: "LGTM",
      }),
    );
    expect(review.state).toBe("commented");

    const withDiff = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_get.execute({
        project: ctx.projectId,
        number: 1,
        diff: true,
      }),
    );
    expect(withDiff.diff).toContain("diff --git a/hello.ts b/hello.ts");
    expect(withDiff.diff).toContain("+export const hello = 'world';");
    expect(withDiff.checks).toBe("passing");

    // 4. Job key refuses BOTH pr_merge and code_status_set.
    const jobId = crypto.randomUUID();
    const token = await ctx.jobKeys.mint(
      {
        id: jobId,
        projectId: ctx.projectId,
        machineId: crypto.randomUUID(),
        kind: "agent",
        status: "running",
        startedBy: ctx.owner.id,
        queuedAt: new Date().toISOString(),
        input: {
          prompt: "work",
          agent: "claude",
          workspace: "q1",
          timeoutSeconds: 600,
          source: { mode: "write", branch: "feat/mcp" },
        },
      } as any,
      {},
    );
    expect(token.startsWith("ak_lorejob_")).toBe(true);
    const keyRow = await ctx.probe.jobKeyRows.findOne({
      where: { jobId: { eq: jobId } },
    });
    expect(keyRow).toBeDefined();
    const jobUser = {
      ...ctx.owner,
      credential: { type: "api-key", id: keyRow!.apiKeyId },
    } as any;
    await expect(
      ctx.asUser(jobUser, () =>
        ctx.tools.pr_merge.execute({
          project: ctx.projectId,
          number: 1,
        }),
      ),
    ).rejects.toThrow(/agent job cannot merge/i);
    await expect(
      ctx.asUser(jobUser, () =>
        ctx.tools.code_status_set.execute({
          project: ctx.projectId,
          sha: ctx.headSha,
          context: "ci/spoof",
          state: "passing",
        }),
      ),
    ).rejects.toThrow(/agent job cannot set commit statuses/i);
    // Allowed PR reads/comments still succeed under a job key.
    const jobRead = await ctx.asUser(jobUser, () =>
      ctx.tools.pr_get.execute({
        project: ctx.projectId,
        number: 1,
      }),
    );
    expect(jobRead.number).toBe(1);

    // 5. Close -> reopen -> merge as member succeeds.
    const closed = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_close.execute({
        project: ctx.projectId,
        number: 1,
      }),
    );
    expect(closed.state).toBe("closed");
    const reopened = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_close.execute({
        project: ctx.projectId,
        number: 1,
        reopen: true,
      }),
    );
    expect(reopened.state).toBe("open");

    const merged = await ctx.asUser(ctx.owner, () =>
      ctx.tools.pr_merge.execute({
        project: ctx.projectId,
        number: 1,
        strategy: "ff",
        expectedHeadSha: ctx.headSha,
      }),
    );
    expect(merged.mergeCommitSha).toBe(ctx.headSha);

    // 6. Disabling Build refuses PR mutations with 400 naming Build.
    const noBuild = await ctx.alepha
      .inject(ProjectController)
      .createProject.fetch(
        {
          body: {
            title: `NoBuild ${crypto.randomUUID().slice(0, 8)}`,
            capabilities: [{ key: "plan" }],
          },
        },
        { user: ctx.owner },
      );
    await expect(
      ctx.asUser(ctx.owner, () =>
        ctx.tools.pr_create.execute({
          project: noBuild.data.id,
          repo: "app",
          title: "Blocked",
          head: "feat/x",
        }),
      ),
    ).rejects.toThrow(/build/i);
  });

  it("renders Quest Flow work prompts without gh/PR ceremony and PR-specific prompts for Lore vs GitHub", async ({
    expect,
  }) => {
    const ctx = await bootFixture();
    const questFlowPromptNames = [
      "work-quest",
      "work-epic",
      "work-loose-quests",
      "work-feedback",
      "dependency-update",
      "write-use-case-spec",
      "land-pull-requests",
    ] as const;
    const prSpecificPromptNames = ["review-pr", "fix-pr"] as const;

    // Quest Flow prompts never invoke `gh pr` / `gh run` and never create PRs.
    for (const name of questFlowPromptNames) {
      const prompt = await ctx.prompts.get(ctx.projectId, name);
      expect(prompt.text, `${name} (lore)`).not.toMatch(/\bgh\s+(?:pr|run)\b/);
      expect(prompt.text, `${name} (lore)`).not.toContain("pr_create");
      expect(prompt.text, `${name} (lore)`).toContain("Quest Flow");
    }

    // Legacy PR-specific prompts (review-pr, fix-pr) still use pr_* on Lore Git.
    for (const name of prSpecificPromptNames) {
      const prompt = await ctx.prompts.get(ctx.projectId, name);
      expect(prompt.text, `${name} (lore)`).not.toMatch(/\bgh\s+(?:pr|run)\b/);
      expect(prompt.text, `${name} (lore)`).toMatch(
        /\bpr_(?:create|get|ready|comment|review)\b/,
      );
    }

    // Preamble for Lore uses Quest Flow and bans gh / lore CLI.
    const lorePreamble = ctx.preamble.render(
      { mode: "write", branch: "lore/q1" },
      "https://lore.example/proj/app.git",
      "lore",
      "lore",
    );
    expect(lorePreamble).toContain("Quest Flow (no pull requests)");
    expect(lorePreamble).toContain("Never run `gh`");
    expect(lorePreamble).toContain("never run the `lore` CLI");

    // Switch project provider to GitHub -> PR-specific prompts revert to `gh`, Quest Flow prompts stay PR-free.
    const ghProject = await ctx.alepha
      .inject(ProjectController)
      .createProject.fetch(
        {
          body: {
            title: `GhPr ${crypto.randomUUID().slice(0, 8)}`,
            capabilities: [
              {
                key: "plan",
                options: { requirements: true, epics: true, feedback: true },
              },
              { key: "prompts" },
            ],
          },
        },
        { user: ctx.owner },
      );
    await ctx.probe.projects.updateById(ghProject.data.id, {
      repositoryProvider: "github",
    });
    for (const name of prSpecificPromptNames) {
      const prompt = await ctx.prompts.get(ghProject.data.id, name);
      expect(prompt.text, `${name} (github)`).toMatch(/\bgh\s+pr\b/);
    }
    for (const name of questFlowPromptNames) {
      const prompt = await ctx.prompts.get(ghProject.data.id, name);
      expect(prompt.text, `${name} (github)`).not.toMatch(/\bgh\s+pr\b/);
    }

    const ghPreamble = ctx.preamble.render(
      { mode: "write", branch: "lore/q1" },
      "https://github.com/acme/app",
      "lore",
      "github",
    );
    expect(ghPreamble).not.toContain("Git and CI live in Lore");
  });
});
