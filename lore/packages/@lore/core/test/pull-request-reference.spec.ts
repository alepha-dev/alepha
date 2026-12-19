import {
  LoreCoreApi,
  ProjectController,
  PullRequestController,
  ResourceLinkService,
  ResourceRegistry,
  SearchController,
} from "@lore/core/api";
import {
  expandCommentReferences,
  projectRepositories,
  pullRequests,
} from "@lore/core/schemas";
import { createTestMemberByProjectId } from "@lore/core/testing";
import { Alepha, z } from "alepha";
import { RankService } from "alepha/api/organizations";
import { AdminUserController, AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import { afterEach, beforeEach, describe, it } from "vitest";

const adminUser = { id: crypto.randomUUID(), roles: ["admin"] };
const userDataSchema = z.object({ username: z.string(), email: z.email() });

class PrRefRows {
  public readonly repositories = $repository(projectRepositories);
  public readonly prs = $repository(pullRequests);
}

describe("#PR<id> typed reference, graph links, and Spotlight search (#Q5696)", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "pr-reference-spec-secret-key-0123456789",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaFake);
    alepha.with(LoreCoreApi);
    alepha.with(PrRefRows);
    await alepha.start();
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const makeUser = async () => {
    const fake = alepha.inject(FakeProvider).generate(userDataSchema);
    const res = await alepha
      .inject(AdminUserController)
      .createUser.fetch(
        { body: { ...fake, roles: ["user"] } },
        { user: adminUser },
      );
    return { id: res.data.id, roles: res.data.roles };
  };

  it("expands bare #PR<id> and #pr<id> without colliding with #P<id> or code spans", ({
    expect,
  }) => {
    const out = expandCommentReferences(
      "Review #PR42 and #pr7, compare #P42, keep `#PR99` untouched.",
      { projectSlug: "acme", members: [] },
    );
    expect(out).toBe(
      "Review [[#PR42]] and [[#PR7]], compare [[#P42]], keep `#PR99` untouched.",
    );
  });

  it("resolves [[#PR<id>]] into folio_links, searches by #PR42 and bare 42 gated on code:read, and serves ref endpoints", async ({
    expect,
  }) => {
    const owner = await makeUser();
    const project = (
      await alepha.inject(ProjectController).createProject.fetch(
        {
          body: {
            title: "PR Refs",
            capabilities: [
              { key: "plan" },
              { key: "remember" },
              { key: "build" },
            ],
          },
        },
        { user: owner },
      )
    ).data;

    const rows = alepha.inject(PrRefRows);
    await rows.repositories.create({
      projectId: project.id,
      codeProvider: "lore",
      baseUrl: "https://lore.example",
      repositoryId: 10,
      owner: project.slug!,
      name: project.slug!,
      fullPath: `${project.slug}/${project.slug}`,
      defaultBranch: "main",
      connectedAt: new Date().toISOString(),
      connectedBy: owner.id,
    });

    const prRow = await rows.prs.create({
      projectId: project.id,
      codeProvider: "lore",
      baseUrl: "https://lore.example",
      repositoryId: 10,
      repository: `${project.slug}/${project.slug}`,
      number: 42,
      title: "Add typed PR references",
      url: `https://lore.example/${project.slug}/code/pulls/42`,
      authorLogin: "ada",
      headRef: "feat/pr-ref",
      baseRef: "main",
      headSha: "a".repeat(40),
      state: "open",
      checks: "passing",
      review: "approved",
    });

    // ResourceRegistry grammar & parseReference
    const registry = alepha.inject(ResourceRegistry);
    expect(registry.parseReference("#PR42")).toEqual({
      kind: "pull_request",
      number: 42,
    });
    expect(registry.parseReference("#pr42")).toEqual({
      kind: "pull_request",
      number: 42,
    });
    expect(registry.parseReference("#P42")).toBeUndefined();

    // Link graph persistence (`folio_links.target_type = "pull_request"`)
    const linkService = alepha.inject(ResourceLinkService);
    const sourceId = crypto.randomUUID();
    await linkService.syncLinks(
      { kind: "folio", id: sourceId, projectId: project.id },
      "Implemented in [[#PR42]] and [[#pr42]].",
    );
    const outbound = await linkService.findOutbound({
      kind: "folio",
      id: sourceId,
    });
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      targetType: "pull_request",
      toId: prRow.id,
    });

    // Spotlight search: #PR42, #pr42, and bare 42 find the PR (native Lore: url omitted)
    const searchApi = alepha.inject(SearchController);
    for (const q of ["#PR42", "#pr42", "42"]) {
      const res = (
        await searchApi.search.fetch(
          { params: { projectId: project.id }, query: { q } },
          { user: owner },
        )
      ).data;
      const prHit = res.hits.find((h) => h.kind === "pull_request");
      expect(prHit, q).toMatchObject({
        kind: "pull_request",
        id: prRow.id,
        shortId: 42,
        title: "Add typed PR references",
      });
      expect(prHit?.url).toBeUndefined();
    }

    // #P42 does NOT match PR #42
    const pSearch = (
      await searchApi.search.fetch(
        { params: { projectId: project.id }, query: { q: "#P42" } },
        { user: owner },
      )
    ).data;
    expect(pSearch.hits.some((h) => h.kind === "pull_request")).toBe(false);

    // Member on a custom rank without `code:read` does NOT receive pull_request hits
    const restricted = await makeUser();
    const ranks = alepha.inject(RankService);
    await ranks.save(
      project.organizationId,
      {
        key: "no-code",
        name: "No code",
        permissions: ["project:read", "quest:read", "folio:read"],
      },
      owner,
    );
    await createTestMemberByProjectId(alepha, project.id, restricted.id, {
      rank: "no-code",
    });
    const restrictedSearch = (
      await searchApi.search.fetch(
        { params: { projectId: project.id }, query: { q: "#PR42" } },
        { user: restricted },
      )
    ).data;
    expect(restrictedSearch.hits).toEqual([]);

    // PullRequestController ref endpoints deny the restricted rank on Lore Git
    const prCtrl = alepha.inject(PullRequestController);
    const restrictedList = (
      await prCtrl.listPullRequestRefs.fetch(
        { params: { projectId: project.id }, query: {} },
        { user: restricted },
      )
    ).data;
    expect(restrictedList).toEqual([]);
    await expect(
      prCtrl.getPullRequestRef.fetch(
        { params: { projectId: project.id, number: 42 } },
        { user: restricted },
      ),
    ).rejects.toThrow(/Pull request not found/);

    // Owner with `code:read` succeeds
    const pickerList = (
      await prCtrl.listPullRequestRefs.fetch(
        { params: { projectId: project.id }, query: {} },
        { user: owner },
      )
    ).data;
    expect(pickerList).toHaveLength(1);
    expect(pickerList[0]).toMatchObject({
      number: 42,
      title: "Add typed PR references",
      state: "open",
      checks: "passing",
      review: "approved",
      codeProvider: "lore",
    });

    const byNumbers = (
      await prCtrl.listPullRequestRefs.fetch(
        { params: { projectId: project.id }, query: { numbers: "42,999" } },
        { user: owner },
      )
    ).data;
    expect(byNumbers.map((r) => r.number)).toEqual([42]);

    const single = (
      await prCtrl.getPullRequestRef.fetch(
        { params: { projectId: project.id, number: 42 } },
        { user: owner },
      )
    ).data;
    expect(single.title).toBe("Add typed PR references");
  });

  it("finds connected GitHub pull requests in ⌘K and ref endpoints even when build capability is off", async ({
    expect,
  }) => {
    const owner = await makeUser();
    const project = (
      await alepha.inject(ProjectController).createProject.fetch(
        {
          body: {
            title: "GH PR Refs",
            capabilities: [{ key: "plan" }],
          },
        },
        { user: owner },
      )
    ).data;

    const rows = alepha.inject(PrRefRows);
    await rows.repositories.create({
      projectId: project.id,
      codeProvider: "github",
      baseUrl: "https://github.com",
      repositoryId: 99,
      owner: "acme",
      name: "api",
      fullPath: "acme/api",
      defaultBranch: "main",
      installationId: 77,
      connectedAt: new Date().toISOString(),
      connectedBy: owner.id,
    });
    await rows.prs.create({
      projectId: project.id,
      codeProvider: "github",
      baseUrl: "https://github.com",
      repositoryId: 99,
      repository: "acme/api",
      number: 7,
      title: "External GitHub PR",
      url: "https://github.com/acme/api/pull/7",
      headRef: "feat/gh",
      baseRef: "main",
      headSha: "b".repeat(40),
      state: "merged",
      checks: "passing",
      review: "approved",
    });

    const res = (
      await alepha
        .inject(SearchController)
        .search.fetch(
          { params: { projectId: project.id }, query: { q: "#PR7" } },
          { user: owner },
        )
    ).data;
    expect(res.hits).toEqual([
      expect.objectContaining({
        kind: "pull_request",
        shortId: 7,
        title: "External GitHub PR",
        url: "https://github.com/acme/api/pull/7",
      }),
    ]);
  });
});
