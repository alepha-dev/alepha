import { generateKeyPairSync } from "node:crypto";

import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiJobs } from "alepha/api/jobs";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import {
  AlephaServer,
  NodeHttpServerProvider,
  serverRulesOptions,
} from "alepha/server";
import { describe, it } from "vitest";

import { AdminGitHubController } from "../src/api/controllers/AdminGitHubController.ts";
import { githubDeliveries } from "../src/api/entities/githubDeliveries.ts";
import { githubRedeliveries } from "../src/api/entities/githubRedeliveries.ts";
import { projectRepositories } from "../src/api/entities/projectRepositories.ts";
import { LoreCoreApi } from "../src/api/index.ts";
import { GitHubDeliveryJobs } from "../src/api/jobs/GitHubDeliveryJobs.ts";
import { GitHubDeliveryService } from "../src/api/services/GitHubDeliveryService.ts";
import { GitHubTransport } from "../src/api/services/GitHubTransport.ts";
import { GitHubWebhookHandlers } from "../src/api/services/GitHubWebhookHandlers.ts";
import { GitHubWebhookReceiver } from "../src/api/services/GitHubWebhookReceiver.ts";
import { GitHubWebhookSignature } from "../src/api/services/GitHubWebhookSignature.ts";
import { ProjectRepositoryService } from "../src/api/services/ProjectRepositoryService.ts";
import {
  CoreTestEntities,
  createTestProject,
} from "../src/testing/entities.ts";
import { MemoryGitHubTransport } from "../src/testing/MemoryGitHubTransport.ts";

class Rows {
  deliveries = $repository(githubDeliveries);
  redeliveries = $repository(githubRedeliveries);
  repositories = $repository(projectRepositories);
}

const SECRET = "webhook-secret";

const pkcs1 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;

const setup = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-unique-secret-for-the-github-webhook-spec",
      GITHUB_APP_ID: "4242",
      GITHUB_APP_SLUG: "lore-acme",
      GITHUB_APP_CLIENT_ID: "Iv1.acme",
      GITHUB_APP_CLIENT_SECRET: "client-secret",
      GITHUB_APP_WEBHOOK_SECRET: SECRET,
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

  const project = await createTestProject(alepha, { title: "Acme web" });
  await rows.repositories.create({
    id: crypto.randomUUID(),
    projectId: project.id,
    installationId: 7,
    repositoryId: 101,
    owner: "acme",
    name: "web",
    fullPath: "acme/web",
    defaultBranch: "main",
    connectedBy: project.createdBy,
    connectedAt: "2026-11-28T10:00:00.000Z",
  });

  // A spec handler, counting what it saw, failing while `fail` is set.
  const seen: string[] = [];
  let fail = false;
  alepha.inject(GitHubWebhookHandlers).register("issues", async (context) => {
    if (fail) throw new Error("handler broke");
    seen.push(`${context.delivery}:${context.connection?.projectId}`);
  });

  const url = `${alepha.inject(NodeHttpServerProvider).hostname}/api/github/webhook`;
  const signer = alepha.inject(GitHubWebhookSignature);
  const post = async (input: {
    event?: string;
    delivery?: string;
    body: string;
    secret?: string | null;
  }) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(input.event ? { "x-github-event": input.event } : {}),
        ...(input.delivery ? { "x-github-delivery": input.delivery } : {}),
        ...(input.secret === null
          ? {}
          : {
              "x-hub-signature-256": await signer.sign(
                input.body,
                input.secret ?? SECRET,
              ),
            }),
      },
      body: input.body,
    });
  const status = async (id: string) =>
    (await rows.deliveries.findMany({ where: { id: { eq: id } } }))[0]?.status;
  // Settled is past `handling` too: on Postgres a handler can still be running
  // when the row is first read, and it then outlives the spec's teardown.
  const settled = async (id: string) => {
    for (let i = 0; i < 300; i++) {
      const value = await status(id);
      if (value && value !== "pending" && value !== "handling") return value;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return await status(id);
  };
  return {
    alepha,
    rows,
    project,
    post,
    status,
    settled,
    seen,
    setFail: (value: boolean) => {
      fail = value;
    },
    deliveries: alepha.inject(GitHubDeliveryService),
    github: alepha.inject(MemoryGitHubTransport),
  };
};

const issue = (repositoryId = 101) =>
  JSON.stringify({
    action: "opened",
    installation: { id: 7 },
    repository: { id: repositoryId, full_name: "acme/web" },
    issue: { number: 1, title: "x" },
  });

describe("the GitHub webhook endpoint", () => {
  it("refuses a forged or missing signature with a 401 and stores nothing", async ({
    expect,
  }) => {
    const ctx = await setup();
    const forged = await ctx.post({
      event: "issues",
      delivery: "d-1",
      body: issue(),
      secret: "another-secret",
    });
    expect(forged.status).toBe(401);
    const missing = await ctx.post({
      event: "issues",
      delivery: "d-2",
      body: issue(),
      secret: null,
    });
    expect(missing.status).toBe(401);
    expect(await ctx.rows.deliveries.count()).toBe(0);
  });

  it("refuses a signed delivery without its GitHub headers", async ({
    expect,
  }) => {
    const ctx = await setup();
    expect((await ctx.post({ event: "issues", body: issue() })).status).toBe(
      400,
    );
  });

  it("stores a delivery, answers 202 at once, then hands it to its project's handler", async ({
    expect,
  }) => {
    const ctx = await setup();
    const response = await ctx.post({
      event: "issues",
      delivery: "d-ok",
      body: issue(),
    });
    expect(response.status).toBe(202);
    expect(await ctx.settled("d-ok")).toBe("handled");
    expect(ctx.seen).toEqual([`d-ok:${ctx.project.id}`]);
    const [row] = await ctx.rows.deliveries.findMany({});
    // The body goes once the delivery is settled.
    expect(row.payload ?? undefined).toBeUndefined();
    expect(row.projectId).toBe(ctx.project.id);
  });

  it("acknowledges a replayed GUID and never handles it twice", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.post({ event: "issues", delivery: "d-twice", body: issue() });
    await ctx.settled("d-twice");
    const again = await ctx.post({
      event: "issues",
      delivery: "d-twice",
      body: issue(),
    });
    expect(again.status).toBe(200);
    await ctx.deliveries.handle("d-twice");
    expect(ctx.seen).toHaveLength(1);
  });

  it("drops a delivery for a repository no project holds, and an oversized one", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.post({
      event: "issues",
      delivery: "d-unknown",
      body: issue(999),
    });
    expect(await ctx.settled("d-unknown")).toBe("dropped");
    const big = JSON.stringify({
      action: "opened",
      repository: { id: 101 },
      filler: "x".repeat(GitHubDeliveryService.MAX_BYTES),
    });
    const response = await ctx.post({
      event: "issues",
      delivery: "d-big",
      body: big,
    });
    expect(response.status).toBe(202);
    expect(await ctx.status("d-big")).toBe("dropped");
    expect(ctx.seen).toHaveLength(0);
  });

  it("marks a failing handler failed, and the sweep retries it", async ({
    expect,
  }) => {
    const ctx = await setup();
    ctx.setFail(true);
    await ctx.post({ event: "issues", delivery: "d-fail", body: issue() });
    expect(await ctx.settled("d-fail")).toBe("failed");
    ctx.setFail(false);
    await ctx.deliveries.sweep();
    expect(await ctx.status("d-fail")).toBe("handled");
    expect(ctx.seen).toEqual([`d-fail:${ctx.project.id}`]);
  });

  it("sweeps a delivery left pending past its minute, and prunes it and its redelivery ask after three days, as GitHub's own list does", async ({
    expect,
  }) => {
    const ctx = await setup();
    const dateTime = ctx.alepha.inject(DateTimeProvider);
    await ctx.rows.deliveries.create({
      id: "d-lost",
      event: "issues",
      repositoryId: 101,
      status: "pending",
      attempts: 0,
      payload: issue(),
      receivedAt: dateTime.nowISOString(),
    });
    await ctx.rows.redeliveries.create({
      id: "d-asked",
      hookDeliveryId: "1",
      askedAt: dateTime.nowISOString(),
    });
    await ctx.deliveries.sweep();
    expect(await ctx.status("d-lost")).toBe("pending");
    await dateTime.travel(2, "minutes");
    await ctx.deliveries.sweep();
    expect(await ctx.status("d-lost")).toBe("handled");
    await dateTime.travel(2, "days");
    await ctx.deliveries.sweep();
    expect(await ctx.status("d-lost")).toBe("handled");
    expect(await ctx.rows.redeliveries.findMany({})).toHaveLength(1);
    await dateTime.travel(1, "day");
    await ctx.deliveries.sweep();
    expect(await ctx.status("d-lost")).toBeUndefined();
    expect(await ctx.rows.redeliveries.findMany({})).toHaveLength(0);
  });

  it("prunes a backlog in chunks, at most 900 rows a sweep across both tables", async ({
    expect,
  }) => {
    const ctx = await setup();
    const dateTime = ctx.alepha.inject(DateTimeProvider);
    const old = new Date(dateTime.nowMillis() - 4 * 86_400_000).toISOString();
    await ctx.rows.deliveries.createMany(
      Array.from({ length: 850 }, (_, i) => ({
        id: `d-old-${i}`,
        event: "check_run",
        repositoryId: 101,
        status: "handled" as const,
        attempts: 1,
        receivedAt: old,
      })),
    );
    await ctx.rows.redeliveries.createMany(
      Array.from({ length: 120 }, (_, i) => ({
        id: `r-old-${i}`,
        hookDeliveryId: String(i),
        askedAt: old,
      })),
    );

    expect((await ctx.deliveries.sweep()).pruned).toBe(
      GitHubDeliveryService.PRUNE_MAX_PER_TICK,
    );
    expect(await ctx.rows.deliveries.findMany({})).toHaveLength(0);
    expect(await ctx.rows.redeliveries.findMany({})).toHaveLength(70);

    expect((await ctx.deliveries.sweep()).pruned).toBe(70);
    expect(await ctx.rows.redeliveries.findMany({})).toHaveLength(0);
  });

  it("disconnects the project when GitHub says the App was uninstalled", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.post({
      event: "installation",
      delivery: "d-uninstall",
      body: JSON.stringify({ action: "deleted", installation: { id: 7 } }),
    });
    expect(await ctx.settled("d-uninstall")).toBe("handled");
    const connection = await ctx.alepha
      .inject(ProjectRepositoryService)
      .connectionOf(ctx.project.id);
    expect(connection).toBeUndefined();
    const [row] = await ctx.rows.repositories.findMany({});
    expect(row.disconnectReason).toBe("uninstalled");
  });

  it("follows a repository rename", async ({ expect }) => {
    const ctx = await setup();
    await ctx.post({
      event: "repository",
      delivery: "d-rename",
      body: JSON.stringify({
        action: "renamed",
        installation: { id: 7 },
        repository: {
          id: 101,
          name: "website",
          owner: { login: "acme" },
          default_branch: "main",
        },
      }),
    });
    expect(await ctx.settled("d-rename")).toBe("handled");
    const [row] = await ctx.rows.repositories.findMany({});
    expect(`${row.owner}/${row.name}`).toBe("acme/website");
  });

  it("asks GitHub once to redeliver what Lore never stored", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.post({ event: "issues", delivery: "stored-guid", body: issue() });
    await ctx.settled("stored-guid");
    ctx.github.on("GET", /^\/app\/hook\/deliveries$/, {
      json: [
        {
          id: 1,
          guid: "lost-guid",
          status_code: 500,
          delivered_at: "x",
          redelivery: false,
        },
        {
          id: 2,
          guid: "stored-guid",
          status_code: 502,
          delivered_at: "x",
          redelivery: false,
        },
        {
          id: 3,
          guid: "fine-guid",
          status_code: 202,
          delivered_at: "x",
          redelivery: false,
        },
      ],
    });
    ctx.github.on("POST", /^\/app\/hook\/deliveries\/(\d+)\/attempts$/, {
      status: 202,
      json: {},
    });
    expect(await ctx.deliveries.redeliver()).toBe(1);
    expect(await ctx.deliveries.redeliver()).toBe(0);
    expect(
      ctx.github
        .sent("POST", /^\/app\/hook\/deliveries\/\d+\/attempts$/)
        .map((request) => new URL(request.url).pathname),
    ).toEqual(["/app/hook/deliveries/1/attempts"]);
  });

  it("reads a hook delivery id above 2^53 as its exact digits, stores it and asks for it, and and one failed ask never stops the pass (#Q5335)", async ({
    expect,
  }) => {
    const ctx = await setup();
    // GitHub's body, as sent: integers JSON.parse would round.
    const big = "12345678901234567890";
    const refused = "98765432109876543210";
    const unreachable = "55555555555555555555";
    const row = (id: string, guid: string) =>
      `{"id":${id},"guid":"${guid}","status_code":500,"delivered_at":"x","redelivery":false,"installation_id":7}`;
    ctx.github.on("GET", /^\/app\/hook\/deliveries$/, {
      body: `[${row(refused, "refused-guid")},${row(unreachable, "down-guid")},{"id": ${big},"guid":"big-guid","status_code":500,"delivered_at":"x","redelivery":false,"installation_id":7}]`,
    });
    ctx.github.on(
      "POST",
      /^\/app\/hook\/deliveries\/(\d+)\/attempts$/,
      (_, match) =>
        match[1] === refused
          ? { status: 422, json: { message: "Already redelivered" } }
          : match[1] === unreachable
            ? { status: 502, json: { message: "Server Error" } }
            : { status: 202, json: {} },
    );

    expect(await ctx.deliveries.redeliver()).toBe(1);
    expect(
      ctx.github
        .sent("POST", /^\/app\/hook\/deliveries\/\d+\/attempts$/)
        .map((request) => new URL(request.url).pathname),
    ).toEqual([
      `/app/hook/deliveries/${refused}/attempts`,
      `/app/hook/deliveries/${unreachable}/attempts`,
      `/app/hook/deliveries/${big}/attempts`,
    ]);
    // Stored with its exact digits: the ask GitHub took, and the one it
    // refused (asking again would be refused again). The one GitHub could
    // not take (a 502) is forgotten, so the next pass asks again.
    const asked = await ctx.rows.redeliveries.findMany({});
    expect(
      asked
        .map((it) => [it.id, it.hookDeliveryId])
        .sort((a, b) => a[0]!.localeCompare(b[0]!)),
    ).toEqual([
      ["big-guid", big],
      ["refused-guid", refused],
    ]);
    expect(await ctx.deliveries.redeliver()).toBe(0);
    expect(
      ctx.github
        .sent("POST", /^\/app\/hook\/deliveries\/\d+\/attempts$/)
        .slice(3)
        .map((request) => new URL(request.url).pathname),
    ).toEqual([`/app/hook/deliveries/${unreachable}/attempts`]);
  });

  it("lists recent deliveries for an admin, never their body", async ({
    expect,
  }) => {
    const ctx = await setup();
    await ctx.post({ event: "issues", delivery: "d-list", body: issue() });
    await ctx.settled("d-list");
    const listed = (
      await ctx.alepha.inject(AdminGitHubController).listGitHubDeliveries.fetch(
        {},
        {
          user: { id: crypto.randomUUID(), roles: ["admin"] },
        },
      )
    ).data.items;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: "d-list",
      event: "issues",
      action: "opened",
      repository: "acme/web",
      status: "handled",
      attempts: 1,
    });
    expect("payload" in listed[0]).toBe(false);
  });

  it("sweeps 30 deliveries (pull requests dropped) with one connection lookup per repo and no db.repeated-query (#Q5351)", async ({
    expect,
  }) => {
    class CountingRepositories extends ProjectRepositoryService {
      public byRepoCalls = 0;
      public override async byRepositoryId(
        ...args: Parameters<ProjectRepositoryService["byRepositoryId"]>
      ) {
        this.byRepoCalls += 1;
        return await super.byRepositoryId(...args);
      }
    }

    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-unique-secret-for-the-github-sweep-spec",
        GITHUB_APP_ID: "4242",
        GITHUB_APP_SLUG: "lore-acme",
        GITHUB_APP_CLIENT_ID: "Iv1.acme",
        GITHUB_APP_CLIENT_SECRET: "client-secret",
        GITHUB_APP_WEBHOOK_SECRET: SECRET,
        GITHUB_APP_PRIVATE_KEY: pkcs1,
      },
    });
    alepha.with({ provide: GitHubTransport, use: MemoryGitHubTransport });
    alepha.with({
      provide: ProjectRepositoryService,
      use: CountingRepositories,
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
      const project = await createTestProject(alepha, { title: "Acme sweep" });
      await rows.repositories.create({
        id: crypto.randomUUID(),
        projectId: project.id,
        installationId: 7,
        repositoryId: 101,
        owner: "acme",
        name: "web",
        fullPath: "acme/web",
        defaultBranch: "main",
        connectedBy: project.createdBy,
        connectedAt: "2026-11-28T10:00:00.000Z",
      });

      const github = alepha.inject(MemoryGitHubTransport);
      github.on("POST", /^\/app\/installations\/7\/access_tokens$/, () => ({
        status: 201,
        json: { token: "ghs_test", expires_at: "2099-01-01T00:00:00Z" },
      }));
      github.on("GET", /\/collaborators\/[^/]+\/permission$/, () => ({
        status: 200,
        json: { permission: "write" },
      }));

      alepha.inject(GitHubWebhookHandlers).register("issues", async () => {});

      const dateTime = alepha.inject(DateTimeProvider);
      const staleAt = new Date(dateTime.nowMillis() - 5 * 60_000).toISOString();
      await rows.deliveries.createMany(
        Array.from({ length: 30 }, (_, i) => {
          const isPr = i < 15;
          return {
            id: `d-sweep-${i}`,
            event: isPr ? "pull_request" : "issues",
            action: "opened",
            installationId: 7,
            repositoryId: 101,
            repository: "acme/web",
            status: "pending" as const,
            attempts: 0,
            payload: isPr
              ? JSON.stringify({
                  action: "opened",
                  installation: { id: 7 },
                  repository: { id: 101, full_name: "acme/web" },
                  pull_request: {
                    id: 1000 + i,
                    number: i + 1,
                    title: `PR ${i + 1}`,
                    html_url: `https://github.com/acme/web/pull/${i + 1}`,
                    state: "open",
                    draft: false,
                    user: { login: "alice" },
                    head: {
                      ref: `feat-${i + 1}`,
                      sha: `${i}`.padStart(40, "a"),
                    },
                    base: { ref: "main" },
                  },
                })
              : issue(),
            receivedAt: staleAt,
          };
        }),
      );

      const counting = alepha.inject(CountingRepositories);
      counting.byRepoCalls = 0;
      violations.clear();

      await alepha.inject(GitHubDeliveryJobs).sweepGitHubDeliveries.trigger();

      violations.expectNone("db.repeated-query");
      expect(counting.byRepoCalls).toBe(1);
      const settled = await rows.deliveries.findMany({});
      // Pull requests are dropped (#E246); the rest is handled.
      expect(
        settled.every((row) =>
          row.event === "pull_request"
            ? row.status === "dropped"
            : row.status === "handled",
        ),
      ).toBe(true);
    } finally {
      await alepha.stop();
    }
  });

  it("batches existence checks, ask inserts, and rollbacks on >10 failed deliveries across initial burst and repeat pass without db.repeated-query (#Q5532)", async ({
    expect,
  }) => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-unique-secret-for-the-github-redeliver-spec",
        GITHUB_APP_ID: "4242",
        GITHUB_APP_SLUG: "lore-acme",
        GITHUB_APP_CLIENT_ID: "Iv1.acme",
        GITHUB_APP_CLIENT_SECRET: "client-secret",
        GITHUB_APP_WEBHOOK_SECRET: SECRET,
        GITHUB_APP_PRIVATE_KEY: pkcs1,
      },
    });
    alepha.with({ provide: GitHubTransport, use: MemoryGitHubTransport });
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
      // Pre-seed 5 already-stored deliveries and 5 already-asked redeliveries.
      await rows.deliveries.createMany(
        Array.from({ length: 5 }, (_, i) => ({
          id: `stored-guid-${i}`,
          event: "issues",
          action: "opened",
          installationId: 7,
          repositoryId: 101,
          repository: "acme/web",
          status: "handled" as const,
          attempts: 1,
          payload: issue(),
          receivedAt: "2026-12-18T00:00:00.000Z",
        })),
      );
      await rows.redeliveries.createMany(
        Array.from({ length: 5 }, (_, i) => ({
          id: `asked-guid-${i}`,
          hookDeliveryId: String(100 + i),
          askedAt: "2026-12-17T23:00:00.000Z",
        })),
      );

      // 40 failed deliveries on one page:
      // - 5 already stored
      // - 5 already asked
      // - 15 new that GitHub accepts (202)
      // - 12 new that fail transiently (502 -> rolled back)
      // - 3 new that GitHub refuses (422 -> kept recorded)
      const deliveries = [
        ...Array.from({ length: 5 }, (_, i) => ({
          id: 1 + i,
          guid: `stored-guid-${i}`,
          status_code: 500,
          delivered_at: "x",
          redelivery: false,
        })),
        ...Array.from({ length: 5 }, (_, i) => ({
          id: 100 + i,
          guid: `asked-guid-${i}`,
          status_code: 500,
          delivered_at: "x",
          redelivery: false,
        })),
        ...Array.from({ length: 15 }, (_, i) => ({
          id: 200 + i,
          guid: `ok-guid-${i}`,
          status_code: 502,
          delivered_at: "x",
          redelivery: false,
        })),
        ...Array.from({ length: 12 }, (_, i) => ({
          id: 300 + i,
          guid: `retry-guid-${i}`,
          status_code: 503,
          delivered_at: "x",
          redelivery: false,
        })),
        ...Array.from({ length: 3 }, (_, i) => ({
          id: 400 + i,
          guid: `refused-guid-${i}`,
          status_code: 500,
          delivered_at: "x",
          redelivery: false,
        })),
        // Malformed entries must be skipped without aborting the page (#Q5335, #Q5532).
        {
          id: 901,
          guid: "",
          status_code: 500,
          delivered_at: "x",
          redelivery: false,
        },
        {
          id: "not-a-number" as unknown as number,
          guid: "malformed-id-guid",
          status_code: 500,
          delivered_at: "x",
          redelivery: false,
        },
      ];

      const github = alepha.inject(MemoryGitHubTransport);
      github.on("GET", /^\/app\/hook\/deliveries$/, {
        status: 200,
        json: deliveries,
      });
      let transientFails = true;
      github.on(
        "POST",
        /^\/app\/hook\/deliveries\/(\d+)\/attempts$/,
        (_, match) => {
          const id = Number(match[1]);
          if (id >= 300 && id < 400) {
            return transientFails
              ? { status: 502, json: { message: "Server Error" } }
              : { status: 202, json: {} };
          }
          if (id >= 400 && id < 500) {
            return { status: 422, json: { message: "Already redelivered" } };
          }
          return { status: 202, json: {} };
        },
      );

      const job = alepha.inject(GitHubDeliveryJobs).redeliverGitHubDeliveries;

      // Pass 1: initial burst of 30 new failed deliveries (15 ok, 12 502 rollback, 3 422 kept).
      violations.clear();
      await job.trigger();
      violations.expectNone("db.repeated-query");
      violations.expectNone("db.unbounded-read");

      const firstSent = github.sent(
        "POST",
        /^\/app\/hook\/deliveries\/\d+\/attempts$/,
      );
      expect(firstSent).toHaveLength(30);

      // 5 pre-seeded + 15 ok + 3 refused = 23 asks stored; 12 502s rolled back.
      const afterFirst = await rows.redeliveries.findMany({});
      expect(afterFirst).toHaveLength(23);
      expect(afterFirst.some((row) => row.id.startsWith("retry-guid-"))).toBe(
        false,
      );

      // Pass 2: repeat hourly pass over all 40 entries — only the 12 rolled-back
      // deliveries are retried, and now they succeed.
      transientFails = false;
      violations.clear();
      await job.trigger();
      violations.expectNone("db.repeated-query");
      violations.expectNone("db.unbounded-read");

      const secondSent = github
        .sent("POST", /^\/app\/hook\/deliveries\/\d+\/attempts$/)
        .slice(30);
      expect(secondSent).toHaveLength(12);
      expect(await rows.redeliveries.findMany({})).toHaveLength(35);

      // Pass 3: steady-state hourly pass over 40 already-stored/asked deliveries.
      violations.clear();
      await job.trigger();
      violations.expectNone("db.repeated-query");
      violations.expectNone("db.unbounded-read");
      expect(
        github.sent("POST", /^\/app\/hook\/deliveries\/\d+\/attempts$/),
      ).toHaveLength(42);

      // Concurrent redeliver race over 15 new deliveries: first caller claims
      // 1 GUID while second caller tries all 15, triggering DbConflictError and
      // verifying batch retry without per-row INSERTs or double-asking GitHub.
      const raceDeliveries = Array.from({ length: 15 }, (_, i) => ({
        id: 500 + i,
        guid: `race-guid-${i}`,
        status_code: 502,
        delivered_at: "x",
        redelivery: false,
      }));
      let raceGetCount = 0;
      github.on("GET", /^\/app\/hook\/deliveries$/, () => ({
        status: 200,
        json:
          ++raceGetCount === 1 ? raceDeliveries.slice(0, 1) : raceDeliveries,
      }));
      const deliveriesSvc = alepha.inject(GitHubDeliveryService);
      violations.clear();
      const [askedA, askedB] = await Promise.all([
        deliveriesSvc.redeliver(),
        deliveriesSvc.redeliver(),
      ]);
      expect(askedA + askedB).toBe(15);
      violations.expectNone("db.repeated-query");
      violations.expectNone("db.unbounded-read");
    } finally {
      await alepha.stop();
    }
  });

  it("caches the imported HMAC verify key per secret and re-imports on secret rotation (#Q5593)", async ({
    expect,
  }) => {
    class CountingSignature extends GitHubWebhookSignature {
      public importCalls = 0;

      protected override async importVerifyKey(secret: string) {
        this.importCalls += 1;
        return await super.importVerifyKey(secret);
      }
    }

    const sig = new CountingSignature();
    const bytes = new TextEncoder().encode(issue());
    const headerA = await sig.sign(bytes, "secret-a");
    const headerB = await sig.sign(bytes, "secret-b");

    // Concurrent verifications with the same secret share a single importKey.
    const results = await Promise.all(
      Array.from({ length: 10 }, () => sig.verify(bytes, headerA, "secret-a")),
    );
    expect(results.every(Boolean)).toBe(true);
    expect(sig.importCalls).toBe(1);

    // Subsequent verifications with the same secret hit the cache.
    expect(await sig.verify(bytes, headerA, "secret-a")).toBe(true);
    expect(sig.importCalls).toBe(1);

    // Rotating the secret imports once for the new secret.
    expect(await sig.verify(bytes, headerB, "secret-b")).toBe(true);
    expect(sig.importCalls).toBe(2);
    expect(await sig.verify(bytes, headerB, "secret-b")).toBe(true);
    expect(sig.importCalls).toBe(2);
  });

  it("decodes each webhook body once, excludes slow raw-body uploads from request.slow-action, and bounds burst concurrency (#Q5593)", async ({
    expect,
  }) => {
    class CountingReceiver extends GitHubWebhookReceiver {
      public decodeCalls = 0;

      protected override decode(body: Uint8Array): string {
        this.decodeCalls += 1;
        return super.decode(body);
      }
    }

    class CountingDeliveries extends GitHubDeliveryService {
      public decodeCalls = 0;

      protected override decode(body: Uint8Array): string {
        this.decodeCalls += 1;
        return super.decode(body);
      }
    }

    class CountingSignature extends GitHubWebhookSignature {
      public importCalls = 0;

      protected override async importVerifyKey(secret: string) {
        this.importCalls += 1;
        return await super.importVerifyKey(secret);
      }
    }

    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-unique-secret-for-the-github-burst-spec",
        GITHUB_APP_ID: "4242",
        GITHUB_APP_SLUG: "lore-acme",
        GITHUB_APP_CLIENT_ID: "Iv1.acme",
        GITHUB_APP_CLIENT_SECRET: "client-secret",
        GITHUB_APP_WEBHOOK_SECRET: SECRET,
        GITHUB_APP_PRIVATE_KEY: pkcs1,
      },
    });
    alepha.with({ provide: GitHubTransport, use: MemoryGitHubTransport });
    alepha.with({ provide: GitHubWebhookReceiver, use: CountingReceiver });
    alepha.with({ provide: GitHubDeliveryService, use: CountingDeliveries });
    alepha.with({ provide: GitHubWebhookSignature, use: CountingSignature });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreCoreApi);
    alepha.inject(CoreTestEntities);
    const violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    alepha.store.mut(serverRulesOptions, (current) => ({
      ...current,
      "request.slow-action": { ...current["request.slow-action"], limit: 80 },
    }));
    const rows = alepha.inject(Rows);
    await alepha.start();

    try {
      const project = await createTestProject(alepha, { title: "Acme burst" });
      await rows.repositories.create({
        id: crypto.randomUUID(),
        projectId: project.id,
        installationId: 7,
        repositoryId: 101,
        owner: "acme",
        name: "web",
        fullPath: "acme/web",
        defaultBranch: "main",
        connectedBy: project.createdBy,
        connectedAt: "2026-12-18T10:00:00.000Z",
      });

      let inFlight = 0;
      let maxInFlight = 0;
      let handledCount = 0;
      alepha.inject(GitHubWebhookHandlers).register("issues", async () => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 15));
        handledCount += 1;
        inFlight -= 1;
      });

      const url = `${alepha.inject(NodeHttpServerProvider).hostname}/api/github/webhook`;
      const signer = alepha.inject(CountingSignature);
      const receiver = alepha.inject(CountingReceiver);
      const deliveries = alepha.inject(CountingDeliveries);

      // 1. Slow streamed upload (> 80 ms slow-action limit) must NOT trip request.slow-action.
      const slowPayload = issue();
      const slowSig = await signer.sign(slowPayload, SECRET);
      let sent = false;
      const slowStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (sent) {
            controller.close();
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 150));
          controller.enqueue(new TextEncoder().encode(slowPayload));
          sent = true;
        },
      });
      violations.clear();
      const slowRes = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": "issues",
          "x-github-delivery": "d-slow-upload",
          "x-hub-signature-256": slowSig,
        },
        body: slowStream,
        duplex: "half",
      } as RequestInit);
      expect(slowRes.status).toBe(202);
      violations.expectNone("request.slow-action");

      // 2. Burst of 25 concurrent deliveries: all accepted, single importKey,
      // single decode per delivery, bounded deferred concurrency.
      alepha.store.mut(serverRulesOptions, (current) => ({
        ...current,
        "request.slow-action": {
          ...current["request.slow-action"],
          limit: 1000,
        },
      }));
      violations.clear();
      const burstPayload = issue();
      const burstSig = await signer.sign(burstPayload, SECRET);
      const burstResponses = await Promise.all(
        Array.from({ length: 25 }, (_, i) =>
          fetch(url, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-github-event": "issues",
              "x-github-delivery": `d-burst-${i}`,
              "x-hub-signature-256": burstSig,
            },
            body: burstPayload,
          }),
        ),
      );
      expect(burstResponses.every((res) => res.status === 202)).toBe(true);
      violations.expectNone("request.slow-action");

      // Wait for all 26 deliveries (1 slow upload + 25 burst) to finish handling.
      for (let i = 0; i < 300; i++) {
        if (handledCount === 26) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(handledCount).toBe(26);
      expect(maxInFlight).toBeLessThanOrEqual(
        GitHubDeliveryService.DEFER_CONCURRENCY,
      );
      expect(signer.importCalls).toBe(1);
      expect(receiver.decodeCalls).toBe(26);
      expect(deliveries.decodeCalls).toBe(0);

      // Direct store() call without `raw` still decodes properly.
      const directStatus = await deliveries.store({
        delivery: "d-direct-store",
        event: "issues",
        body: new TextEncoder().encode(burstPayload),
      });
      expect(directStatus).toBe("accepted");
      expect(deliveries.decodeCalls).toBe(1);
      for (let i = 0; i < 200; i++) {
        if (handledCount === 27) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(handledCount).toBe(27);
    } finally {
      await alepha.stop();
    }
  });
});
