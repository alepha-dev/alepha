import { generateKeyPairSync } from "node:crypto";

import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { CodeRepositoryController } from "../src/api/controllers/CodeRepositoryController.ts";
import { ProjectController } from "../src/api/controllers/ProjectController.ts";
import { ProjectGitHubController } from "../src/api/controllers/ProjectGitHubController.ts";
import { accountProjects } from "../src/api/entities/accountProjects.ts";
import { accounts } from "../src/api/entities/accounts.ts";
import { githubStates } from "../src/api/entities/githubStates.ts";
import { projectRepositories } from "../src/api/entities/projectRepositories.ts";
import { projects } from "../src/api/entities/projects.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { AccountService } from "../src/api/services/AccountService.ts";
import { CodeForgeRegistry } from "../src/api/services/CodeForgeRegistry.ts";
import { GitHubCodeAccountBackfill } from "../src/api/services/GitHubCodeAccountBackfill.ts";
import { GitHubTransport } from "../src/api/services/GitHubTransport.ts";
import { ProjectRepositoryService } from "../src/api/services/ProjectRepositoryService.ts";
import {
  CoreTestEntities,
  createTestMember,
  createTestProject,
} from "../src/testing/entities.ts";
import { MemoryGitHubTransport } from "../src/testing/MemoryGitHubTransport.ts";
import { createPresetRanks } from "../src/testing/presetRanks.ts";

class Rows {
  accounts = $repository(accounts);
  links = $repository(accountProjects);
  repositories = $repository(projectRepositories);
  states = $repository(githubStates);
  projects = $repository(projects);
}

const pkcs1 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const USER_TOKEN = "ghu_member_user_token_value";

const repo = (id: number, owner: string, name: string, push = true) => ({
  id,
  name,
  owner: { login: owner },
  default_branch: "main",
  private: true,
  permissions: { push },
});

/**
 * Installation 7 holds acme/web (101) and acme/api (102); installation 8
 * holds acme/solo (201). The member's user token reaches acme/web and
 * acme/api through installation 7, acme/solo through 8.
 */
const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-github-connect-spec",
      PUBLIC_URL: "https://lore.example.app",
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
  alepha.with(LoreCoreApi);
  alepha.inject(CoreTestEntities);
  const rows = alepha.inject(Rows);
  await alepha.start();

  const github = alepha.inject(MemoryGitHubTransport);
  const holds: Record<string, ReturnType<typeof repo>[]> = {
    "7": [repo(101, "acme", "web"), repo(102, "acme", "api")],
    "8": [repo(201, "acme", "solo")],
  };
  github.on("POST", /^\/login\/oauth\/access_token$/, (request) =>
    JSON.parse(request.body ?? "{}").code === "good"
      ? { json: { access_token: USER_TOKEN, token_type: "bearer" } }
      : { json: { error: "bad_verification_code" } },
  );
  github.on("GET", /^\/user$/, { json: { id: 9001, login: "member" } });
  // The installations the member's account reaches (#Q4651), the
  // authorization path's list.
  const reaches = { installations: [7, 8] };
  github.on("GET", /^\/user\/installations$/, () => ({
    json: {
      total_count: reaches.installations.length,
      installations: reaches.installations.map((id) => ({ id })),
    },
  }));
  github.on("GET", /^\/user\/installations\/(\d+)\/repositories$/, (_r, m) => ({
    json: {
      total_count: holds[m[1]]?.length ?? 0,
      repositories: holds[m[1]] ?? [],
    },
  }));
  github.on("GET", /^\/app\/installations\/(\d+)$/, (_r, m) => ({
    json: { id: Number(m[1]), account: { login: "acme" } },
  }));
  github.on("GET", /^\/installation\/repositories$/, (request) => {
    const installation = /ghs_installation_(\d+)/.exec(
      request.headers?.authorization ?? "",
    )?.[1];
    const repos = holds[installation ?? ""] ?? [];
    return { json: { total_count: repos.length, repositories: repos } };
  });
  github.on(
    "POST",
    /^\/app\/installations\/(\d+)\/access_tokens$/,
    (_r, m) => ({
      status: 201,
      json: {
        token: `ghs_installation_${m[1]}`,
        expires_at: "2099-01-01T00:00:00Z",
        permissions: {},
      },
    }),
  );
  github.on("GET", /^\/repositories\/(\d+)$/, (request, m) => {
    const installation = /ghs_installation_(\d+)/.exec(
      request.headers?.authorization ?? "",
    )?.[1];
    const found = (holds[installation ?? ""] ?? []).find(
      (it) => String(it.id) === m[1],
    );
    return found
      ? { json: found }
      : { status: 404, json: { message: "Not Found" } };
  });

  const project = await createTestProject(alepha, { title: "Acme web" });
  const other = await createTestProject(alepha, { title: "Acme other" });
  const owner = { id: project.createdBy!, roles: ["user"] };
  const otherOwner = { id: other.createdBy!, roles: ["user"] };
  const api = alepha.inject(ProjectGitHubController);
  const service = alepha.inject(ProjectRepositoryService);
  return {
    alepha,
    rows,
    github,
    holds,
    reaches,
    project,
    other,
    owner,
    otherOwner,
    api,
    service,
  };
};

type Ctx = Awaited<ReturnType<typeof setup>>;

const install = async (
  ctx: Ctx,
  projectId = ctx.project.id,
  user = ctx.owner,
) => {
  const link = await ctx.api.getProjectGitHubInstallLink.fetch(
    { params: { projectId } },
    { user },
  );
  const url = new URL(link.data.url);
  if (
    url.origin + url.pathname !==
    "https://github.com/apps/lore-acme/installations/new"
  ) {
    throw new Error(`Not the install page: ${url}`);
  }
  return url.searchParams.get("state")!;
};

/**
 * The same state, on GitHub's user authorization page (#Q4651).
 */
const authorize = async (
  ctx: Ctx,
  projectId = ctx.project.id,
  user = ctx.owner,
) => {
  const link = await ctx.api.getProjectGitHubInstallLink.fetch(
    { params: { projectId } },
    { user },
  );
  const url = new URL(link.data.authorizeUrl!);
  if (
    url.origin + url.pathname !==
    "https://github.com/login/oauth/authorize"
  ) {
    throw new Error(`Not the authorization page: ${url}`);
  }
  if (url.searchParams.get("client_id") !== "Iv1.acme") {
    throw new Error(`Not the App's client id: ${url}`);
  }
  if (
    url.searchParams.get("redirect_uri") !==
    "https://lore.example.app/github/connect"
  ) {
    throw new Error(`Not the install callback: ${url}`);
  }
  // One state for both pages: whichever is opened uses it.
  if (
    url.searchParams.get("state") !==
    new URL(link.data.url).searchParams.get("state")
  ) {
    throw new Error("The two links carry different states");
  }
  return url.searchParams.get("state")!;
};

const back = (ctx: Ctx, body: Record<string, unknown>, user = ctx.owner) =>
  ctx.api.completeGitHubInstall.fetch({ body: body as any }, { user });

describe("connecting a project to its GitHub repository", () => {
  it("connects at once when the installation holds one repository the member reaches", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await install(ctx);
    const result = (
      await back(ctx, {
        state,
        code: "good",
        installationId: 8,
        setupAction: "install",
      })
    ).data;
    expect(result).toMatchObject({
      outcome: "connected",
      projectId: ctx.project.id,
      connection: {
        repositoryId: 201,
        installationId: 8,
        fullName: "acme/solo",
        defaultBranch: "main",
        connected: true,
      },
    });
    const [row] = await ctx.rows.repositories.findMany({});
    expect(row.connectedByGithubId).toBe(9001);
    // One source of truth: the project's URL is the repository's.
    const project = await ctx.rows.projects.findById(ctx.project.id);
    expect(project!.repositoryUrl).toBe("https://github.com/acme/solo");
    // ...which a hand edit no longer changes.
    await expect(
      ctx.alepha.inject(ProjectController).updateProjectById.fetch(
        {
          params: { id: ctx.project.id },
          body: { repositoryUrl: "https://github.com/acme/elsewhere" },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/connected to a repository/);
  });

  it("offers the repositories the member reaches, and connects the one picked, never another", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await install(ctx);
    const result = (await back(ctx, { state, code: "good", installationId: 7 }))
      .data;
    expect(result.outcome).toBe("choose");
    expect(result.repositories?.map((it) => it.fullName)).toEqual([
      "acme/web",
      "acme/api",
    ]);

    await expect(
      ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { pick: result.pick!, repositoryId: 201 },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/not among the ones your GitHub account reaches/);

    const state2 = await install(ctx);
    const again = (
      await back(ctx, { state: state2, code: "good", installationId: 7 })
    ).data;
    const connection = (
      await ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { pick: again.pick!, repositoryId: 102 },
        },
        { user: ctx.owner },
      )
    ).data;
    expect(connection.fullName).toBe("acme/api");
  });

  it("connects only a repository the member can push to on GitHub", async ({
    expect,
  }) => {
    const ctx = await setup();
    // Read access only: Lore would give that member pushes and workflows.
    ctx.holds["8"] = [repo(201, "acme", "solo", false)];
    const state = await install(ctx);
    await expect(
      back(ctx, {
        state,
        code: "good",
        installationId: 8,
        setupAction: "install",
      }),
    ).rejects.toThrow("can push to no repository");
    expect(await ctx.rows.repositories.findMany({})).toHaveLength(0);
  });

  it("uses the user token once and stores it nowhere", async ({ expect }) => {
    const ctx = await setup();
    const state = await install(ctx);
    await back(ctx, { state, code: "good", installationId: 7 });
    const stored = JSON.stringify([
      await ctx.rows.repositories.findMany({}),
      await ctx.rows.states.findMany({}),
    ]);
    expect(stored).not.toContain(USER_TOKEN);
    const withUserToken = ctx.github.requests.filter((request) =>
      request.headers?.authorization?.includes(USER_TOKEN),
    );
    expect(
      withUserToken.map((request) => new URL(request.url).pathname),
    ).toEqual(["/user", "/user/installations/7/repositories"]);
  });

  it("refuses a forged, a replayed or another member's callback", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await install(ctx);
    await expect(
      back(ctx, { state: `${state}x`, code: "good", installationId: 8 }),
    ).rejects.toThrow(/expired or was already used/);
    await expect(
      back(ctx, { state, code: "good", installationId: 8 }, ctx.otherOwner),
    ).rejects.toThrow(/expired or was already used/);
    // An installation id alone attaches nothing.
    await expect(back(ctx, { state: "", installationId: 8 })).rejects.toThrow();
    await back(ctx, { state, code: "good", installationId: 8 });
    await expect(
      back(ctx, { state, code: "good", installationId: 8 }),
    ).rejects.toThrow(/expired or was already used/);
  });

  it("refuses a member whose rank cannot edit the project", async ({
    expect,
  }) => {
    const ctx = await setup();
    await createPresetRanks(ctx.alepha, ctx.project.id);
    const viewer = await CoreTestEntities.of(ctx.alepha).users.create({});
    await createTestMember(ctx.alepha, ctx.project, viewer.id, {
      rank: "viewer",
    });
    await expect(
      ctx.api.getProjectGitHubInstallLink.fetch(
        { params: { projectId: ctx.project.id } },
        { user: { id: viewer.id, roles: ["user"] } },
      ),
    ).rejects.toThrow();
  });

  it("refuses a repository the installation does not hold, or that the user token cannot see", async ({
    expect,
  }) => {
    const ctx = await setup();
    // The member reaches nothing in installation 9.
    const state = await install(ctx);
    await expect(
      back(ctx, { state, code: "good", installationId: 9 }),
    ).rejects.toThrow(/can push to no repository/);

    // The CLI's path cannot name an installation no member connected through.
    await expect(
      ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { installationId: 7, repositoryId: 101 },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/holds no GitHub account for that installation/);
  });

  it("keeps nothing for a request an organization owner must approve", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await install(ctx);
    const result = (await back(ctx, { state, setupAction: "request" })).data;
    expect(result.outcome).toBe("requested");
    expect(await ctx.rows.repositories.count()).toBe(0);
  });

  it("refuses a repository already connected to another project, saying why", async ({
    expect,
  }) => {
    const ctx = await setup();
    await back(ctx, {
      state: await install(ctx),
      code: "good",
      installationId: 8,
    });
    const state = await install(ctx, ctx.other.id, ctx.otherOwner);
    await expect(
      back(ctx, { state, code: "good", installationId: 8 }, ctx.otherOwner),
    ).rejects.toThrow(
      /acme\/solo is already connected to another Lore project/,
    );

    // Disconnected there, it can move.
    await ctx.api.disconnectProjectGitHub.fetch(
      { params: { projectId: ctx.project.id } },
      { user: ctx.owner },
    );
    const moved = (
      await back(
        ctx,
        {
          state: await install(ctx, ctx.other.id, ctx.otherOwner),
          code: "good",
          installationId: 8,
        },
        ctx.otherOwner,
      )
    ).data;
    expect(moved.outcome).toBe("connected");
    expect(await ctx.rows.repositories.count()).toBe(1);
  });

  it("lets the CLI connect through an installation whose account the project holds", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await install(ctx);
    const result = (await back(ctx, { state, code: "good", installationId: 7 }))
      .data;
    await ctx.api.connectProjectGitHub.fetch(
      {
        params: { projectId: ctx.project.id },
        body: { pick: result.pick!, repositoryId: 101 },
      },
      { user: ctx.owner },
    );
    const switched = (
      await ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { installationId: 7, repositoryId: 102 },
        },
        { user: ctx.owner },
      )
    ).data;
    expect(switched.fullName).toBe("acme/api");
  });
});

describe("connecting where the App is already installed", () => {
  it("offers even a single repository as a choice, since the member picked nothing on GitHub", async ({
    expect,
  }) => {
    const ctx = await setup();
    ctx.reaches.installations = [8];
    const state = await authorize(ctx);
    // GitHub's authorization return: a code and the state, no installation.
    const result = (await back(ctx, { state, code: "good" })).data;
    expect(result.outcome).toBe("choose");
    expect(result.repositories).toEqual([
      { id: 201, fullName: "acme/solo", private: true, installationId: 8 },
    ]);
    expect(await ctx.rows.repositories.count()).toBe(0);

    const connection = (
      await ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { pick: result.pick!, repositoryId: 201 },
        },
        { user: ctx.owner },
      )
    ).data;
    expect(connection).toMatchObject({
      repositoryId: 201,
      installationId: 8,
      connected: true,
    });
    const [row] = await ctx.rows.repositories.findMany({});
    expect(row.connectedByGithubId).toBe(9001);
  });

  it("says a cancelled authorization was cancelled, and keeps nothing", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await authorize(ctx);
    // GitHub's return after Cancel: the state and an error, no code.
    await expect(back(ctx, { state })).rejects.toThrow(
      /authorization was cancelled/,
    );
    expect(await ctx.rows.repositories.count()).toBe(0);
    await expect(back(ctx, { state, code: "good" })).rejects.toThrow(
      /expired or was already used/,
    );
  });

  it("offers the repositories of every installation the member reaches, and connects the one picked through its own installation", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await authorize(ctx);
    const result = (await back(ctx, { state, code: "good" })).data;
    expect(result.outcome).toBe("choose");
    expect(
      result.repositories?.map((it) => [it.fullName, it.installationId]),
    ).toEqual([
      ["acme/web", 7],
      ["acme/api", 7],
      ["acme/solo", 8],
    ]);

    // The pick spans two installations: the choice names its own, and an
    // installation that does not hold the repository is refused.
    await expect(
      ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { pick: result.pick!, repositoryId: 201, installationId: 7 },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow();
    expect(await ctx.rows.repositories.count()).toBe(0);

    const again = (
      await back(ctx, { state: await authorize(ctx), code: "good" })
    ).data;
    // Without an installation, a pick spanning several names none.
    await expect(
      ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { pick: again.pick!, repositoryId: 201 },
        },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(/not among the ones your GitHub account reaches/);

    const third = (
      await back(ctx, { state: await authorize(ctx), code: "good" })
    ).data;
    const connection = (
      await ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { pick: third.pick!, repositoryId: 201, installationId: 8 },
        },
        { user: ctx.owner },
      )
    ).data;
    expect(connection).toMatchObject({
      fullName: "acme/solo",
      installationId: 8,
    });
  });

  it("offers only repositories the member can push to, and says so when there is none", async ({
    expect,
  }) => {
    const ctx = await setup();
    ctx.holds["7"] = [repo(101, "acme", "web", false)];
    ctx.holds["8"] = [repo(201, "acme", "solo", false)];
    await expect(
      back(ctx, { state: await authorize(ctx), code: "good" }),
    ).rejects.toThrow(
      /can push to no repository the GitHub App is installed on/,
    );

    ctx.reaches.installations = [];
    await expect(
      back(ctx, { state: await authorize(ctx), code: "good" }),
    ).rejects.toThrow(/installed on no account your GitHub account reaches/);
    expect(await ctx.rows.repositories.count()).toBe(0);
  });

  it("uses the user token once and stores it nowhere", async ({ expect }) => {
    const ctx = await setup();
    await back(ctx, { state: await authorize(ctx), code: "good" });
    const stored = JSON.stringify([
      await ctx.rows.repositories.findMany({}),
      await ctx.rows.states.findMany({}),
    ]);
    expect(stored).not.toContain(USER_TOKEN);
    const withUserToken = ctx.github.requests.filter((request) =>
      request.headers?.authorization?.includes(USER_TOKEN),
    );
    expect(
      withUserToken.map((request) => new URL(request.url).pathname),
    ).toEqual([
      "/user",
      "/user/installations",
      "/user/installations/7/repositories",
      "/user/installations/8/repositories",
    ]);
  });

  it("refuses a replayed, another member's or a forged authorization return", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await authorize(ctx);
    await expect(
      back(ctx, { state, code: "good" }, ctx.otherOwner),
    ).rejects.toThrow(/expired or was already used/);
    await back(ctx, { state, code: "good" });
    await expect(back(ctx, { state, code: "good" })).rejects.toThrow(
      /expired or was already used/,
    );
    await expect(
      back(ctx, { state: await authorize(ctx), code: "forged" }),
    ).rejects.toThrow(/refused the authorization code/);
  });
});

describe("a connection GitHub ends or renames", () => {
  const connected = async () => {
    const ctx = await setup();
    await back(ctx, {
      state: await install(ctx),
      code: "good",
      installationId: 8,
    });
    return ctx;
  };

  it("disconnects from settings and says so", async ({ expect }) => {
    const ctx = await connected();
    const status = (
      await ctx.api.disconnectProjectGitHub.fetch(
        { params: { projectId: ctx.project.id } },
        { user: ctx.owner },
      )
    ).data;
    expect(status.connection).toMatchObject({
      connected: false,
      disconnectReason: "member",
    });
    expect(await ctx.service.connectionOf(ctx.project.id)).toBeUndefined();
  });

  it("leaves the project disconnected when the App is uninstalled, suspended or loses the repository", async ({
    expect,
  }) => {
    for (const [act, reason] of [
      [
        (ctx: Ctx) => ctx.service.installationGone(8, "uninstalled"),
        "uninstalled",
      ],
      [(ctx: Ctx) => ctx.service.installationGone(8, "suspended"), "suspended"],
      [(ctx: Ctx) => ctx.service.repositoriesRemoved(8, [201]), "removed"],
    ] as const) {
      const ctx = await connected();
      await act(ctx);
      const status = (
        await ctx.api.getProjectGitHub.fetch(
          { params: { projectId: ctx.project.id } },
          { user: ctx.owner },
        )
      ).data;
      expect(status.connection).toMatchObject({
        connected: false,
        disconnectReason: reason,
      });
    }
  });

  it("follows a rename or a transfer without breaking the link", async ({
    expect,
  }) => {
    const ctx = await connected();
    await ctx.service.repositoryRenamed(ctx.service.githubKey(201), {
      owner: "acme-labs",
      name: "solo2",
    });
    const status = (
      await ctx.api.getProjectGitHub.fetch(
        { params: { projectId: ctx.project.id } },
        { user: ctx.owner },
      )
    ).data;
    expect(status.connection).toMatchObject({
      repositoryId: 201,
      fullName: "acme-labs/solo2",
      connected: true,
    });
    const project = await ctx.rows.projects.findById(ctx.project.id);
    expect(project!.repositoryUrl).toBe("https://github.com/acme-labs/solo2");
    const [row] = await ctx.rows.repositories.findMany({});
    expect(ctx.service.names(row, "acme/solo")).toBe(true);
    expect(ctx.service.names(row, "ACME-LABS/solo2")).toBe(true);
    expect(ctx.service.names(row, "acme/web")).toBe(false);
  });
});

/**
 * GitHub as a code account (#Q4970, epic #E208): an installation is an
 * account, created only on GitHub's proof, and every connection names it.
 */
describe("github code accounts", () => {
  const githubAccounts = async (ctx: Ctx) =>
    await ctx.rows.accounts.findMany({
      where: { provider: { eq: "github" } },
    });

  it("writes the installation's account on every connect, and reuses it", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await install(ctx);
    const result = (await back(ctx, { state, code: "good", installationId: 7 }))
      .data;
    const connection = (
      await ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.project.id },
          body: { pick: result.pick!, repositoryId: 101 },
        },
        { user: ctx.owner },
      )
    ).data;
    const [account] = await githubAccounts(ctx);
    expect(account).toMatchObject({
      projectId: ctx.project.id,
      provider: "github",
      capabilities: ["code"],
      config: { installationId: 7, accountLogin: "acme" },
      status: "active",
    });
    expect(account.secret).toBeUndefined();
    expect(connection).toMatchObject({
      codeAccountId: account.id,
      codeProvider: "github",
      baseUrl: "https://github.com",
      fullPath: "acme/web",
    });
    // Connected again, through the same installation: one account still.
    const again = (
      await back(ctx, {
        state: await install(ctx),
        code: "good",
        installationId: 7,
      })
    ).data;
    await ctx.api.connectProjectGitHub.fetch(
      {
        params: { projectId: ctx.project.id },
        body: { pick: again.pick!, repositoryId: 102 },
      },
      { user: ctx.owner },
    );
    expect(await githubAccounts(ctx)).toHaveLength(1);
    const [row] = await ctx.rows.repositories.findMany({
      where: { projectId: { eq: ctx.project.id } },
    });
    expect(row.codeAccountId).toBe(account.id);
  });

  it("reads, connects and disconnects through the account, whatever the forge (#Q4972)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await install(ctx);
    const result = (await back(ctx, { state, code: "good", installationId: 7 }))
      .data;
    await ctx.api.connectProjectGitHub.fetch(
      {
        params: { projectId: ctx.project.id },
        body: { pick: result.pick!, repositoryId: 101 },
      },
      { user: ctx.owner },
    );
    const [account] = await githubAccounts(ctx);
    const code = ctx.alepha.inject(CodeRepositoryController);
    const params = { projectId: ctx.project.id };

    const listed = (
      await code.listCodeRepositories.fetch(
        { params, query: { account: account.name } },
        { user: ctx.owner },
      )
    ).data;
    expect(listed.map((it) => it.fullPath)).toEqual(["acme/web", "acme/api"]);

    const off = (
      await code.disconnectCodeRepository.fetch({ params }, { user: ctx.owner })
    ).data;
    expect(off.connection?.connected).toBe(false);

    const connected = (
      await code.connectCodeRepository.fetch(
        { params, body: { account: account.name, fullPath: "acme/api" } },
        { user: ctx.owner },
      )
    ).data;
    expect(connected.webhook).toBeUndefined();
    expect(connected.connection).toMatchObject({
      codeProvider: "github",
      codeAccountId: account.id,
      repositoryId: 102,
      fullPath: "acme/api",
      connected: true,
    });
    const status = (
      await code.getCodeRepository.fetch({ params }, { user: ctx.owner })
    ).data;
    expect(status.connection?.fullPath).toBe("acme/api");

    // An account of another provider names no repository.
    await ctx.alepha.inject(AccountService).create(
      ctx.project.id,
      {
        name: "team-copilot",
        provider: "copilot",
        secret: "github_pat_not_a_real_token_0000",
      },
      ctx.owner,
    );
    await expect(
      code.connectCodeRepository.fetch(
        { params, body: { account: "team-copilot", repositoryId: 101 } },
        { user: ctx.owner },
      ),
    ).rejects.toThrow(
      /a repository connects through a GitHub or GitLab account/,
    );
  });

  it("refuses a github account created from a body, and never changes its installation", async ({
    expect,
  }) => {
    const ctx = await setup();
    const accountsApi = ctx.alepha.inject(AccountService);
    await expect(
      accountsApi.create(
        ctx.project.id,
        { name: "stolen", provider: "github", config: { installationId: 8 } },
        ctx.owner,
      ),
    ).rejects.toThrow(/created by installing the GitHub App from Lore/);
    expect(await githubAccounts(ctx)).toHaveLength(0);

    const state = await install(ctx);
    await back(ctx, { state, code: "good", installationId: 8 });
    const [account] = await githubAccounts(ctx);
    await expect(
      accountsApi.update(
        ctx.project.id,
        account.id,
        { config: { installationId: 7 } },
        ctx.owner,
      ),
    ).rejects.toThrow(/installationId never changes/);
    // Its name may change: only the installation is locked.
    await accountsApi.update(
      ctx.project.id,
      account.id,
      { name: "acme-github" },
      ctx.owner,
    );
  });

  it("lets the CLI connect only through a github account the project holds, its own or lent", async ({
    expect,
  }) => {
    const ctx = await setup();
    const picked = (
      await back(ctx, {
        state: await install(ctx),
        code: "good",
        installationId: 7,
      })
    ).data;
    await ctx.api.connectProjectGitHub.fetch(
      {
        params: { projectId: ctx.project.id },
        body: { pick: picked.pick!, repositoryId: 101 },
      },
      { user: ctx.owner },
    );
    const [account] = await githubAccounts(ctx);
    const cli = () =>
      ctx.api.connectProjectGitHub.fetch(
        {
          params: { projectId: ctx.other.id },
          body: { installationId: 7, repositoryId: 102 },
        },
        { user: ctx.otherOwner },
      );
    await expect(cli()).rejects.toThrow(/holds no GitHub account/);

    // Lent by a member of both projects: the borrower connects with it.
    await createTestMember(ctx.alepha, ctx.other, ctx.owner.id, {
      rank: "owner",
    });
    await ctx.alepha
      .inject(AccountService)
      .lend(ctx.project.id, account.id, ctx.other.id, ctx.owner);
    const connection = (await cli()).data;
    expect(connection).toMatchObject({
      codeAccountId: account.id,
      fullPath: "acme/api",
    });
    expect(await githubAccounts(ctx)).toHaveLength(1);
  });

  it("creates accounts through the account install, one per installation proven, connecting nothing", async ({
    expect,
  }) => {
    const ctx = await setup();
    const link = async () =>
      new URL(
        (
          await ctx.api.getProjectGitHubAccountInstallLink.fetch(
            { params: { projectId: ctx.project.id } },
            { user: ctx.owner },
          )
        ).data.url,
      ).searchParams.get("state")!;
    const one = (
      await back(ctx, { state: await link(), code: "good", installationId: 8 })
    ).data;
    expect(one.outcome).toBe("account");
    expect(one.accounts).toEqual([
      expect.objectContaining({ installationId: 8 }),
    ]);
    expect(one.connection).toBeUndefined();
    expect(await ctx.rows.repositories.findMany({})).toHaveLength(0);

    // The authorization page's return names no installation: every one the
    // member reaches gets its account, and 8's is the one made above.
    const every = (await back(ctx, { state: await link(), code: "good" })).data;
    expect(every.accounts?.map((it) => it.installationId).sort()).toEqual([
      7, 8,
    ]);
    expect(every.accounts?.find((it) => it.installationId === 8)?.id).toBe(
      one.accounts?.[0].id,
    );
    expect(await githubAccounts(ctx)).toHaveLength(2);

    // An installation the member reaches nothing in is refused.
    ctx.holds["9"] = [repo(301, "acme", "ro", false)];
    await expect(
      back(ctx, { state: await link(), code: "good", installationId: 9 }),
    ).rejects.toThrow(/can push to no repository/);

    // A viewer gets no link: an account install takes account:manage.
    await createPresetRanks(ctx.alepha, ctx.project.id);
    const viewer = await CoreTestEntities.of(ctx.alepha).users.create({});
    await createTestMember(ctx.alepha, ctx.project, viewer.id, {
      rank: "viewer",
    });
    await expect(
      ctx.api.getProjectGitHubAccountInstallLink.fetch(
        { params: { projectId: ctx.project.id } },
        { user: { id: viewer.id, roles: ["user"] } },
      ),
    ).rejects.toThrow();
  });

  it("backfills one account per installation, homed where it was first connected and lent to the rest, once", async ({
    expect,
  }) => {
    const ctx = await setup();
    const third = await createTestProject(ctx.alepha, { title: "Acme third" });
    const legacy = (
      projectId: number,
      installationId: number,
      repositoryId: number,
      connectedAt: string,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.rows.repositories.create({
        id: crypto.randomUUID(),
        projectId,
        installationId,
        codeProvider: "github",
        baseUrl: "https://github.com",
        repositoryId,
        owner: "acme",
        name: `r${repositoryId}`,
        fullPath: `acme/r${repositoryId}`,
        defaultBranch: "main",
        connectedAt,
        ...extra,
      });
    // Installation 7: `other` connected first, then the project and third.
    await legacy(ctx.project.id, 7, 101, "2026-03-01T00:00:00.000Z");
    await legacy(ctx.other.id, 7, 102, "2026-01-01T00:00:00.000Z");
    await legacy(third.id, 7, 103, "2026-03-01T00:00:00.000Z");
    // Installation 8, disconnected: no account comes back for it.
    await legacy(ctx.project.id + 1000, 8, 201, "2026-01-01T00:00:00.000Z", {
      disconnectedAt: "2026-02-01T00:00:00.000Z",
      disconnectReason: "uninstalled",
    }).catch(() => undefined);

    const backfill = ctx.alepha.inject(GitHubCodeAccountBackfill);
    // Its home row, and a loan to each of the two others.
    expect(await backfill.run()).toEqual({ accounts: 1, loans: 2, rows: 3 });
    const [account] = await githubAccounts(ctx);
    expect(account).toMatchObject({
      projectId: ctx.other.id,
      name: "github-acme",
      config: { installationId: 7, accountLogin: "acme" },
    });
    const holders = (
      await ctx.rows.links.findMany({
        where: { accountId: { eq: account.id } },
      })
    )
      .map((it) => it.projectId)
      .sort((a, b) => a - b);
    expect(holders).toEqual(
      [ctx.project.id, ctx.other.id, third.id].sort((a, b) => a - b),
    );
    for (const row of await ctx.rows.repositories.findMany({})) {
      expect(row.codeAccountId).toBe(account.id);
    }
    // Run again: nothing to write.
    expect(await backfill.run()).toEqual({ accounts: 0, loans: 0, rows: 0 });
    expect(await githubAccounts(ctx)).toHaveLength(1);
  });

  it("ends two backfills running at once on one account per installation", async ({
    expect,
  }) => {
    const ctx = await setup();
    for (const [projectId, repositoryId] of [
      [ctx.project.id, 101],
      [ctx.other.id, 102],
    ]) {
      await ctx.rows.repositories.create({
        id: crypto.randomUUID(),
        projectId,
        installationId: 7,
        codeProvider: "github",
        baseUrl: "https://github.com",
        repositoryId,
        owner: "acme",
        name: `r${repositoryId}`,
        fullPath: `acme/r${repositoryId}`,
        defaultBranch: "main",
        connectedAt: "2026-03-01T00:00:00.000Z",
      });
    }
    // Two isolates' first connects: each its own backfill, at once.
    const backfill = ctx.alepha.inject(GitHubCodeAccountBackfill);
    const runs = await Promise.all([backfill.run(), backfill.run()]);
    expect(runs.reduce((sum, it) => sum + it.accounts, 0)).toBe(1);
    const accounts = await githubAccounts(ctx);
    expect(accounts).toHaveLength(1);
    for (const row of await ctx.rows.repositories.findMany({})) {
      expect(row.codeAccountId).toBe(accounts[0].id);
    }
  });

  it("mints a job's git token through the github forge, for the connected repository alone", async ({
    expect,
  }) => {
    const ctx = await setup();
    await back(ctx, {
      state: await install(ctx),
      code: "good",
      installationId: 8,
    });
    const row = await ctx.service.connectionOf(ctx.project.id);
    const forge = ctx.alepha.inject(CodeForgeRegistry).require("github");
    const token = await forge.mintGitToken({ row: row!, write: true });
    expect(token).toMatchObject({
      provider: "github",
      host: "github.com",
      username: "x-access-token",
      token: "ghs_installation_8",
      cliEnv: { GH_TOKEN: "ghs_installation_8" },
    });
    const minted = ctx.github.sent("POST", /access_tokens$/);
    expect(JSON.parse(minted.at(-1)!.body!)).toMatchObject({
      repository_ids: [201],
      permissions: { contents: "write", pull_requests: "write" },
    });
    expect(forge.pullRequestRef(12)).toBe("pull/12/head");
    const [account] = await githubAccounts(ctx);
    expect(
      (await forge.listRepositories(account)).map((it) => it.fullPath),
    ).toEqual(["acme/solo"]);
  });
});
