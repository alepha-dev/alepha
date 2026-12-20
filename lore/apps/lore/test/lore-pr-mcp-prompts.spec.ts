import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GitRepositoryService,
  LocalGitBackend,
  LoreCodeForgeProvider,
} from "@lore/build/api";
import { CodeStatusTools } from "@lore/build/mcp";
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

describe("Lore commit status MCP tool, guardrails & prompts (#Q5444)", () => {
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

    // Enabling `build` on project creation already seeds the project's repo (#Q5629).
    const repo = await alepha
      .inject(GitRepositoryService)
      .requireByProject(projectId);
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
      cloneUrl: `${origin}/${projectSlug}.git`,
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
      tools: alepha.inject(CodeStatusTools),
      prompts: alepha.inject(PromptService),
      preamble: alepha.inject(AgentRunPreamble),
      jobKeys: alepha.inject(JobKeyService),
      asUser,
    };
  }

  it("sets commit statuses over MCP, refused under a job key and in chat (#Q5778)", async ({
    expect,
  }) => {
    const ctx = await bootFixture();

    // Build lists code_status_set, and none of the pull request tools.
    const buildCap = ctx.alepha.inject(CapabilityRegistry).get("build");
    expect(buildCap?.mcpTools).toContain("code_status_set");
    expect(buildCap?.mcpTools.some((name) => name.startsWith("pr_"))).toBe(
      false,
    );
    expect(ChatToolPolicy.isExcluded("code_status_set")).toBe(true);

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
        ctx.tools.code_status_set.execute({
          project: ctx.projectId,
          sha: ctx.headSha,
          context: "ci/spoof",
          state: "passing",
        }),
      ),
    ).rejects.toThrow(/agent job cannot set commit statuses/i);
  });

  it("renders Quest Flow work prompts without gh/PR ceremony on Lore Git and GitHub", async ({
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
      "land",
    ] as const;

    // Quest Flow prompts never invoke `gh pr` / `gh run` and never create PRs.
    for (const name of questFlowPromptNames) {
      const prompt = await ctx.prompts.get(ctx.projectId, name);
      expect(prompt.text, `${name} (lore)`).not.toMatch(/\bgh\s+(?:pr|run)\b/);
      expect(prompt.text, `${name} (lore)`).not.toContain("pr_create");
      expect(prompt.text, `${name} (lore)`).toContain("Quest Flow");
    }

    // Preamble for Lore uses Quest Flow and bans gh / lore CLI.
    const lorePreamble = ctx.preamble.render(
      { mode: "write", branch: "q/1" },
      "https://lore.example/proj/app.git",
      "lore",
      "lore",
    );
    expect(lorePreamble).toContain("Quest Flow (no pull requests)");
    expect(lorePreamble).toContain("Never run `gh`");
    expect(lorePreamble).toContain("never run the `lore` CLI");

    // On GitHub too, Quest Flow prompts stay PR-free.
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
    for (const name of questFlowPromptNames) {
      const prompt = await ctx.prompts.get(ghProject.data.id, name);
      expect(prompt.text, `${name} (github)`).not.toMatch(/\bgh\s+pr\b/);
    }

    const ghPreamble = ctx.preamble.render(
      { mode: "write", branch: "q/1" },
      "https://github.com/acme/app",
      "lore",
      "github",
    );
    expect(ghPreamble).not.toContain("Git and CI live in Lore");
  });
});
