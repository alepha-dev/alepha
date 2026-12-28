import { $hook, $inject, Alepha, AlephaError, z } from "alepha";
import { $logger } from "alepha/logger";
import { $tool, AlephaMcp, McpServerProvider } from "alepha/mcp";
import {
  $action,
  HttpError,
  ServerNotReadyError,
  ServerProvider,
  ServiceUnavailableError,
} from "alepha/server";
import { ServerLinksProvider } from "alepha/server/links";
import { describe, expect, it } from "vitest";

import { sigilFingerprintSource } from "../../shared/sigilFingerprint.ts";
import { SigilServerErrors } from "../SigilServerErrors.ts";
import { SigilSinkProvider } from "../SigilSinkProvider.ts";

class FakeSink extends SigilSinkProvider {
  public ingested: any[] = [];

  override async ingest(env: any) {
    this.ingested.push(env);
  }
}

const make = () =>
  Alepha.create({
    env: {
      NODE_ENV: "production",
      APP_SECRET: "test-secret",
      SERVER_PORT: 0,
    },
  }).with({ provide: SigilSinkProvider, use: FakeSink });

const emitError = (alepha: Alepha, error: unknown) =>
  alepha.events.emit("server:request:error", {
    route: { path: "/x" },
    request: {},
    error,
  } as any);

describe("SigilServerErrors", () => {
  it("tags a server crash as server-origin", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await emitError(
      alepha,
      Object.assign(new Error("boom"), { name: "TypeError" }),
    );

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    expect(sink.ingested[0].errors[0].name).toBe("TypeError");
    expect(sink.ingested[0].errors[0].origin).toBe("server");
    expect(sink.ingested[0].errors[0].sourceUrl).toBe("/x");
  });

  it("ignores 401 and 403, which are outcomes rather than crashes", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    // A logged-out visitor and an under-privileged one are routine traffic.
    // Reporting them buries the real errors under noise.
    await emitError(alepha, Object.assign(new Error("nope"), { status: 401 }));
    await emitError(alepha, Object.assign(new Error("nope"), { status: 403 }));

    expect(
      (alepha.inject(SigilSinkProvider) as FakeSink).ingested,
    ).toHaveLength(0);
  });

  it("still reports a 500", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await emitError(
      alepha,
      Object.assign(new Error("db down"), { status: 500 }),
    );

    expect(
      (alepha.inject(SigilSinkProvider) as FakeSink).ingested,
    ).toHaveLength(1);
  });
});

describe("SigilServerErrors — what counts as a crash", () => {
  /*
    Every 4xx is the app working: bad input, a path that does not exist, a
    logged-out visitor, a conflict the caller has to resolve. On anything
    reachable from the internet they arrive constantly — a scanner alone
    produces hundreds of 404s a day — and a crash inbox listing them is an
    inbox nobody opens, which costs the 5xx sitting underneath it.
  */
  const statuses = [400, 401, 403, 404, 409, 422, 429, 499];

  for (const status of statuses) {
    it(`should not report a ${status}`, async () => {
      const alepha = make();
      alepha.inject(SigilServerErrors);
      await alepha.start();

      await emitError(alepha, Object.assign(new Error("refused"), { status }));

      expect(alepha.inject(SigilSinkProvider) as FakeSink).toMatchObject({
        ingested: [],
      });
    });
  }

  it("should report a 500", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await emitError(alepha, Object.assign(new Error("boom"), { status: 500 }));

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    expect(sink.ingested).toHaveLength(1);
  });

  it("should not report the lifecycle's own 503, before ready or while stopping (#Q5330)", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    const sink = alepha.inject(SigilSinkProvider) as FakeSink;

    // Emitted from the app's own lifecycle hooks: before ready, and once
    // stop() has begun, which is when the server answers it.
    alepha.with(
      class Lifecycle {
        start = $hook({
          on: "start",
          handler: () => emitError(alepha, new ServerNotReadyError()),
        });
        stop = $hook({
          on: "stop",
          priority: "first",
          handler: () =>
            emitError(alepha, new ServerNotReadyError("Server is stopping.")),
        });
      },
    );

    await alepha.start();
    await alepha.stop();

    expect(sink.ingested).toHaveLength(0);
  });

  it("should report an upstream server's not-ready 503 re-thrown by a ready app (#Q5330)", async () => {
    // `HttpClient` rebuilds it as a `ServerNotReadyError`, but this app is
    // ready: the request it was serving really failed.
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await emitError(alepha, new ServerNotReadyError());

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    expect(sink.ingested).toHaveLength(1);
  });

  it("should report a 503 the app throws itself (#Q5330)", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await emitError(alepha, new ServiceUnavailableError("upstream down"));
    await emitError(
      alepha,
      new HttpError({ status: 503 }, { message: "maintenance" }),
    );

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    expect(sink.ingested).toHaveLength(2);
  });

  it("should report an error with no status at all", async () => {
    // No status means it never reached the point of becoming a response,
    // which is the definition of a crash.
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await emitError(alepha, new Error("uncaught"));

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    expect(sink.ingested).toHaveLength(1);
  });
});

describe("SigilServerErrors — background jobs", () => {
  it("should report a job that threw", async () => {
    /*
      Worth reporting for a reason requests are not: nobody is watching. A
      failed request produces a bad response somebody notices; a cron failing
      every night for a week produces silence, and the first sign is the work
      not having been done.
    */
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await alepha.events.emit("job:error", {
      name: "lore:errors:purge",
      error: new Error("D1 unreachable"),
      executionId: "exec-1",
    });

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    expect(sink.ingested).toHaveLength(1);
    // The job name is the source: a stack from a cron says nothing about which
    // cron, and that is the first thing anyone needs.
    expect(sink.ingested[0].errors[0]).toMatchObject({
      sourceUrl: "job:lore:errors:purge",
      origin: "server",
      message: "D1 unreachable",
    });
  });
});

describe("SigilServerErrors — batched actions", () => {
  it("should report an action that failed inside /api/_batch", async () => {
    /*
      ⚠️ Regression guard for a production blind spot (2026-08-11). The batch
      endpoint answers 200 with a per-entry error, so for as long as it kept
      its sub-request failures to itself, `server:request:error` never fired for
      them and this class never saw them. That is the path the React client
      uses by default: on a client-rendered app every API failure went
      unreported, and Lore's own crash inbox stayed empty through an outage in
      which every analytics read was 500ing.

      Driven over real HTTP rather than by emitting the event, because the
      whole defect lived in the wiring between the two — each half was
      individually fine.
    */
    class App {
      boom = $action({
        method: "POST",
        path: "/boom",
        schema: { response: z.text() },
        handler: () => {
          throw new AlephaError("db down");
        },
      });
    }

    const alepha = make().with(App).with(ServerLinksProvider);
    alepha.inject(SigilServerErrors);
    await alepha.start();

    try {
      const response = await fetch(
        `${alepha.inject(ServerProvider).hostname}/api/_batch`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify([{ action: "boom" }]),
        },
      );
      const [entry] = (await response.json()) as Array<{ requestId: string }>;

      const sink = alepha.inject(SigilSinkProvider) as FakeSink;
      expect(sink.ingested).toHaveLength(1);
      // The request id the browser was handed, so its report of the same
      // failure is tied to this one (#Q4404).
      expect(entry.requestId).toBeTruthy();
      expect(sink.ingested[0].errors[0]).toMatchObject({
        sourceUrl: "/api/boom",
        origin: "server",
        message: "db down",
        requestId: entry.requestId,
      });
    } finally {
      await alepha.stop();
    }
  });
});

describe("SigilServerErrors — error-level logs", () => {
  class Worker {
    protected readonly log = $logger();

    public swallow(error: Error) {
      this.log.error("best-effort step failed", error);
    }

    public swallowNested(error: Error) {
      this.log.error("best-effort step failed", { error, step: "links" });
    }

    public warn() {
      this.log.warn("expected condition");
    }

    public plain(message = "something is off") {
      this.log.error(message);
    }

    public withData(message: string, data: Record<string, unknown>) {
      this.log.error(message, data);
    }
  }

  const setup = async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    const worker = alepha.inject(Worker);
    await alepha.start();
    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    const errors = () => sink.ingested.flatMap((it) => it.errors);
    return { alepha, sink, errors, worker };
  };

  it("records one error for a caught-and-logged error, with its stack", async () => {
    const { errors, worker } = await setup();
    const error = Object.assign(new Error("links sync failed"), {
      name: "DbError",
    });

    worker.swallow(error);

    await expect.poll(() => errors().length).toBe(1);
    expect(errors()[0]).toMatchObject({
      name: "DbError",
      // The log line's message in front of the error's own (#Q3760).
      message: "best-effort step failed: links sync failed",
      origin: "server",
    });
    expect(errors()[0].sourceUrl).toMatch(/^log:/);
    expect(errors()[0].stack).toContain("links sync failed");
  });

  it("reads the Error from data.error, and the message alone when there is none", async () => {
    const { errors, worker } = await setup();

    worker.swallowNested(new Error("nested"));
    worker.plain();

    await expect.poll(() => errors().length).toBe(2);
    expect(
      errors()
        .map((it) => String(it.message))
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(["best-effort step failed: nested", "something is off"]);
  });

  it("groups a message-only log by its message, so two messages are two errors and a repeat is one (#Q4329)", async () => {
    const { errors, worker } = await setup();

    worker.plain("Agent job work-epic timed out");
    worker.plain("Agent job work-epic failed");
    worker.plain("Agent job work-epic timed out");

    await expect.poll(() => errors().length).toBe(3);
    const fingerprints = errors().map((it) =>
      sigilFingerprintSource(String(it.name), String(it.stack)),
    );
    expect(fingerprints[0]).toBe(fingerprints[2]);
    expect(fingerprints[0]).not.toBe(fingerprints[1]);
  });

  it("carries a failed agent job's ids beside its message, while two runs keep one fingerprint (#Q4748)", async () => {
    const { errors, worker } = await setup();

    const run = (jobId: string) => ({
      projectId: 74,
      jobId,
      prompt: "work-quest",
      status: "failed",
      reason: "Bay lost the run: exit 1",
    });
    worker.withData("Agent job work-quest failed", run("job-a"));
    worker.withData("Agent job work-quest failed", run("job-b"));

    await expect.poll(() => errors().length).toBe(2);
    const [first, second] = errors();
    expect(
      sigilFingerprintSource(String(first.name), String(first.stack)),
    ).toBe(sigilFingerprintSource(String(second.name), String(second.stack)));
    expect(first.message).toBe("Agent job work-quest failed");
    // Identifiers only: the reason is free text, and stays in the log.
    expect(first.context).toEqual({
      projectId: "74",
      jobId: "job-a",
      prompt: "work-quest",
      status: "failed",
    });
    expect(second.context.jobId).toBe("job-b");
  });

  it("keeps a logged Error's context too, and sends none when the data holds no identifier", async () => {
    const { errors, worker } = await setup();

    worker.withData("sync failed", {
      error: new Error("down"),
      step: "links",
    });
    worker.withData("nothing to name", { reason: "ECONNRESET", ip: "1.2.3.4" });

    await expect.poll(() => errors().length).toBe(2);
    expect(errors()[0].context).toEqual({ step: "links" });
    expect(errors()[1].context).toBeUndefined();
  });

  it("ignores warnings", async () => {
    const { errors, worker } = await setup();

    worker.warn();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errors()).toHaveLength(0);
  });

  it("records a 5xx once, whether the request hook or its log line comes first", async () => {
    const { alepha, errors, worker } = await setup();
    const first = new Error("db down");
    const second = new Error("db down again");

    await emitError(alepha, first);
    worker.swallow(first);
    worker.swallow(second);
    await emitError(alepha, second);

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(errors()).toHaveLength(2);
  });

  it("does not feed back an error logged while ingesting", async () => {
    class LoopingSink extends FakeSink {
      public readonly worker = $inject(Worker);
      override async ingest(env: any) {
        this.ingested.push(env);
        this.worker.plain();
      }
    }
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    }).with({ provide: SigilSinkProvider, use: LoopingSink });
    alepha.inject(SigilServerErrors);
    await alepha.start();
    const sink = alepha.inject(SigilSinkProvider) as LoopingSink;

    sink.worker.swallow(new Error("first"));

    await expect.poll(() => sink.ingested.length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sink.ingested).toHaveLength(1);
  });

  it("records one error for a failing MCP tool", async () => {
    const alepha = make().with(AlephaMcp);
    class Tools {
      failing = $tool({
        description: "Failing tool",
        handler: async () => {
          throw new Error("tool blew up");
        },
      });
    }
    alepha.with(Tools);
    alepha.inject(SigilServerErrors);
    await alepha.start();
    const sink = alepha.inject(SigilSinkProvider) as FakeSink;

    await alepha.inject(McpServerProvider).handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "failing", arguments: {} },
    });

    await expect.poll(() => sink.ingested.length).toBe(1);
    expect(sink.ingested[0].errors[0].message).toBe(
      `MCP tool "failing" failed: tool blew up`,
    );
  });
});

describe("SigilServerErrors — what explains an error (#Q3760)", () => {
  class DbError extends AlephaError {
    override name = "DbError";
  }

  class App {
    protected readonly log = $logger();

    page = $action({
      method: "GET",
      path: "/projects/:slug/request",
      schema: { params: z.object({ slug: z.text() }), response: z.text() },
      handler: () => {
        const driver = Object.assign(
          new Error("D1_ERROR: no such column: quests.archived_at"),
          { name: "D1Error" },
        );
        const error = new DbError("Query select has failed", {
          cause: driver,
        });
        // Caught and logged, as a best-effort SSR step does: no request
        // fails, so only the log line reports it.
        this.log.error("SSR rendering error", error);
        return "rendered";
      },
    });
  }

  it("reports a logged DbError with its driver cause, the logged message and the route pattern", async () => {
    const alepha = make().with(App);
    alepha.inject(SigilServerErrors);
    await alepha.start();
    try {
      const response = await fetch(
        `${alepha.inject(ServerProvider).hostname}/api/projects/acme/request`,
      );
      expect(response.status).toBe(200);

      const sink = alepha.inject(SigilSinkProvider) as FakeSink;
      const errors = () => sink.ingested.flatMap((it) => it.errors);
      await expect.poll(() => errors().length).toBe(1);
      const [reported] = errors();

      expect(reported.name).toBe("DbError");
      expect(reported.message).toBe(
        "SSR rendering error: Query select has failed",
      );
      expect(reported.stack).toContain(
        "\nCaused by: D1Error: D1_ERROR: no such column: quests.archived_at",
      );
      // The pattern, never the concrete URL.
      expect(reported.sourceUrl).toMatch(/ \/api\/projects\/:slug\/request$/);
      expect(reported.sourceUrl).not.toContain("acme");
      expect(reported.sourceUrl).toMatch(/^log:/);
      // Safe route params travel in context beside the pattern (#Q4942).
      expect(reported.context).toEqual({ slug: "acme" });

      // The fingerprint keys on the first frame, before the chain: the
      // cause does not move an existing group.
      const firstFrame = reported.stack
        .split("\n")
        .find((line: string) => /^\s*at\s/.test(line));
      expect(firstFrame).toBeDefined();
      expect(reported.stack.indexOf(firstFrame)).toBeLessThan(
        reported.stack.indexOf("Caused by:"),
      );
    } finally {
      await alepha.stop();
    }
  });

  it("stops a cyclic cause chain and keeps the stack within its cap", async () => {
    const alepha = make();
    const errors = alepha.inject(SigilServerErrors) as any;
    const a = new Error("a") as Error & { cause?: unknown };
    const b = new Error("b", { cause: a });
    a.cause = b;
    a.stack = `Error: a\n${"    at frame (file.js:1:1)\n".repeat(400)}`;

    const report = errors.toError(a, "log:x");

    expect(report.stack.match(/Caused by:/g)).toHaveLength(1);
    expect(report.stack).toContain("Caused by: Error: b");
    expect(report.stack.length).toBeLessThanOrEqual(4096);
  });
});

describe("SigilServerErrors — route param context (#Q4942)", () => {
  it("attaches scrubbed route params on server:request:error while keeping sourceUrl as the pattern and fingerprints stable", async () => {
    class App {
      crash = $action({
        method: "GET",
        path: "/projects/:projectSlug/items/:id",
        schema: {
          params: z.object({ projectSlug: z.text(), id: z.text() }),
          response: z.text(),
        },
        handler: () => {
          throw new AlephaError("loader boom");
        },
      });
    }

    const alepha = make().with(App);
    alepha.inject(SigilServerErrors);
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;
      const first = await fetch(`${host}/api/projects/myapp/items/12`);
      const second = await fetch(`${host}/api/projects/acme/items/99`);
      expect(first.status).toBe(500);
      expect(second.status).toBe(500);

      const sink = alepha.inject(SigilSinkProvider) as FakeSink;
      const errors = () => sink.ingested.flatMap((it) => it.errors);
      await expect.poll(() => errors().length).toBe(2);
      const [a, b] = errors();

      expect(a.sourceUrl).toBe("/api/projects/:projectSlug/items/:id");
      expect(a.sourceUrl).not.toContain("myapp");
      expect(a.context).toEqual({ projectSlug: "myapp", id: "12" });
      expect(b.context).toEqual({ projectSlug: "acme", id: "99" });
      expect(sigilFingerprintSource(String(a.name), String(a.stack))).toBe(
        sigilFingerprintSource(String(b.name), String(b.stack)),
      );
    } finally {
      await alepha.stop();
    }
  });

  it("merges route params on in-request log:entry with explicit entry.data taking precedence", async () => {
    class App {
      protected readonly log = $logger();

      override = $action({
        method: "GET",
        path: "/spaces/:projectSlug/jobs/:id",
        schema: {
          params: z.object({ projectSlug: z.text(), id: z.text() }),
          response: z.text(),
        },
        handler: () => {
          this.log.error("loader failed", {
            projectSlug: "explicit-slug",
            step: "load",
          });
          return "ok";
        },
      });
    }

    const alepha = make().with(App);
    alepha.inject(SigilServerErrors);
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;
      const res = await fetch(`${host}/api/spaces/myapp/jobs/42`);
      expect(res.status).toBe(200);

      const sink = alepha.inject(SigilSinkProvider) as FakeSink;
      const errors = () => sink.ingested.flatMap((it) => it.errors);
      await expect.poll(() => errors().length).toBe(1);
      const [reported] = errors();

      expect(reported.sourceUrl).toMatch(
        / \/api\/spaces\/:projectSlug\/jobs\/:id$/,
      );
      expect(reported.sourceUrl).not.toContain("myapp");
      expect(reported.context).toEqual({
        projectSlug: "explicit-slug",
        step: "load",
        id: "42",
      });
    } finally {
      await alepha.stop();
    }
  });

  it("drops secret route params like :token and :code on both request errors and logged errors", async () => {
    class App {
      protected readonly log = $logger();

      push = $action({
        method: "GET",
        path: "/uptime/push/:token",
        schema: { params: z.object({ token: z.text() }), response: z.text() },
        handler: () => {
          throw new AlephaError("push crash");
        },
      });

      invite = $action({
        method: "GET",
        path: "/invite/:code",
        schema: { params: z.object({ code: z.text() }), response: z.text() },
        handler: () => {
          this.log.error("invite lookup failed", new Error("db timeout"));
          return "ok";
        },
      });
    }

    const alepha = make().with(App);
    alepha.inject(SigilServerErrors);
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;
      await fetch(`${host}/api/uptime/push/secret-token-value`);
      await fetch(`${host}/api/invite/secret-invite-code`);

      const sink = alepha.inject(SigilSinkProvider) as FakeSink;
      const errors = () => sink.ingested.flatMap((it) => it.errors);
      await expect.poll(() => errors().length).toBe(2);

      for (const reported of errors()) {
        expect(reported.context).toBeUndefined();
        expect(JSON.stringify(reported)).not.toContain("secret-token-value");
        expect(JSON.stringify(reported)).not.toContain("secret-invite-code");
      }
    } finally {
      await alepha.stop();
    }
  });

  it("reads alepha.http.request via getUntracked so an error log never marks a page render personal (#E78)", async () => {
    const alepha = make();
    class Probe {
      protected readonly log = $logger();
      public fail() {
        this.log.error("Page loader has failed", new Error("db ceiling"));
      }
    }
    const probe = alepha.inject(Probe);
    alepha.inject(SigilServerErrors);
    await alepha.start();
    try {
      alepha.store.markPersonal("alepha.http.request");
      let personalCount = -1;
      let firstPersonal: unknown;

      await alepha.context.run(async () => {
        alepha.context.set("alepha.server.route", "/:projectSlug");
        alepha.context.set("alepha.http.request", {
          params: { projectSlug: "myapp", token: "secret-should-drop" },
        });
        const recorder = alepha.store.startRecording();
        probe.fail();
        const sink = alepha.inject(SigilSinkProvider) as FakeSink;
        await expect
          .poll(() => sink.ingested.flatMap((it) => it.errors).length)
          .toBe(1);
        personalCount = recorder.personalCount;
        firstPersonal = recorder.first;
      });

      const sink = alepha.inject(SigilSinkProvider) as FakeSink;
      const [reported] = sink.ingested.flatMap((it) => it.errors);
      expect(reported.sourceUrl).toMatch(/ \/:projectSlug$/);
      expect(reported.context).toEqual({ projectSlug: "myapp" });
      expect(personalCount).toBe(0);
      expect(firstPersonal).toBeUndefined();
    } finally {
      await alepha.stop();
    }
  });
});

describe("SigilServerErrors — SCHEMA_VALIDATION fingerprinting (#Q5497)", () => {
  it("separates SCHEMA_VALIDATION crashes across unrelated routes while keeping one fingerprint per route across deploys", async () => {
    class App {
      trust = $action({
        method: "POST",
        path: "/projects/:projectId/errors/trust",
        schema: {
          params: z.object({ projectId: z.text() }),
          response: z.object({ count: z.integer() }),
        },
        handler: () => ({ count: "not-a-number" }) as any,
      });

      session = $action({
        method: "GET",
        path: "/projects/:projectId/chat/assistant/session",
        schema: {
          params: z.object({ projectId: z.text() }),
          response: z.object({ description: z.text() }),
        },
        handler: () => ({ description: 123 }) as any,
      });
    }

    const alepha = make().with(App).with(ServerLinksProvider);
    alepha.inject(SigilServerErrors);
    await alepha.start();
    try {
      const host = alepha.inject(ServerProvider).hostname;
      const r1 = await fetch(`${host}/api/projects/12/errors/trust`, {
        method: "POST",
      });
      const r2 = await fetch(`${host}/api/projects/99/errors/trust`, {
        method: "POST",
      });
      const r3 = await fetch(`${host}/api/projects/12/chat/assistant/session`);
      // Same GET action invoked through POST /api/_batch must keep its GET
      // route and collapse into the exact same fingerprint as a direct GET.
      const r4 = await fetch(`${host}/api/_batch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          { action: "session", params: { projectId: "99" } },
        ]),
      });
      expect(r1.status).toBe(500);
      expect(r2.status).toBe(500);
      expect(r3.status).toBe(500);
      expect(r4.status).toBe(200);

      const sink = alepha.inject(SigilSinkProvider) as FakeSink;
      const errors = () => sink.ingested.flatMap((it) => it.errors);
      await expect.poll(() => errors().length).toBe(4);
      const [trust1, trust2, sessionDirect, sessionBatched] = errors();

      expect(trust1.name).toBe("SCHEMA_VALIDATION");
      expect(sessionDirect.name).toBe("SCHEMA_VALIDATION");
      expect(sessionBatched.name).toBe("SCHEMA_VALIDATION");
      expect(trust1.route).toBe("POST /api/projects/:projectId/errors/trust");
      expect(trust2.route).toBe("POST /api/projects/:projectId/errors/trust");
      expect(sessionDirect.route).toBe(
        "GET /api/projects/:projectId/chat/assistant/session",
      );
      expect(sessionBatched.route).toBe(
        "GET /api/projects/:projectId/chat/assistant/session",
      );

      const fpOf = (err: any) =>
        sigilFingerprintSource(
          String(err.name),
          String(err.stack),
          err.action,
          err.origin === "server" ? err.route || err.sourceUrl : undefined,
        );

      expect(fpOf(trust1)).toBe(fpOf(trust2));
      expect(fpOf(sessionDirect)).toBe(fpOf(sessionBatched));
      expect(fpOf(trust1)).not.toBe(fpOf(sessionDirect));

      // Across deploys the server bundle chunk hash and line numbers move,
      // yet the same route keeps one stable fingerprint.
      const rebuiltBefore =
        "SCHEMA_VALIDATION: Invalid input\n    at validate (/app/server/bun/B2BjxfJ8.js:14:912)";
      const rebuiltAfter =
        "SCHEMA_VALIDATION: Invalid input\n    at validate (/app/server/bun/DpHV9kO-.js:201:7)";
      expect(
        sigilFingerprintSource(
          trust1.name,
          rebuiltBefore,
          undefined,
          trust1.route,
        ),
      ).toBe(
        sigilFingerprintSource(
          trust1.name,
          rebuiltAfter,
          undefined,
          trust1.route,
        ),
      );
    } finally {
      await alepha.stop();
    }
  });
});

describe("SigilServerErrors — process.heap-growth violations (#Q5688)", () => {
  it("surfaces startHeapMb -> endHeapMb, RSS, and windows on heap-mode violations and preserves context + fingerprint", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await alepha.events.emit("runtime:rule:violated", {
      rule: "process.heap-growth",
      measured: 72.7,
      limit: 64,
      unit: "MB",
      coldStart: false,
      context: {
        target: "heap",
        windows: 5,
        startHeapMb: 110,
        endHeapMb: 183,
        rssMb: 312,
        stack: "none",
      },
    } as any);

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    const [reported] = sink.ingested.flatMap((it) => it.errors);
    expect(reported).toMatchObject({
      name: "RuntimeViolation: process.heap-growth",
      action: "process.heap-growth heap",
      message:
        "72.7 MB over the limit of 64 MB (heap 110 -> 183 MB, RSS 312 MB, 5 windows)",
      context: {
        windows: "5",
        startHeapMb: "110",
        endHeapMb: "183",
        rssMb: "312",
      },
    });
  });

  it("surfaces RSS and heapUsedMb on rss-mode violations while keeping stable rss action", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    await alepha.events.emit("runtime:rule:violated", {
      rule: "process.heap-growth",
      measured: 1120,
      limit: 1024,
      unit: "MB",
      coldStart: false,
      context: {
        target: "rss",
        rssMb: 1120,
        heapUsedMb: 640,
        stack: "none",
      },
    } as any);

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    const [reported] = sink.ingested.flatMap((it) => it.errors);
    expect(reported).toMatchObject({
      name: "RuntimeViolation: process.heap-growth",
      action: "process.heap-growth rss",
      message: "1120 MB over the limit of 1024 MB (RSS 1120 MB, heap 640 MB)",
      context: {
        rssMb: "1120",
        heapUsedMb: "640",
      },
    });
  });

  // #Q6456
  it("keeps one error for every stall of the database, and says how many statements waited", async () => {
    const alepha = make();
    alepha.inject(SigilServerErrors);
    await alepha.start();

    for (const oldest of ["select club", "insert orders"]) {
      await alepha.events.emit("runtime:rule:violated", {
        rule: "db.stalled",
        measured: 702,
        limit: 500,
        unit: "ms",
        coldStart: false,
        context: {
          target: "database",
          statements: 4,
          shapes: "select club, insert orders",
          oldest,
          oldestAt: "at ClubService.get (ClubService.ts:20:5)",
        },
      } as any);
    }

    const sink = alepha.inject(SigilSinkProvider) as FakeSink;
    const reported = sink.ingested.flatMap((it) => it.errors);
    expect(reported.map(({ action, stack }) => [action, stack])).toEqual([
      ["db.stalled database", ""],
      ["db.stalled database", ""],
    ]);
    expect(reported[0]?.message).toBe(
      "702 ms over the limit of 500 ms (4 statements held up at once, the oldest: select club at ClubService.get (ClubService.ts:20:5))",
    );
  });
});
