import { generateKeyPairSync } from "node:crypto";

import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { describe, it } from "vitest";

import { CodeRepositoryController } from "../src/api/controllers/CodeRepositoryController.ts";
import { MachineController } from "../src/api/controllers/MachineController.ts";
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
import { GitBranchRegistry } from "../src/api/services/GitBranchRegistry.ts";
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

/**
 * The App's install page for an account install (#Q4970): since #Q5298 the
 * only way the App is installed from Lore.
 */
const install = async (
  ctx: Ctx,
  projectId = ctx.project.id,
  user = ctx.owner,
) => {
  const link = await ctx.api.getProjectGitHubAccountInstallLink.fetch(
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
  const link = await ctx.api.getProjectGitHubAccountInstallLink.fetch(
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

/**
 * Installs the App as the project's account for one installation, and
 * answers the account's name.
 */
const addAccount = async (
  ctx: Ctx,
  installationId: number,
  projectId = ctx.project.id,
  user = ctx.owner,
) => {
  const result = (
    await back(
      ctx,
      {
        state: await install(ctx, projectId, user),
        code: "good",
        installationId,
      },
      user,
    )
  ).data;
  return result.accounts![0].name;
};

/**
 * Connects a repository through a code account, as the Repository card and
 * `lore repo connect` do.
 */
const connect = async (
  ctx: Ctx,
  account: string,
  repositoryId: number,
  projectId = ctx.project.id,
  user = ctx.owner,
) =>
  (
    await ctx.alepha
      .inject(CodeRepositoryController)
      .connectCodeRepository.fetch(
        { params: { projectId }, body: { account, repositoryId } },
        { user },
      )
  ).data.connection;

describe("connecting a project to its GitHub repository", () => {
  it("connects through the installation's account, and the project's URL becomes the repository's", async ({
    expect,
  }) => {
    const ctx = await setup();
    const account = await addAccount(ctx, 8);
    // Adding the account connects nothing (#Q5298).
    expect(await ctx.rows.repositories.count()).toBe(0);
    const connection = await connect(ctx, account, 201);
    expect(connection).toMatchObject({
      repositoryId: 201,
      installationId: 8,
      fullName: "acme/solo",
      defaultBranch: "main",
      connected: true,
    });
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

  it("adds an account only where the member can push on GitHub", async ({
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
    expect(await ctx.rows.accounts.count()).toBe(0);
    expect(await ctx.rows.repositories.count()).toBe(0);
  });

  it("uses the user token once and stores it nowhere", async ({ expect }) => {
    const ctx = await setup();
    const state = await install(ctx);
    await back(ctx, { state, code: "good", installationId: 7 });
    const stored = JSON.stringify([
      await ctx.rows.accounts.findMany({}),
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

  it("refuses a repository the installation does not hold, or an installation the project holds no account for", async ({
    expect,
  }) => {
    const ctx = await setup();
    // The member reaches nothing in installation 9.
    await expect(
      back(ctx, { state: await install(ctx), code: "good", installationId: 9 }),
    ).rejects.toThrow(/can push to no repository/);

    // No account for installation 7: nothing connects through it.
    await expect(
      ctx.service.connect(ctx.project.id, ctx.owner, {
        installationId: 7,
        repositoryId: 101,
      }),
    ).rejects.toThrow(/holds no GitHub account for that installation/);

    // An account of installation 8 does not reach 7's repositories.
    const account = await addAccount(ctx, 8);
    await expect(connect(ctx, account, 101)).rejects.toThrow();
    expect(await ctx.rows.repositories.count()).toBe(0);
  });

  it("keeps nothing for a request an organization owner must approve", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await install(ctx);
    const result = (await back(ctx, { state, setupAction: "request" })).data;
    expect(result.outcome).toBe("requested");
    expect(await ctx.rows.accounts.count()).toBe(0);
    expect(await ctx.rows.repositories.count()).toBe(0);
  });

  it("refuses a repository already connected to another project, saying why", async ({
    expect,
  }) => {
    const ctx = await setup();
    await connect(ctx, await addAccount(ctx, 8), 201);
    const theirs = await addAccount(ctx, 8, ctx.other.id, ctx.otherOwner);
    await expect(
      connect(ctx, theirs, 201, ctx.other.id, ctx.otherOwner),
    ).rejects.toThrow(
      /acme\/solo is already connected to another Lore project/,
    );

    // Disconnected there, it can move.
    await ctx.api.disconnectProjectGitHub.fetch(
      { params: { projectId: ctx.project.id } },
      { user: ctx.owner },
    );
    const moved = await connect(ctx, theirs, 201, ctx.other.id, ctx.otherOwner);
    expect(moved.connected).toBe(true);
    expect(await ctx.rows.repositories.count()).toBe(1);
  });
});

describe("adding the account where the App is already installed", () => {
  it("says a cancelled authorization was cancelled, and keeps nothing", async ({
    expect,
  }) => {
    const ctx = await setup();
    const state = await authorize(ctx);
    // GitHub's return after Cancel: the state and an error, no code.
    await expect(back(ctx, { state })).rejects.toThrow(
      /sent no authorization code/,
    );
    expect(await ctx.rows.accounts.count()).toBe(0);
    await expect(back(ctx, { state, code: "good" })).rejects.toThrow(
      /expired or was already used/,
    );
  });

  it("uses the user token once and stores it nowhere", async ({ expect }) => {
    const ctx = await setup();
    await back(ctx, { state: await authorize(ctx), code: "good" });
    const stored = JSON.stringify([
      await ctx.rows.accounts.findMany({}),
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
    await connect(ctx, await addAccount(ctx, 8), 201);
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
    expect(row.fullPath).toBe("acme-labs/solo2");
    expect(row.formerNames).toEqual(["acme/solo"]);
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
    const connection = await connect(ctx, await addAccount(ctx, 7), 101);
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
    expect(await addAccount(ctx, 7)).toBe(account.name);
    await connect(ctx, account.name, 102);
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
    await connect(ctx, await addAccount(ctx, 7), 101);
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

    await addAccount(ctx, 8);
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

  it("connects only through a github account the project holds, its own or lent", async ({
    expect,
  }) => {
    const ctx = await setup();
    await connect(ctx, await addAccount(ctx, 7), 101);
    const [account] = await githubAccounts(ctx);
    const borrow = () =>
      ctx.service.connect(ctx.other.id, ctx.otherOwner, {
        installationId: 7,
        repositoryId: 102,
      });
    await expect(borrow()).rejects.toThrow(/holds no GitHub account/);

    // Lent by a member of both projects: the borrower connects with it.
    await createTestMember(ctx.alepha, ctx.other, ctx.owner.id, {
      rank: "owner",
    });
    await ctx.alepha
      .inject(AccountService)
      .lend(ctx.project.id, account.id, ctx.other.id, ctx.owner);
    const connection = await borrow();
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
    await connect(ctx, await addAccount(ctx, 8), 201);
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
      permissions: {
        contents: "write",
        workflows: "write",
        pull_requests: "write",
      },
    });
    const [account] = await githubAccounts(ctx);
    expect(
      (await forge.listRepositories(account)).map((it) => it.fullPath),
    ).toEqual(["acme/solo"]);
  });

  it("fetches installationToken and botIdentity concurrently in mintGitToken (#Q5431)", async ({
    expect,
  }) => {
    const ctx = await setup();
    await connect(ctx, await addAccount(ctx, 8), 201);
    const row = await ctx.service.connectionOf(ctx.project.id);
    const forge = ctx.alepha.inject(CodeForgeRegistry).require("github");

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markTokenStarted!: () => void;
    const tokenStarted = new Promise<void>((resolve) => {
      markTokenStarted = resolve;
    });
    let markBotStarted!: () => void;
    const botStarted = new Promise<void>((resolve) => {
      markBotStarted = resolve;
    });
    let inFlight = 0;
    let peakInFlight = 0;

    const originalSend = ctx.github.send.bind(ctx.github);
    ctx.github.send = async (request) => {
      const pathname = decodeURIComponent(new URL(request.url).pathname);
      if (
        (request.method === "POST" && pathname.endsWith("access_tokens")) ||
        (request.method === "GET" && pathname === "/app")
      ) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        if (pathname === "/app") markBotStarted();
        else markTokenStarted();
        try {
          await gate;
          return await originalSend(request);
        } finally {
          inFlight -= 1;
        }
      }
      return await originalSend(request);
    };

    const pending = forge.mintGitToken({ row: row!, write: true });
    // Both outbound requests must enter `send` before either is allowed to
    // return; sequential execution would stall here.
    await Promise.all([tokenStarted, botStarted]);
    expect(peakInFlight).toBe(2);
    release();

    const token = await pending;
    expect(token.token).toBe("ghs_installation_8");
    expect(token.botName).toBe("lore-acme[bot]");
  });

  it("reads a branch's unmerged commits through the connected repository, and cannot say when GitHub does not answer (#Q6062)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const branches = ctx.alepha.inject(GitBranchRegistry);
    const branch = "b/1a2b3c4d";
    expect(
      await branches.unmergedCommits(ctx.project.id, branch),
    ).toBeUndefined();

    await connect(ctx, await addAccount(ctx, 8), 201);
    const sha = "a".repeat(40);
    ctx.github.on("GET", /compare\/main\.\.\.b\/1a2b3c4d$/, {
      json: {
        ahead_by: 1,
        behind_by: 0,
        commits: [{ sha, commit: { message: "fix: one (#Q1)" } }],
      },
    });
    expect(await branches.hasUnmergedBranch(ctx.project.id, branch)).toBe(true);
    expect(await branches.unmergedCommits(ctx.project.id, branch)).toEqual([
      { sha, message: "fix: one (#Q1)" },
    ]);
    expect(
      await branches.unmergedCommits(ctx.project.id, "b/ffffffff"),
    ).toBeUndefined();

    // The other way round, where a landed copy is found (#Q6468).
    expect(
      await branches.defaultCommitsSince(ctx.project.id, branch),
    ).toBeUndefined();
    ctx.github.on("GET", /compare\/b\/1a2b3c4d\.\.\.main$/, {
      json: {
        ahead_by: 1,
        behind_by: 1,
        commits: [
          { sha: "b".repeat(40), commit: { message: "fix: one (#Q1)" } },
        ],
      },
    });
    expect(await branches.defaultCommitsSince(ctx.project.id, branch)).toEqual([
      { sha: "b".repeat(40), message: "fix: one (#Q1)" },
    ]);
  });

  it("tells a branch GitHub has from a deleted one, and never reads a failed call as deleted (#Q6193)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const branches = ctx.alepha.inject(GitBranchRegistry);
    expect(await branches.holdsBranch(ctx.project.id, "e/1")).toBeUndefined();

    await connect(ctx, await addAccount(ctx, 8), 201);
    ctx.github.on("GET", /branches\/e\/1$/, {
      json: { commit: { sha: "a".repeat(40) } },
    });
    ctx.github.on("GET", /branches\/e\/2$/, { status: 404, json: {} });
    ctx.github.on("GET", /branches\/e\/3$/, { status: 500, json: {} });
    expect(await branches.holdsBranch(ctx.project.id, "e/1")).toBe(true);
    expect(await branches.holdsBranch(ctx.project.id, "e/2")).toBe(false);
    expect(await branches.holdsBranch(ctx.project.id, "e/3")).toBeUndefined();
  });

  it("reads where GitHub's default branch and the branches asked about point, and never guesses on a failed call (#Q6824)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const branches = ctx.alepha.inject(GitBranchRegistry);
    expect(await branches.tips(ctx.project.id, ["e/1"])).toBe("none");

    await connect(ctx, await addAccount(ctx, 8), 201);
    ctx.github.on("GET", /branches\/main$/, {
      json: { commit: { sha: "a".repeat(40) } },
    });
    ctx.github.on("GET", /branches\/e\/1$/, {
      json: { commit: { sha: "b".repeat(40) } },
    });
    ctx.github.on("GET", /branches\/e\/2$/, { status: 404, json: {} });
    ctx.github.on("GET", /branches\/e\/3$/, { status: 500, json: {} });
    expect(await branches.tips(ctx.project.id, ["e/1", "e/2"])).toEqual({
      base: "a".repeat(40),
      heads: { "e/1": "b".repeat(40) },
    });
    expect(await branches.tips(ctx.project.id, ["e/1", "e/3"])).toBeUndefined();
  });

  it("tells a branch or a commit GitHub does not have from a comparison that failed, tried twice (#Q6371)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const branches = ctx.alepha.inject(GitBranchRegistry);
    await connect(ctx, await addAccount(ctx, 8), 201);
    const compared = (branch: string) =>
      ctx.github.requests.filter((it) =>
        it.url.endsWith(`/compare/main...${encodeURIComponent(branch)}`),
      ).length;
    const answers = async (ref: string) => [
      await branches.hasUnmergedBranch(ctx.project.id, ref),
      await branches.hasUnmergedCommit(ctx.project.id, ref),
    ];

    ctx.github.on("GET", /compare\/main\.\.\.q(\/|%2F)1$/, {
      status: 404,
      json: {},
    });
    ctx.github.on("GET", /branches\/main$/, {
      json: { commit: { sha: "a".repeat(40) } },
    });
    expect(await answers("q/1")).toEqual([false, false]);
    expect(compared("q/1")).toBe(2);

    // The repository itself is out of reach: its 404 is not the branch's.
    ctx.github.on("GET", /branches\/main$/, { status: 404, json: {} });
    expect(await answers("q/1")).toEqual([undefined, undefined]);
    ctx.github.on("GET", /branches\/main$/, {
      json: { commit: { sha: "a".repeat(40) } },
    });

    ctx.github.on("GET", /compare\/main\.\.\.q(\/|%2F)2$/, {
      status: 502,
      json: {},
    });
    expect(await answers("q/2")).toEqual([undefined, undefined]);
    expect(compared("q/2")).toBe(4);
    expect(
      await branches.unmergedCommits(ctx.project.id, "q/2"),
    ).toBeUndefined();

    // A rate limit is no answer either, and is not asked again.
    ctx.github.on("GET", /compare\/main\.\.\.q(\/|%2F)3$/, {
      status: 429,
      json: {},
    });
    expect(await answers("q/3")).toEqual([undefined, undefined]);
    expect(compared("q/3")).toBe(2);
  });

  it("declares reasoned request.slow-action overrides on MachineController.machineJob and machineGitToken (#Q5431)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const controller = ctx.alepha.inject(MachineController);

    const jobRule =
      controller.machineJob.options.rules?.["request.slow-action"];
    expect(jobRule?.limit).toBe(5_000);
    expect(jobRule?.reason).toBeTruthy();

    const tokenRule =
      controller.machineGitToken.options.rules?.["request.slow-action"];
    expect(tokenRule?.limit).toBe(5_000);
    expect(tokenRule?.reason).toBeTruthy();
  });
});
