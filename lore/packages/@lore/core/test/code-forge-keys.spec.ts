import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { accounts } from "../src/api/entities/accounts.ts";
import { projectRepositories } from "../src/api/entities/projectRepositories.ts";
import { pullRequests } from "../src/api/entities/pullRequests.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { AccountUsageRegistry } from "../src/api/services/AccountUsageRegistry.ts";
import { ProjectEventCatalog } from "../src/api/services/ProjectEventCatalog.ts";
import { ProjectEventCatalogService } from "../src/api/services/ProjectEventCatalogService.ts";
import { ProjectRepositoryService } from "../src/api/services/ProjectRepositoryService.ts";
import { PullRequestStateService } from "../src/api/services/PullRequestStateService.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";

class Rows {
  accounts = $repository(accounts);
  repositories = $repository(projectRepositories);
  pullRequests = $repository(pullRequests);
}

/**
 * A repository is keyed by its forge (#Q4969, epic #E208): a GitLab project
 * whose numeric id equals a connected GitHub repository's never reads,
 * renames, deletes or shadows the other's row, nor its pull requests. The
 * repositories connected through a `code` account are its uses, and lose it
 * cleanly when it is revoked or its loan ends.
 */
describe("code forge keys", () => {
  let alepha: Alepha;
  let rows: Rows;
  let service: ProjectRepositoryService;
  let states: PullRequestStateService;
  let github: { id: number };
  let gitlab: { id: number };
  let accountId: string;

  const pr = (
    projectId: number,
    codeProvider: "github" | "gitlab",
    baseUrl: string,
    url: string,
  ) => ({
    id: crypto.randomUUID(),
    projectId,
    codeProvider,
    baseUrl,
    repositoryId: 4242,
    repository: "x",
    // A GitHub pull request id is past 2^31 (5,540,897,219 in December
    // 2026): Postgres stores it as bigint and must read it back as a number
    // (#Q5349).
    externalId: 5_540_897_219,
    number: 7,
    title: `${codeProvider} 7`,
    url,
    headRef: "lore/q1",
    baseRef: "main",
    headSha: codeProvider === "github" ? "a".repeat(40) : "b".repeat(40),
    state: "open" as const,
    checks: "none" as const,
    review: "none" as const,
  });

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-unique-secret-for-the-code-forge-keys-spec",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    alepha.inject(CoreTestEntities);
    rows = alepha.inject(Rows);
    await alepha.start();
    service = alepha.inject(ProjectRepositoryService);
    states = alepha.inject(PullRequestStateService);

    github = await createTestProject(alepha, { title: "Acme web" });
    gitlab = await createTestProject(alepha, { title: "Acme shop" });
    accountId = crypto.randomUUID();
    await rows.accounts.create({
      id: accountId,
      projectId: gitlab.id,
      name: "gitlab",
      provider: "gitlab",
      capabilities: ["code"],
    });
    await rows.repositories.create({
      id: crypto.randomUUID(),
      projectId: github.id,
      installationId: 7,
      repositoryId: 4242,
      owner: "acme",
      name: "web",
      fullPath: "acme/web",
      defaultBranch: "main",
      connectedAt: "2026-12-01T10:00:00.000Z",
    });
    await rows.repositories.create({
      id: crypto.randomUUID(),
      projectId: gitlab.id,
      codeAccountId: accountId,
      codeProvider: "gitlab",
      baseUrl: "https://git.example.app",
      repositoryId: 4242,
      owner: "acme/dept/team",
      name: "shop",
      fullPath: "acme/dept/team/shop",
      defaultBranch: "main",
      connectedAt: "2026-12-01T10:00:00.000Z",
    });
    await rows.pullRequests.create(
      pr(
        github.id,
        "github",
        "https://github.com",
        "https://github.com/acme/web/pull/7",
      ),
    );
    await rows.pullRequests.create(
      pr(
        gitlab.id,
        "gitlab",
        "https://git.example.app",
        "https://git.example.app/acme/dept/team/shop/-/merge_requests/7",
      ),
    );
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("finds each forge's repository by its own key", async ({ expect }) => {
    const onGitHub = await service.byRepositoryId(service.githubKey(4242));
    const onGitLab = await service.byRepositoryId({
      codeProvider: "gitlab",
      baseUrl: "https://git.example.app",
      repositoryId: 4242,
    });
    expect(onGitHub?.projectId).toBe(github.id);
    expect(onGitLab?.projectId).toBe(gitlab.id);
    expect(
      await service.byRepositoryId({
        codeProvider: "gitlab",
        baseUrl: "https://gitlab.com",
        repositoryId: 4242,
      }),
    ).toBeUndefined();
  });

  it("renames only the GitHub repository a GitHub delivery names", async ({
    expect,
  }) => {
    await service.repositoryRenamed(service.githubKey(4242), {
      owner: "acme",
      name: "website",
    });
    const all = await rows.repositories.findMany({});
    expect(all.map((row) => row.fullPath).sort()).toEqual([
      "acme/dept/team/shop",
      "acme/website",
    ]);
  });

  it("reads each forge's pull request by number, and each project's recorded URL", async ({
    expect,
  }) => {
    const onGitHub = await service.connectionOf(github.id);
    const onGitLab = await service.connectionOf(gitlab.id);
    expect(await states.byNumber(onGitHub!, 7)).toMatchObject({
      title: "github 7",
      externalId: 5_540_897_219,
    });
    expect((await states.byNumber(onGitLab!, 7))?.title).toBe("gitlab 7");

    const mr = "https://git.example.app/acme/dept/team/shop/-/merge_requests/7";
    expect(
      (await states.statesFor(gitlab.id, [mr])).map((it) => it.title),
    ).toEqual(["gitlab 7"]);
    // The GitHub URL of the same number names nothing on the GitLab project.
    expect(
      await states.statesFor(gitlab.id, ["https://github.com/acme/web/pull/7"]),
    ).toEqual([]);
    expect([...(await states.openOf(gitlab.id, [mr]))]).toEqual([mr]);
  });

  it("reads a merge request's number only on its own host and path", ({
    expect,
  }) => {
    const row = {
      codeProvider: "gitlab",
      baseUrl: "https://git.example.app",
      fullPath: "acme/dept/team/shop",
      formerNames: [],
    } as never;
    expect(
      service.pullRequestNumberOf(
        row,
        "https://git.example.app/acme/dept/team/shop/-/merge_requests/12#note_1",
      ),
    ).toBe(12);
    expect(
      service.pullRequestNumberOf(
        row,
        "https://gitlab.com/acme/dept/team/shop/-/merge_requests/12",
      ),
    ).toBeUndefined();
    expect(
      service.pullRequestNumberOf(
        row,
        "https://git.example.app/acme/dept/other/-/merge_requests/12",
      ),
    ).toBeUndefined();
  });

  it("counts a connected repository as a use of its code account", async ({
    expect,
  }) => {
    const usage = alepha.inject(AccountUsageRegistry);
    expect(await usage.references(accountId)).toEqual([
      { name: "acme/dept/team/shop", projectId: gitlab.id, capability: "code" },
    ]);
  });

  it("disconnects the repositories of a revoked account, and of a project that lost it", async ({
    expect,
  }) => {
    const usage = alepha.inject(AccountUsageRegistry);
    await usage.unlent(accountId, github.id);
    expect(await service.connectionOf(gitlab.id)).toBeDefined();

    await usage.revoked(accountId);
    const row = await service.latestOf(gitlab.id);
    expect(row?.disconnectReason).toBe("revoked");
    expect(await service.connectionOf(github.id)).toBeDefined();
    expect(await usage.references(accountId)).toEqual([]);
  });

  it("offers the pull request events to a project connected to either forge", async ({
    expect,
  }) => {
    alepha.inject(ProjectEventCatalog).register({
      name: "pull_request.opened",
      label: "Pull request opened",
      resource: "pull_request",
      subject: "pull_request",
      fields: {},
      permission: "quest:read",
      requires: "code",
      message: () => ({ title: "", text: "" }),
    } as never);
    const catalog = alepha.inject(ProjectEventCatalogService);
    const names = async (projectId: number) =>
      (await catalog.describe(projectId)).map((it) => it.name);
    expect(await names(gitlab.id)).toContain("pull_request.opened");
    await alepha.inject(AccountUsageRegistry).revoked(accountId);
    expect(await names(gitlab.id)).not.toContain("pull_request.opened");
  });
});
