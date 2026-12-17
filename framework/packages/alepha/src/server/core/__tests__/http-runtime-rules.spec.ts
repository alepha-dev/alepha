import {
  $inject,
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { CloudflareKVProvider } from "alepha/cache";
import { CloudflareD1Provider } from "alepha/orm";
import { CloudflareQueueProvider } from "alepha/queue";
import {
  $action,
  AlephaServer,
  HttpClient,
  MemoryHttpClient,
  ServerProvider,
  serverRulesOptions,
} from "alepha/server";
import { describe, it } from "vitest";

class SlowHttpClient extends HttpClient {
  public delayMs = 0;

  protected override async transport(
    _url: string,
    _request: RequestInit,
  ): Promise<Response> {
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
}

describe("HTTP and Cloudflare runtime rules (#Q5380)", () => {
  it("http.repeated-call detects N+1 HttpClient fetch/fetchAction/fetchStream calls without leaking query strings or auth headers", async ({
    expect,
  }) => {
    class Api {
      http = $inject(HttpClient);

      rawLoop = $action({
        method: "GET",
        path: "/raw-loop",
        handler: async () => {
          for (let i = 1; i <= 5; i++) {
            await this.http.fetch(
              `https://api.example.com/v1/items/${i}?token=super-secret-${i}`,
              {
                headers: { authorization: "Bearer top-secret-jwt" },
              },
            );
          }
          return "ok";
        },
      });

      actionLoop = $action({
        method: "GET",
        path: "/action-loop",
        handler: async () => {
          const remote = {
            method: "GET" as const,
            path: "/api/orders/:orderId",
            schema: {
              params: z.object({ orderId: z.text() }),
              response: z.object({ ok: z.boolean() }),
            },
          };
          for (let i = 1; i <= 5; i++) {
            await this.http.fetchAction({
              host: "https://orders.example.com",
              action: remote,
              config: { params: { orderId: `ord-${i}` } },
            });
          }
          return "ok";
        },
      });

      streamLoop = $action({
        method: "GET",
        path: "/stream-loop",
        handler: async () => {
          const remote = {
            method: "GET" as const,
            path: "/api/events/:channel",
          };
          for (let i = 1; i <= 5; i++) {
            const res = await this.http.fetchStream({
              host: "https://stream.example.com",
              action: remote,
              config: { params: { channel: `ch-${i}` } },
            });
            await res.body?.cancel();
          }
          return "ok";
        },
      });

      optedOut = $action({
        method: "GET",
        path: "/opted-out",
        rules: {
          "http.repeated-call": {
            enabled: false,
            reason: "fan-out to upstream shards on purpose",
          },
        },
        handler: async () => {
          for (let i = 1; i <= 5; i++) {
            await this.http.fetch(`https://api.example.com/v1/shards/${i}`);
          }
          return "ok";
        },
      });
    }

    const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
      .with({ provide: HttpClient, use: MemoryHttpClient })
      .with(AlephaServer)
      .with(Api);

    alepha.store.mut(serverRulesOptions, (current) => ({
      ...current,
      "http.repeated-call": { enabled: true, limit: 3 },
    }));

    const http = alepha.inject(MemoryHttpClient);
    http.on("*", "https://api.example.com/*", () => ({ ok: true }));
    http.on("*", "https://orders.example.com/*", () => ({ ok: true }));
    http.on("*", "https://stream.example.com/*", () => ({ ok: true }));

    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;

      await fetch(`${host}/api/raw-loop`);
      const rawViolation = recorder.expectOne("http.repeated-call");
      expect(rawViolation).toMatchObject({
        rule: "http.repeated-call",
        route: "/api/raw-loop",
        method: "GET",
        measured: 5,
        limit: 3,
        unit: "calls",
        context: { target: "GET api.example.com/v1/items/:id" },
      });
      expect(JSON.stringify(rawViolation)).not.toContain("super-secret");
      expect(JSON.stringify(rawViolation)).not.toContain("top-secret-jwt");

      recorder.clear();
      await fetch(`${host}/api/action-loop`);
      const actionViolation = recorder.expectOne("http.repeated-call");
      expect(actionViolation).toMatchObject({
        rule: "http.repeated-call",
        route: "/api/action-loop",
        measured: 5,
        context: { target: "GET orders.example.com/api/orders/:orderId" },
      });

      recorder.clear();
      await fetch(`${host}/api/stream-loop`);
      const streamViolation = recorder.expectOne("http.repeated-call");
      expect(streamViolation).toMatchObject({
        rule: "http.repeated-call",
        route: "/api/stream-loop",
        measured: 5,
        context: { target: "GET stream.example.com/api/events/:channel" },
      });

      recorder.clear();
      await fetch(`${host}/api/opted-out`);
      recorder.expectNone("http.repeated-call");
    } finally {
      await alepha.stop();
    }
  });

  it("http.slow-upstream reports slow calls with safe <METHOD host> target and honors overrides", async ({
    expect,
  }) => {
    class Api {
      http = $inject(HttpClient);

      slow = $action({
        method: "GET",
        path: "/slow-call",
        handler: async () => {
          await this.http.fetch(
            "https://payments.example.com/v1/charges/ch_123?api_key=secret",
            {
              method: "POST",
              headers: { authorization: "Bearer secret-token" },
            },
          );
          return "ok";
        },
      });

      exempt = $action({
        method: "GET",
        path: "/slow-exempt",
        rules: {
          "http.slow-upstream": {
            enabled: false,
            reason: "long-running report export upstream",
          },
        },
        handler: async () => {
          await this.http.fetch("https://payments.example.com/v1/export");
          return "ok";
        },
      });
    }

    const alepha = Alepha.create({ env: { SERVER_PORT: 0 } })
      .with({ provide: HttpClient, use: SlowHttpClient })
      .with(AlephaServer)
      .with(Api);

    alepha.store.mut(serverRulesOptions, (current) => ({
      ...current,
      "http.slow-upstream": { enabled: true, limit: 25, coldStartLimit: 25 },
    }));

    const http = alepha.inject(HttpClient) as SlowHttpClient;
    http.delayMs = 45;

    const recorder = alepha.inject(RuntimeViolationRecorder);
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;

      await fetch(`${host}/api/slow-call`);
      const v = recorder.expectOne("http.slow-upstream");
      expect(v.measured).toBeGreaterThanOrEqual(25);
      expect(v.context).toEqual({ target: "POST payments.example.com" });
      expect(JSON.stringify(v)).not.toContain("secret");
      expect(JSON.stringify(v)).not.toContain("ch_123");

      recorder.clear();
      await fetch(`${host}/api/slow-exempt`);
      recorder.expectNone("http.slow-upstream");
    } finally {
      await alepha.stop();
    }
  });

  it("cf.subrequest-budget counts HttpClient + KV + Queue + D1 (with DATABASE_TIMEOUT=0) on workerd and stays off in tests/Node", async ({
    expect,
  }) => {
    const scope = globalThis as { Cloudflare?: unknown };
    const prevCloudflare = scope.Cloudflare;

    // 1. Off on Node (even in production)
    {
      delete scope.Cloudflare;
      const nodeApp = Alepha.create({
        env: { NODE_ENV: "production", SERVER_PORT: 0 },
      })
        .with({ provide: HttpClient, use: MemoryHttpClient })
        .with(AlephaServer);
      nodeApp.store.mut(serverRulesOptions, (current) => ({
        ...current,
        "cf.subrequest-budget": { enabled: true, limit: 50, cap: 4 },
      }));
      const recorder = nodeApp.inject(RuntimeViolationRecorder);
      const rules = nodeApp.inject(RuntimeRulesProvider);
      await nodeApp.start();
      await rules.runUnit({ kind: "job", route: "sync" }, async () => {
        rules.recordSubrequest("http", 4);
      });
      recorder.expectNone("cf.subrequest-budget");
      await nodeApp.stop();
    }

    // 2. Active on workerd in non-test mode, counting HttpClient + KV + Queue + D1 (DATABASE_TIMEOUT=0)
    try {
      scope.Cloudflare = {};
      const kvStore = new Map<string, ArrayBuffer>();
      const fakeKv = {
        get: async (key: string) => kvStore.get(key) ?? null,
        put: async (key: string, value: ArrayBuffer) => {
          kvStore.set(key, value);
        },
        delete: async (key: string) => {
          kvStore.delete(key);
        },
        list: async () => ({ keys: [], list_complete: true }),
      };
      const fakeQueue = {
        send: async () => {},
        sendBatch: async () => {},
      };
      const makeStmt = () => ({
        bind: () => makeStmt(),
        first: async () => null,
        run: async () => ({
          results: [],
          success: true,
          meta: {
            duration: 0,
            changes: 0,
            last_row_id: 0,
            served_by: "d1",
            internal_stats: null,
          },
        }),
        all: async () => ({
          results: [],
          success: true,
          meta: {
            duration: 0,
            changes: 0,
            last_row_id: 0,
            served_by: "d1",
            internal_stats: null,
          },
        }),
        raw: async () => [],
      });
      const fakeD1 = {
        prepare: () => makeStmt(),
        batch: async () => [],
        exec: async () => ({ count: 0, duration: 0 }),
        dump: async () => new ArrayBuffer(0),
      };

      const cfApp = Alepha.create({
        env: {
          NODE_ENV: "production",
          DATABASE_URL: "d1://DB",
          DATABASE_TIMEOUT: 0,
        },
      })
        .with({ provide: HttpClient, use: MemoryHttpClient })
        .with(AlephaServer)
        .with(CloudflareKVProvider)
        .with(CloudflareQueueProvider)
        .with(CloudflareD1Provider);

      cfApp.set("cloudflare.env", {
        KV_CACHE: fakeKv,
        JOBS_QUEUE: fakeQueue,
        DB: fakeD1,
      });

      cfApp.store.mut(serverRulesOptions, (current) => ({
        ...current,
        "cf.subrequest-budget": { enabled: true, limit: 70, cap: 10 },
      }));

      const http = cfApp.inject(MemoryHttpClient);
      http.on("*", "https://a.example.com/*", () => ({ ok: true }));

      const recorder = cfApp.inject(RuntimeViolationRecorder);
      const rules = cfApp.inject(RuntimeRulesProvider);
      const kv = cfApp.inject(CloudflareKVProvider);
      const queue = cfApp.inject(CloudflareQueueProvider);
      const d1 = cfApp.inject(CloudflareD1Provider);

      await cfApp.start();
      kv.connect();

      try {
        // 8 subrequests out of cap 10 = 80% > 70%
        await rules.runUnit({ kind: "job", route: "cf-worker" }, async () => {
          await http.fetch("https://a.example.com/1");
          await http.fetch("https://a.example.com/2");
          await kv.set("test", "k1", new Uint8Array([1]));
          await kv.get("test", "k1");
          await queue.push("q", "m1");
          await (d1 as any).d1.prepare("SELECT 1").all();
          await (d1 as any).d1.batch([(d1 as any).d1.prepare("SELECT 1")]);
          rules.recordSubrequest("r2");
        });

        const violation = recorder.expectOne("cf.subrequest-budget");
        expect(violation).toMatchObject({
          rule: "cf.subrequest-budget",
          route: "cf-worker",
          measured: 80,
          limit: 70,
          unit: "%",
          context: {
            subrequests: 8,
            cap: 10,
            breakdown: "d1:2,http:2,kv:2,queue:1,r2:1",
          },
        });

        // Opt-out with reason suppresses violation
        recorder.clear();
        await rules.runUnit(
          {
            kind: "job",
            route: "cf-exempt",
            overrides: {
              "cf.subrequest-budget": {
                enabled: false,
                reason: "paid tier worker with 1000 subrequest cap",
              },
            },
          },
          async () => {
            rules.recordSubrequest("http", 9);
          },
        );
        recorder.expectNone("cf.subrequest-budget");
      } finally {
        await cfApp.stop();
      }
    } finally {
      if (prevCloudflare === undefined) {
        delete scope.Cloudflare;
      } else {
        scope.Cloudflare = prevCloudflare;
      }
    }
  });
});
