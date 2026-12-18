import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CodePullRequestController,
  GitRepositoryService,
  LocalGitBackend,
  LoreCodeForgeProvider,
} from "@lore/build/api";
import { ProjectController, ProjectRepositoryService } from "@lore/core/api";
import {
  pullRequestNumberInUrl,
  pullRequestRepositoryUrl,
} from "@lore/core/schemas";
import { quests } from "@lore/plan/schemas";
import { PromptService } from "@lore/prompts/api";
import { Alepha, z } from "alepha";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, describe, it } from "vitest";

import { GitHistory } from "../../../packages/@lore/build/test/fixtures/codeRepo.ts";
import { bootLore } from "./fixtures/bootLore.ts";
import {
  TestEntityRepositories,
  createTestQuest,
} from "./fixtures/entities.ts";

class TrailProbe {
  public readonly quests = $repository(quests);
}

describe("Lore PR cross-package trail, URL parsing & prompt wiring (#Q5442)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it("attaches PRs to quests with Lore actorId, syncs commits on FF/squash merge, and renders Lore PR URLs in prompts", async ({
    expect,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), "lore-pr-trail-"));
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
    bootLore(alepha);
    const probe = alepha.inject(TrailProbe);
    alepha.inject(TestEntityRepositories);
    await alepha.start();
    cleanups.push(async () => {
      await alepha.stop();
      rmSync(dir, { recursive: true, force: true });
    });

    const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
    const fake = alepha
      .inject(FakeProvider)
      .generate(z.object({ username: z.string(), email: z.email() }));
    const created = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    const owner = { id: created.data.id, roles: created.data.roles };
    const project = await alepha.inject(ProjectController).createProject.fetch(
      {
        body: {
          title: `Trail ${crypto.randomUUID().slice(0, 8)}`,
          capabilities: [{ key: "plan" }, { key: "build" }, { key: "prompts" }],
        },
      },
      { user: owner },
    );
    const projectId = project.data.id;
    const projectSlug = project.data.slug!;

    const questRowCreated = await createTestQuest(alepha, project.data as any, {
      title: "Native PR quest",
    });
    const quest = { data: questRowCreated };

    const repo = await alepha.inject(GitRepositoryService).create({
      projectId,
      slug: "api",
      createdBy: owner.id,
    });
    const origin = alepha.inject(ServerProvider).hostname;
    const forge = alepha.inject(LoreCodeForgeProvider);
    const repoInfo = await forge.getProjectRepository(
      projectId,
      { id: repo.id },
      { baseUrl: origin },
    );
    const projectRepos = alepha.inject(ProjectRepositoryService);
    await projectRepos.connectAccountless({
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
    history.commit("init", { "README.md": "hi\n" });
    history.push();
    history.checkout("-b", `lore/q${quest.data.shortId}`);
    const commitSha = history.commit(`feat: work on #Q${quest.data.shortId}`, {
      "index.ts": "export const x = 1;\n",
    });
    history.push();

    const ctrl = alepha.inject(CodePullRequestController);
    const pr = await ctrl.createCodePullRequest.fetch(
      {
        params: { projectId, slug: repo.slug },
        body: {
          title: `Work #Q${quest.data.shortId}`,
          headRef: `lore/q${quest.data.shortId}`,
        },
      },
      { user: owner },
    );
    expect(pullRequestNumberInUrl(pr.data.url)).toBe(1);
    expect(pullRequestRepositoryUrl(pr.data.url)).toBe(
      `${origin}/${projectSlug}/code/${repo.slug}`,
    );

    const connection = (await projectRepos.connectionOf(projectId))!;
    expect(projectRepos.looksLikePullRequest(pr.data.url)).toBe(true);
    expect(projectRepos.pullRequestNumberOf(connection, pr.data.url)).toBe(1);

    // PlanGitHubTrail attached PR with Lore actorId.
    const questRow = await probe.quests.findById(quest.data.id);
    expect(questRow?.pullRequests).toHaveLength(1);
    expect(questRow?.pullRequests?.[0]?.by).toBe(owner.id);

    // PromptService renders Lore PR URL for review-pr.
    const prompts = alepha.inject(PromptService);
    const rendered = await prompts.render(projectId, owner, "review-pr", {
      pullRequest: "1",
    });
    expect(rendered.text).toContain(
      `${origin}/${projectSlug}/code/${repo.slug}/pulls/1`,
    );

    // FF merge syncs commit onto quest.commits.
    await ctrl.mergeCodePullRequest.fetch(
      {
        params: { projectId, slug: repo.slug, number: 1 },
        body: { strategy: "ff" },
      },
      { user: owner },
    );
    const afterMerge = await probe.quests.findById(quest.data.id);
    expect(afterMerge?.commits?.some((c) => c.sha === commitSha)).toBe(true);
  });
});
