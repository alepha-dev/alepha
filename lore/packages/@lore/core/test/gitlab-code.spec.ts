import {
  Alepha,
  AlephaError,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
} from "alepha";
import { AlephaApiJobs } from "alepha/api/jobs";
import { AlephaApiUsers } from "alepha/api/users";
import { WebhookAddressResolver } from "alepha/api/webhooks";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, NodeHttpServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { CodeRepositoryController } from "../src/api/controllers/CodeRepositoryController.ts";
import { codeDeliveries } from "../src/api/entities/codeDeliveries.ts";
import { projectRepositories } from "../src/api/entities/projectRepositories.ts";
import { projects } from "../src/api/entities/projects.ts";
import { pullRequests } from "../src/api/entities/pullRequests.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { GitLabDeliveryJobs } from "../src/api/jobs/GitLabDeliveryJobs.ts";
import { AccountService } from "../src/api/services/AccountService.ts";
import { CodeForgeRegistry } from "../src/api/services/CodeForgeRegistry.ts";
import type {
  GitHubHttpRequest,
  GitHubHttpResponse,
} from "../src/api/services/GitHubTransport.ts";
import { GitLabAddressPolicy } from "../src/api/services/GitLabAddressPolicy.ts";
import { GitLabClient } from "../src/api/services/GitLabClient.ts";
import { GitLabCodeAccounts } from "../src/api/services/GitLabCodeAccounts.ts";
import { GitLabCodeForgeProvider } from "../src/api/services/GitLabCodeForgeProvider.ts";
import { GitLabDeliveryService } from "../src/api/services/GitLabDeliveryService.ts";
import { GitLabTransport } from "../src/api/services/GitLabTransport.ts";
import { ProjectRepositoryService } from "../src/api/services/ProjectRepositoryService.ts";
import {
  type PushChange,
  PullRequestStateService,
} from "../src/api/services/PullRequestStateService.ts";
import {
  CoreTestEntities,
  createTestMember,
  createTestProject,
} from "../src/testing/entities.ts";
import { MemoryGitLabTransport } from "../src/testing/MemoryGitLabTransport.ts";

class Rows {
  repositories = $repository(projectRepositories);
  pullRequests = $repository(pullRequests);
  deliveries = $repository(codeDeliveries);
  projects = $repository(projects);
}

const TOKEN = "glpat-acme-project-token-0001";
const SELF_HOSTED = "https://git.acme.example/gitlab";

/**
 * A GitLab project as the API answers it, the caller a Developer or above
 * unless said otherwise.
 */
const project = (
  id: number,
  fullPath: string,
  host = "https://gitlab.com",
  access = 40,
) => ({
  id,
  path: fullPath.split("/").at(-1),
  path_with_namespace: fullPath,
  namespace: { full_path: fullPath.split("/").slice(0, -1).join("/") },
  default_branch: "main",
  visibility: "private",
  web_url: `${host}/${fullPath}`,
  permissions: { project_access: { access_level: access } },
});

/**
 * DNS for the spec, so it never asks the network: a name answers what
 * `answers` holds for it, a public address otherwise.
 */
class SpecResolver extends WebhookAddressResolver {
  public answers = new Map<string, string[]>();
  /**
   * Names that answer a public address once, then a private one: a
   * rebinding name (#Q5222).
   */
  public rebinding = new Set<string>();
  public asked: string[] = [];
  public override async resolve(host: string): Promise<string[]> {
    const before = this.asked.filter((it) => it === host).length;
    this.asked.push(host);
    if (this.rebinding.has(host)) {
      return before === 0 ? ["93.184.216.34"] : ["127.0.0.1"];
    }
    return this.answers.get(host) ?? ["93.184.216.34"];
  }
}

/**
 * The real transport, its pinned connection recorded rather than made
 * (#Q5222), and reachable for the spec that makes one.
 */
class PinnedSpecTransport extends GitLabTransport {
  public connected: Array<{ url: string; addresses: string[] }> = [];
  protected override async pinned(
    request: GitHubHttpRequest,
    addresses: string[],
  ): Promise<GitHubHttpResponse> {
    this.connected.push({ url: request.url, addresses });
    return { status: 200, headers: {}, body: "{}" };
  }
  /**
   * The real pinned connection.
   */
  public pin(
    request: GitHubHttpRequest,
    addresses: string[],
  ): Promise<GitHubHttpResponse> {
    return super.pinned(request, addresses);
  }
}

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-gitlab-code-spec",
      PUBLIC_URL: "https://lore.example.app",
    },
  });
  alepha.with({ provide: GitLabTransport, use: MemoryGitLabTransport });
  alepha.with({ provide: WebhookAddressResolver, use: SpecResolver });
  alepha.with(PinnedSpecTransport);
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LoreCoreApi);
  alepha.inject(CoreTestEntities);
  const rows = alepha.inject(Rows);
  await alepha.start();

  const gitlab = alepha.inject(MemoryGitLabTransport);
  const host = (base: string) => new URL(base).host;
  for (const base of ["https://gitlab.com", SELF_HOSTED]) {
    const h = host(base).replace(/\./g, "\\.");
    gitlab.on("GET", new RegExp(`^${h}/user$`), {
      json: { id: 900, username: "project_9_bot" },
    });
    gitlab.on("GET", new RegExp(`^${h}/personal_access_tokens/self$`), {
      json: {
        name: "lore",
        scopes: ["api"],
        active: true,
        revoked: false,
        expires_at: "2099-06-30",
      },
    });
    gitlab.on("POST", new RegExp(`^${h}/projects/(\\d+)/hooks$`), {
      status: 201,
      json: { id: 77 },
    });
  }
  const reachable = [
    project(101, "acme/dept/team/app"),
    project(102, "acme/readonly", "https://gitlab.com", 20),
  ];
  gitlab.on("GET", /^gitlab\.com\/projects$/, { json: reachable });
  // A full path arrives encoded (`acme%2Fdept%2Fteam%2Fapp`): the memory
  // transport matches it decoded.
  gitlab.on("GET", /^gitlab\.com\/projects\/(.+)$/, (request, m) => {
    if (
      !/\/projects\/(\d+|[^/]+%2F[^/]+)$/.test(new URL(request.url).pathname)
    ) {
      return { status: 404, json: { message: "404" } };
    }
    const found = reachable.find(
      (it) => String(it.id) === m[1] || it.path_with_namespace === m[1],
    );
    return found ? { json: found } : { status: 404, json: { message: "404" } };
  });
  gitlab.on("GET", /^git\.acme\.example\/projects\/([^/]+)$/, (_r, m) => ({
    json: project(Number(m[1]) || 55, "platform/app", SELF_HOSTED),
  }));
  // Members: 900 (the bot) and 901 (a developer) may push, 902 reports.
  gitlab.on(
    "GET",
    /^gitlab\.com\/projects\/101\/members\/all\/(\d+)$/,
    (_r, m) =>
      m[1] === "902"
        ? { json: { access_level: 20 } }
        : m[1] === "903"
          ? { status: 404, json: { message: "404" } }
          : { json: { access_level: 30 } },
  );

  const home = await createTestProject(alepha, { title: "Acme web" });
  const other = await createTestProject(alepha, { title: "Acme other" });
  const owner = { id: home.createdBy!, roles: ["user"] };
  const otherOwner = { id: other.createdBy!, roles: ["user"] };
  const accounts = alepha.inject(AccountService);
  const api = alepha.inject(CodeRepositoryController);
  const url = (hookId: string) =>
    `${alepha.inject(NodeHttpServerProvider).hostname}/api/code/webhooks/gitlab/${hookId}`;
  return {
    alepha,
    rows,
    gitlab,
    home,
    other,
    owner,
    otherOwner,
    accounts,
    api,
    url,
    forge: alepha.inject(CodeForgeRegistry).require("gitlab"),
    dns: alepha.inject(SpecResolver),
    addresses: alepha.inject(GitLabAddressPolicy),
    deliveries: alepha.inject(GitLabDeliveryService),
    states: alepha.inject(PullRequestStateService),
    repositories: alepha.inject(ProjectRepositoryService),
  };
};

type Ctx = Awaited<ReturnType<typeof setup>>;

const addAccount = async (
  ctx: Ctx,
  name = "gitlab-acme",
  config: Record<string, unknown> = {},
  projectId = ctx.home.id,
  user = ctx.owner,
) =>
  await ctx.accounts.create(
    projectId,
    {
      name,
      provider: "gitlab",
      config: { tokenScope: "project", ...config },
      secret: TOKEN,
    },
    user,
  );

const connect = async (
  ctx: Ctx,
  body: { account: string; repositoryId?: number; fullPath?: string },
  projectId = ctx.home.id,
  user = ctx.owner,
) =>
  (
    await ctx.api.connectCodeRepository.fetch(
      { params: { projectId }, body },
      { user },
    )
  ).data;

const post = (
  ctx: Ctx,
  hookId: string,
  input: { event: string; body: unknown; token?: string; uuid?: string },
) =>
  fetch(ctx.url(hookId), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gitlab-event": input.event,
      ...(input.token ? { "x-gitlab-token": input.token } : {}),
      ...(input.uuid ? { "x-gitlab-event-uuid": input.uuid } : {}),
    },
    body: JSON.stringify(input.body),
  });

const settled = async (ctx: Ctx) => {
  for (let i = 0; i < 300; i++) {
    const rows = await ctx.rows.deliveries.findMany({});
    if (
      rows.every((it) => it.status !== "pending" && it.status !== "handling")
    ) {
      return rows;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return await ctx.rows.deliveries.findMany({});
};

const mergeRequest = (attrs: Record<string, unknown> = {}, actor = 901) => ({
  object_kind: "merge_request",
  user: { id: actor, username: actor === 901 ? "dev" : "someone" },
  object_attributes: {
    id: 55_001,
    iid: 7,
    title: "Fix the login #Q12",
    description: "Closes the login bug",
    state: "opened",
    action: "open",
    source_branch: "lore/q12",
    target_branch: "main",
    source_project_id: 101,
    target_project_id: 101,
    author_id: 901,
    url: "https://gitlab.com/acme/dept/team/app/-/merge_requests/7",
    last_commit: { id: "a".repeat(40) },
    updated_at: "2026-12-15 10:00:00 UTC",
    ...attrs,
  },
});

describe("gitlab code accounts", () => {
  it("verifies a token's scopes and expiry, on gitlab.com and self-hosted", async ({
    expect,
  }) => {
    const ctx = await setup();
    const account = await addAccount(ctx);
    const stored = await ctx.accounts.get(account.id);
    expect(stored).toMatchObject({
      provider: "gitlab",
      capabilities: ["code"],
      status: "active",
      expiresAt: "2099-06-30T00:00:00.000Z",
      config: {
        baseUrl: "https://gitlab.com",
        tokenScope: "project",
        username: "project_9_bot",
        scopes: ["api"],
      },
    });
    expect(stored.secret).not.toContain(TOKEN);
    const sent = ctx.gitlab.sent("GET", /^gitlab\.com\/user$/)[0];
    expect(sent.headers?.["private-token"]).toBe(TOKEN);

    // A GitLab before 15.5 answers 404 for the token's own page.
    ctx.gitlab.on("GET", /^git\.acme\.example\/personal_access_tokens\/self$/, {
      status: 404,
      json: { message: "404 Not Found" },
    });
    const old = await addAccount(ctx, "gitlab-onprem", {
      baseUrl: `${SELF_HOSTED}/`,
    });
    const onprem = await ctx.accounts.get(old.id);
    expect(onprem.config.baseUrl).toBe(SELF_HOSTED);
    expect(onprem.status).toBe("active");
    expect(onprem.statusMessage).toBe(GitLabCodeAccounts.UNVERIFIED);
  });

  it("refuses an address that is not https, and says when the scopes fall short", async ({
    expect,
  }) => {
    const ctx = await setup();
    await expect(
      addAccount(ctx, "plain", { baseUrl: "http://gitlab.example.com" }),
    ).rejects.toThrow(/over https/);
    await expect(
      addAccount(ctx, "creds", { baseUrl: "https://u:p@gitlab.example.com" }),
    ).rejects.toThrow(/no credentials/);
    ctx.gitlab.on("GET", /^gitlab\.com\/personal_access_tokens\/self$/, {
      json: { scopes: ["read_api"], active: true },
    });
    const weak = await ctx.accounts.get((await addAccount(ctx, "weak")).id);
    expect(weak.status).toBe("invalid");
    expect(weak.statusMessage).toMatch(/lack api/);
    // Git over https alone cannot list projects, read members or write
    // hooks: the two repository scopes are refused too.
    ctx.gitlab.on("GET", /^gitlab\.com\/personal_access_tokens\/self$/, {
      json: { scopes: ["read_repository", "write_repository"], active: true },
    });
    const git = await ctx.accounts.get((await addAccount(ctx, "git")).id);
    expect(git.status).toBe("invalid");
  });

  it("never moves an account to another address, which would send it the token", async ({
    expect,
  }) => {
    const ctx = await setup();
    await addAccount(ctx);
    await expect(
      ctx.accounts.update(
        ctx.home.id,
        "gitlab-acme",
        { config: { baseUrl: "https://attacker.example.com" } },
        ctx.owner,
      ),
    ).rejects.toThrow(/baseUrl never changes/);
    expect(ctx.gitlab.sent("GET", /^attacker\.example\.com/)).toHaveLength(0);
  });
});

describe("gitlab addresses (#Q5180)", () => {
  it("refuses a loopback, private or link-local address, written or resolved, before sending it anything", async ({
    expect,
  }) => {
    const ctx = await setup();
    ctx.dns.answers.set("git.corp.example", ["10.1.2.3"]);
    for (const baseUrl of [
      "https://127.0.0.1",
      "https://10.0.0.5",
      "https://192.168.1.10:8443",
      "https://169.254.169.254",
      "https://[::1]",
      "https://[fd00::5]",
      "https://localhost",
      "https://gitlab",
    ]) {
      await expect(
        addAccount(ctx, `a${baseUrl.length}`, { baseUrl }),
      ).rejects.toThrow(/is a loopback, private or link-local address/);
    }
    await expect(
      addAccount(ctx, "corp", { baseUrl: "https://git.corp.example" }),
    ).rejects.toThrow(
      /git\.corp\.example resolves to a loopback, private or link-local address/,
    );
    expect(
      ctx.gitlab.sent(
        "GET",
        /^(127|10|192|169|\[|localhost|gitlab\/|git\.corp)/,
      ),
    ).toHaveLength(0);

    // Before every request too: the transport refuses a private address
    // whatever called it, before any fetch.
    await expect(
      GitLabTransport.prototype.send.call(ctx.gitlab, {
        method: "GET",
        url: "https://127.0.0.1/api/v4/user",
        headers: {},
      }),
    ).rejects.toThrow(/127\.0\.0\.1 is a loopback/);
  });

  it("connects to the address its check approved: a name answering public then private is refused at the request, never reached (#Q5222)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const transport = ctx.alepha.inject(PinnedSpecTransport);
    ctx.dns.rebinding.add("git.rebind.example");
    const request = {
      method: "GET",
      url: "https://git.rebind.example/api/v4/user",
      headers: { "private-token": TOKEN },
    };
    expect((await transport.send(request)).status).toBe(200);
    // One lookup, the check's: the request went to what it approved.
    expect(transport.connected).toEqual([
      { url: request.url, addresses: ["93.184.216.34"] },
    ]);
    expect(ctx.dns.asked.filter((it) => it === "git.rebind.example")).toEqual([
      "git.rebind.example",
    ]);
    // The name now answers a private address: refused before connecting.
    await expect(transport.send(request)).rejects.toThrow(
      /git\.rebind\.example resolves to a loopback/,
    );
    expect(transport.connected).toHaveLength(1);
  });

  it("sends a pinned request to the approved address, with the name's Host header (#Q5222)", async ({
    expect,
  }) => {
    const ctx = await setup();
    const transport = ctx.alepha.inject(PinnedSpecTransport);
    const { createServer } = await import("node:http");
    const seen: Array<{
      host?: string;
      method?: string;
      length?: string;
      body: string;
    }> = [];
    const server = createServer((incoming, outgoing) => {
      let body = "";
      incoming.on("data", (chunk) => {
        body += chunk;
      });
      incoming.on("end", () => {
        seen.push({
          host: incoming.headers.host,
          method: incoming.method,
          length: incoming.headers["content-length"],
          body,
        });
        outgoing.writeHead(201, {
          "content-type": "application/json",
          "x-total": "3",
        });
        outgoing.end('{"id":7}');
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const port = (server.address() as { port: number }).port;
      // A name nothing resolves: only the pinned address can reach the server.
      const response = await transport.pin(
        {
          method: "POST",
          url: `http://gitlab.pinned.invalid:${port}/api/v4/projects`,
          headers: { "content-type": "application/json" },
          body: '{"name":"web"}',
        },
        ["127.0.0.1"],
      );
      expect(response).toEqual({
        status: 201,
        headers: expect.objectContaining({ "x-total": "3" }),
        body: '{"id":7}',
      });
      expect(seen).toEqual([
        {
          host: `gitlab.pinned.invalid:${port}`,
          method: "POST",
          length: "14",
          body: '{"name":"web"}',
        },
      ]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("marks an account invalid when its name resolves to a private address since it was saved", async ({
    expect,
  }) => {
    const ctx = await setup();
    const account = await addAccount(ctx, "onprem", { baseUrl: SELF_HOSTED });
    expect((await ctx.accounts.get(account.id)).status).toBe("active");
    ctx.dns.answers.set("git.acme.example", ["10.0.0.9"]);
    await ctx.accounts.reverify(await ctx.accounts.get(account.id));
    const stored = await ctx.accounts.get(account.id);
    expect(stored.status).toBe("invalid");
    expect(stored.statusMessage).toMatch(/resolves to a loopback/);
  });

  it("allows private addresses on an instance that turns it on", async ({
    expect,
  }) => {
    const ctx = await setup();
    ctx.dns.answers.set("git.acme.example", ["10.0.0.9"]);
    await ctx.addresses.network.set({ allowPrivateAddresses: true });
    const account = await addAccount(ctx, "onprem", { baseUrl: SELF_HOSTED });
    expect((await ctx.accounts.get(account.id)).status).toBe("active");
  });

  it("says which call failed in Lore's words, never the text GitLab answered", async ({
    expect,
  }) => {
    const ctx = await setup();
    ctx.gitlab.on("GET", /^gitlab\.com\/version$/, {
      status: 500,
      json: { message: "db at 10.0.0.7:5432 refused: password for admin" },
    });
    const error = await ctx.alepha
      .inject(GitLabClient)
      .request("https://gitlab.com", TOKEN, "GET", "/version")
      .catch((it: Error) => it);
    expect((error as Error).message).toBe(
      "GitLab answered 500 to GET /version",
    );
  });
});

describe("gitlab repositories", () => {
  it("connects a subgroup project, writes the webhook and keeps only its hash", async ({
    expect,
  }) => {
    const ctx = await setup();
    const account = await addAccount(ctx);
    const listed = (
      await ctx.api.listCodeRepositories.fetch(
        {
          params: { projectId: ctx.home.id },
          query: { account: "gitlab-acme" },
        },
        { user: ctx.owner },
      )
    ).data;
    // Only what the token can push to.
    expect(listed.map((it) => it.fullPath)).toEqual(["acme/dept/team/app"]);

    const result = await connect(ctx, {
      account: "gitlab-acme",
      fullPath: "acme/dept/team/app",
    });
    expect(result.connection).toMatchObject({
      codeProvider: "gitlab",
      baseUrl: "https://gitlab.com",
      codeAccountId: account.id,
      repositoryId: 101,
      fullPath: "acme/dept/team/app",
      owner: "acme/dept/team",
      name: "app",
      url: "https://gitlab.com/acme/dept/team/app",
      connected: true,
    });
    expect(result.connection.installationId).toBeUndefined();
    expect(result.webhook!.installed).toBe(true);
    expect(result.webhook!.secret).toBeUndefined();
    const [row] = await ctx.rows.repositories.findMany({});
    expect(result.webhook!.url).toBe(
      `https://lore.example.app/api/code/webhooks/gitlab/${row.hookId}`,
    );
    const hook = JSON.parse(
      ctx.gitlab.sent("POST", /^gitlab\.com\/projects\/101\/hooks$/)[0].body!,
    );
    expect(hook).toMatchObject({
      url: result.webhook!.url,
      push_events: true,
      merge_requests_events: true,
    });
    expect(row.webhookSecretHash).toBe(
      await GitLabCodeForgeProvider.hash(hook.token),
    );
    expect(JSON.stringify(row)).not.toContain(hook.token);
    const [stored] = await ctx.rows.projects.findMany({
      where: { id: { eq: ctx.home.id } },
    });
    expect(stored).toMatchObject({
      repositoryUrl: "https://gitlab.com/acme/dept/team/app",
      repositoryProvider: "gitlab",
    });

    // A project the token cannot push to is refused.
    await expect(
      connect(ctx, { account: "gitlab-acme", repositoryId: 102 }),
    ).rejects.toThrow(/cannot push/);
  });

  it("hands back the webhook secret once when the token may not write hooks", async ({
    expect,
  }) => {
    const ctx = await setup();
    await addAccount(ctx);
    ctx.gitlab.on("POST", /^gitlab\.com\/projects\/101\/hooks$/, {
      status: 403,
      json: { message: "403 Forbidden" },
    });
    const result = await connect(ctx, {
      account: "gitlab-acme",
      repositoryId: 101,
    });
    expect(result.webhook!.installed).toBe(false);
    expect(result.webhook!.secret).toMatch(/^[0-9a-f]{64}$/);
    const [row] = await ctx.rows.repositories.findMany({});
    expect(row.webhookSecretHash).toBe(
      await GitLabCodeForgeProvider.hash(result.webhook!.secret!),
    );
  });

  it("keeps a GitLab project apart from a GitHub repository of the same id, and a repository to one project", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.rows.repositories.create({
      id: crypto.randomUUID(),
      projectId: ctx.other.id,
      installationId: 7,
      repositoryId: 101,
      owner: "acme",
      name: "web",
      fullPath: "acme/web",
      defaultBranch: "main",
      connectedAt: "2026-11-28T10:00:00.000Z",
    });
    await addAccount(ctx);
    await connect(ctx, { account: "gitlab-acme", repositoryId: 101 });
    const rows = await ctx.rows.repositories.findMany({
      where: { disconnectedAt: { isNull: true } },
    });
    expect(rows.map((it) => it.codeProvider).sort()).toEqual([
      "github",
      "gitlab",
    ]);

    // The same GitLab project, from another project: refused.
    await createTestMember(ctx.alepha, ctx.other, ctx.owner.id, {
      rank: "owner",
    });
    await ctx.accounts.lend(
      ctx.home.id,
      "gitlab-acme",
      ctx.other.id,
      ctx.owner,
    );
    await expect(
      connect(
        ctx,
        { account: "gitlab-acme", repositoryId: 101 },
        ctx.other.id,
        ctx.otherOwner,
      ),
    ).rejects.toThrow(/already connected to another Lore project/);
  });

  it("connects a borrower through a lent account, and gives its jobs the account's token for that host alone", async ({
    expect,
  }) => {
    const ctx = await setup();
    await addAccount(ctx, "gitlab-onprem", { baseUrl: SELF_HOSTED });
    await createTestMember(ctx.alepha, ctx.other, ctx.owner.id, {
      rank: "owner",
    });
    // Not lent yet: the borrower holds no such account.
    await expect(
      connect(
        ctx,
        { account: "gitlab-onprem", repositoryId: 55 },
        ctx.other.id,
        ctx.otherOwner,
      ),
    ).rejects.toThrow(/No account "gitlab-onprem"/);
    await ctx.accounts.lend(
      ctx.home.id,
      "gitlab-onprem",
      ctx.other.id,
      ctx.owner,
    );
    const result = await connect(
      ctx,
      { account: "gitlab-onprem", repositoryId: 55 },
      ctx.other.id,
      ctx.otherOwner,
    );
    expect(result.connection).toMatchObject({
      baseUrl: SELF_HOSTED,
      fullPath: "platform/app",
    });
    const row = await ctx.repositories.connectionOf(ctx.other.id);
    const token = await ctx.forge.mintGitToken({ row: row!, write: true });
    expect(token).toMatchObject({
      provider: "gitlab",
      host: "git.acme.example",
      username: "oauth2",
      token: TOKEN,
      botName: "project_9_bot",
      botEmail: "project_9_bot@noreply.git.acme.example",
      cliEnv: { GITLAB_TOKEN: TOKEN, GITLAB_HOST: SELF_HOSTED },
    });
    // Renewed within the hour, so a revoked or unlent account stops there.
    expect(
      Date.parse(token.expiresAt!) -
        ctx.alepha.inject(DateTimeProvider).nowMillis(),
    ).toBeLessThanOrEqual(3_600_000 + 5_000);
    expect(ctx.forge.pullRequestRef(7)).toBe("merge-requests/7/head");

    // Workflows and the lander stay GitHub's.
    expect(() => ctx.repositories.installationOf(row!, "Workflows")).toThrow(
      /Workflows is not supported for GitLab yet/,
    );

    // Revoked at home: the borrower's connection ends, saying why.
    await ctx.accounts.revoke(ctx.home.id, "gitlab-onprem", ctx.owner);
    const after = await ctx.repositories.latestOf(ctx.other.id);
    expect(after).toMatchObject({ disconnectReason: "revoked" });
  });

  it("removes Lore's webhook from GitLab when the project disconnects", async ({
    expect,
  }) => {
    const ctx = await setup();
    await addAccount(ctx);
    const { webhook } = await connect(ctx, {
      account: "gitlab-acme",
      repositoryId: 101,
    });
    ctx.gitlab.on("GET", /^gitlab\.com\/projects\/101\/hooks$/, {
      json: [
        { id: 76, url: "https://ci.example.com/hook" },
        { id: 77, url: webhook!.url },
      ],
    });
    ctx.gitlab.on("DELETE", /^gitlab\.com\/projects\/101\/hooks\/77$/, {
      status: 204,
    });
    await ctx.repositories.disconnect(ctx.home.id, ctx.owner);
    for (let i = 0; i < 100; i++) {
      if (ctx.gitlab.sent("DELETE", /hooks\/\d+$/).length) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(
      ctx.gitlab
        .sent("DELETE", /hooks\/\d+$/)
        .map((it) => new URL(it.url).pathname),
    ).toEqual(["/api/v4/projects/101/hooks/77"]);
  });

  it("removes the old webhook when the project connects again", async ({
    expect,
  }) => {
    const ctx = await setup();
    await addAccount(ctx);
    const first = await connect(ctx, {
      account: "gitlab-acme",
      repositoryId: 101,
    });
    ctx.gitlab.on("GET", /^gitlab\.com\/projects\/101\/hooks$/, {
      json: [{ id: 77, url: first.webhook!.url }],
    });
    ctx.gitlab.on("DELETE", /^gitlab\.com\/projects\/101\/hooks\/77$/, {
      status: 204,
    });
    const second = await connect(ctx, {
      account: "gitlab-acme",
      repositoryId: 101,
    });
    expect(second.webhook!.url).not.toBe(first.webhook!.url);
    for (let i = 0; i < 100; i++) {
      if (ctx.gitlab.sent("DELETE", /hooks\/\d+$/).length) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(ctx.gitlab.sent("DELETE", /hooks\/\d+$/)).toHaveLength(1);
  });
});

describe("gitlab webhooks", () => {
  const connected = async () => {
    const ctx = await setup();
    await addAccount(ctx);
    ctx.gitlab.on("POST", /^gitlab\.com\/projects\/101\/hooks$/, {
      status: 403,
      json: { message: "403 Forbidden" },
    });
    const { webhook } = await connect(ctx, {
      account: "gitlab-acme",
      repositoryId: 101,
    });
    const [row] = await ctx.rows.repositories.findMany({});
    return { ctx, secret: webhook!.secret!, hookId: row.hookId! };
  };

  it("refuses a delivery without the hook's token, before storing anything", async ({
    expect,
  }) => {
    const { ctx, hookId } = await connected();
    for (const token of [undefined, "wrong"]) {
      const answer = await post(ctx, hookId, {
        event: "Merge Request Hook",
        body: mergeRequest(),
        ...(token ? { token } : {}),
      });
      expect(answer.status).toBe(401);
    }
    const unknown = await post(ctx, crypto.randomUUID(), {
      event: "Merge Request Hook",
      body: mergeRequest(),
      token: "anything",
    });
    expect(unknown.status).toBe(401);
    expect(await ctx.rows.deliveries.findMany({})).toHaveLength(0);
  });

  it("records a merge request as the project's pull request, once per delivery", async ({
    expect,
  }) => {
    const { ctx, secret, hookId } = await connected();
    const uuid = crypto.randomUUID();
    const first = await post(ctx, hookId, {
      event: "Merge Request Hook",
      body: mergeRequest(),
      token: secret,
      uuid,
    });
    expect(first.status).toBe(202);
    const again = await post(ctx, hookId, {
      event: "Merge Request Hook",
      body: mergeRequest(),
      token: secret,
      uuid,
    });
    expect(again.status).toBe(200);
    const deliveries = await settled(ctx);
    expect(deliveries.map((it) => it.status)).toEqual(["handled"]);
    const [pr] = await ctx.rows.pullRequests.findMany({});
    expect(pr).toMatchObject({
      projectId: ctx.home.id,
      codeProvider: "gitlab",
      baseUrl: "https://gitlab.com",
      repositoryId: 101,
      repository: "acme/dept/team/app",
      number: 7,
      externalId: 55_001,
      title: "Fix the login #Q12",
      url: "https://gitlab.com/acme/dept/team/app/-/merge_requests/7",
      headRef: "lore/q12",
      headSha: "a".repeat(40),
      baseRef: "main",
      state: "open",
      authorLogin: "dev",
      authorPermission: "write",
    });

    // An approval moves its review; a merge closes it as merged.
    await post(ctx, hookId, {
      event: "Merge Request Hook",
      body: mergeRequest({
        action: "approved",
        updated_at: "2026-12-15 10:05:00 UTC",
      }),
      token: secret,
    });
    await post(ctx, hookId, {
      event: "Merge Request Hook",
      body: mergeRequest({
        action: "merge",
        state: "merged",
        updated_at: "2026-12-15 10:10:00 UTC",
      }),
      token: secret,
    });
    await settled(ctx);
    const [merged] = await ctx.rows.pullRequests.findMany({});
    expect(merged).toMatchObject({ review: "approved", state: "merged" });
    expect(await ctx.rows.pullRequests.findMany({})).toHaveLength(1);
  });

  it("moves the review only when the rules are met by a member who may push, and takes it back", async ({
    expect,
  }) => {
    const { ctx, secret, hookId } = await connected();
    const send = async (action: string, actor: number, minute: number) => {
      await post(ctx, hookId, {
        event: "Merge Request Hook",
        body: mergeRequest(
          {
            action,
            updated_at: `2026-12-15 10:${String(minute).padStart(2, "0")}:00 UTC`,
          },
          actor,
        ),
        token: secret,
      });
      await settled(ctx);
      return (await ctx.rows.pullRequests.findMany({}))[0].review;
    };
    expect(await send("open", 901, 0)).not.toBe("approved");
    // One approval among several required, and a reporter's, do not count.
    expect(await send("approval", 901, 1)).not.toBe("approved");
    expect(await send("approved", 902, 2)).not.toBe("approved");
    expect(await send("approved", 901, 3)).toBe("approved");
    expect(await send("unapproved", 901, 4)).toBe("none");
  });

  it("reads a reporter's merge request as an outsider's, and a fork's branch as the fork's", async ({
    expect,
  }) => {
    const { ctx, secret, hookId } = await connected();
    await post(ctx, hookId, {
      event: "Merge Request Hook",
      body: mergeRequest(
        {
          iid: 8,
          id: 55_002,
          author_id: 902,
          source_project_id: 999,
          source: { path_with_namespace: "someone/app" },
        },
        902,
      ),
      token: secret,
    });
    await settled(ctx);
    const [pr] = await ctx.rows.pullRequests.findMany({});
    expect(pr).toMatchObject({
      number: 8,
      authorPermission: "triage",
      headRef: "someone/app:lore/q12",
    });
    expect(ctx.states.outside(pr)).toBe(true);

    ctx.gitlab.on("GET", /^gitlab\.com\/projects\/101\/merge_requests\/8$/, {
      json: {
        id: 55_002,
        iid: 8,
        state: "opened",
        source_project_id: 999,
        target_project_id: 101,
        author: { id: 902, username: "someone" },
        sha: "b".repeat(40),
      },
    });
    const row = await ctx.repositories.connectionOf(ctx.home.id);
    expect(await ctx.forge.checkPullRequest(row!, 8)).toEqual({
      trusted: false,
      fork: true,
      ref: "merge-requests/8/head",
      authorPermission: "triage",
    });
  });

  it("hands a push's commits to the commit trail, and dedupes by the body without an event uuid", async ({
    expect,
  }) => {
    const { ctx, secret, hookId } = await connected();
    const pushes: PushChange[] = [];
    ctx.states.onPush(async (change) => {
      pushes.push(change);
    });
    const body = {
      object_kind: "push",
      ref: "refs/heads/main",
      commits: [
        { id: "c".repeat(40), message: "fix: the login #Q12\n\nbody" },
        { id: "not-a-sha", message: "skipped" },
      ],
    };
    expect(
      (await post(ctx, hookId, { event: "Push Hook", body, token: secret }))
        .status,
    ).toBe(202);
    expect(
      (await post(ctx, hookId, { event: "Push Hook", body, token: secret }))
        .status,
    ).toBe(200);
    await settled(ctx);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({
      ref: "refs/heads/main",
      commits: [
        { sha: "c".repeat(40), message: "fix: the login #Q12\n\nbody" },
      ],
    });
    expect(pushes[0].connection.codeProvider).toBe("gitlab");
  });

  it("retries a failed delivery from the sweep", async ({ expect }) => {
    const { ctx, secret, hookId } = await connected();
    let fail = true;
    ctx.states.onPush(async () => {
      if (fail) throw new AlephaError("listener broke");
    });
    await post(ctx, hookId, {
      event: "Push Hook",
      body: { ref: "refs/heads/main", commits: [] },
      token: secret,
    });
    const [failed] = await settled(ctx);
    expect(failed).toMatchObject({ status: "failed", attempts: 1 });
    fail = false;
    expect(await ctx.deliveries.sweep()).toMatchObject({ handled: 1 });
    const [done] = await ctx.rows.deliveries.findMany({});
    expect(done).toMatchObject({ status: "handled", attempts: 2 });
    expect(done.payload).toBeUndefined();
  });

  it("sweeps 30 deliveries (merge requests included) with no db.repeated-query (#Q5351)", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-unique-secret-for-the-gitlab-sweep-spec",
      },
    });
    let connectionLookups = 0;
    class CountingGitLabDeliveryService extends GitLabDeliveryService {
      protected override async connectionByHookId(hookId: string) {
        connectionLookups++;
        return super.connectionByHookId(hookId);
      }
    }
    alepha.with({ provide: GitLabTransport, use: MemoryGitLabTransport });
    alepha.with({ provide: WebhookAddressResolver, use: SpecResolver });
    alepha.with({
      provide: GitLabDeliveryService,
      use: CountingGitLabDeliveryService,
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(AlephaApiJobs);
    alepha.with(LoreCoreApi);
    alepha.inject(CoreTestEntities);
    const violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    const rows = alepha.inject(Rows);
    await alepha.start();

    try {
      const home = await createTestProject(alepha, { title: "GitLab Sweep" });
      const hookId = crypto.randomUUID();
      await rows.repositories.create({
        id: crypto.randomUUID(),
        projectId: home.id,
        codeProvider: "gitlab",
        baseUrl: "https://gitlab.com",
        repositoryId: 101,
        owner: "acme",
        name: "web",
        fullPath: "acme/web",
        defaultBranch: "main",
        hookId,
        webhookSecretHash: await GitLabCodeForgeProvider.hash("secret"),
        connectedBy: home.createdBy,
        connectedAt: "2026-11-28T10:00:00.000Z",
      });

      const dateTime = alepha.inject(DateTimeProvider);
      const staleAt = new Date(dateTime.nowMillis() - 5 * 60_000).toISOString();
      await rows.deliveries.createMany(
        Array.from({ length: 30 }, (_, i) => {
          const isMr = i < 15;
          return {
            id: crypto.randomUUID(),
            codeProvider: "gitlab" as const,
            hookId,
            deliveryKey: `gl-sweep-${i}`,
            event: isMr ? "Merge Request Hook" : "Push Hook",
            action: isMr ? "open" : undefined,
            projectId: home.id,
            repositoryId: 101,
            status: "pending" as const,
            attempts: 0,
            payload: isMr
              ? JSON.stringify({
                  object_kind: "merge_request",
                  object_attributes: {
                    id: 2000 + i,
                    iid: i + 1,
                    title: `MR ${i + 1}`,
                    url: `https://gitlab.com/acme/web/-/merge_requests/${i + 1}`,
                    state: "opened",
                    action: "open",
                    source_branch: `feat-${i + 1}`,
                    target_branch: "main",
                    target_project_id: 101,
                    source_project_id: 101,
                    last_commit: { id: `${i}`.padStart(40, "b") },
                  },
                })
              : JSON.stringify({
                  object_kind: "push",
                  ref: "refs/heads/main",
                  commits: [],
                }),
            receivedAt: staleAt,
          };
        }),
      );

      violations.clear();
      connectionLookups = 0;
      await alepha.inject(GitLabDeliveryJobs).sweepGitLabDeliveries.trigger();

      violations.expectNone("db.repeated-query");
      expect(connectionLookups).toBe(1);
      const settled = await rows.deliveries.findMany({});
      expect(settled.every((row) => row.status === "handled")).toBe(true);
      expect(await rows.pullRequests.findMany({})).toHaveLength(15);
    } finally {
      await alepha.stop();
    }
  });
});
