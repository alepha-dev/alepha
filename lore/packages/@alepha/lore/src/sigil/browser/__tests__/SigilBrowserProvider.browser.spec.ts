import { Alepha, SchemaValidationError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { FormValidationError } from "alepha/react/form";
import {
  AlephaReactRouter,
  ReactRuntimeRules,
  type ReactRouterState,
} from "alepha/react/router";
import { describe, expect, it } from "vitest";

import { sigilClientAtom } from "../../shared/sigilClientAtom.ts";
import { SigilBrowserProvider } from "../SigilBrowserProvider.ts";

/**
 * Reaches the first-ingest trigger, which is otherwise driven by a
 * `PerformanceObserver` and a two-second timer — neither of which a test
 * should have to wait on.
 */
class TestSigilBrowserProvider extends SigilBrowserProvider {
  public testSetFirstIngestDelay(ms: number) {
    this.firstIngestDelayMs = ms;
  }
  public testLcpArrived() {
    this.onLcpArrived();
  }
  public testSetDwell(ms: number) {
    this.dwellMs = ms;
  }
}

/**
 * Captures the envelopes that reach the wire, narrowed to one path.
 *
 * The queue is drained by the send, so anything read from `debugPending*`
 * after a flush is empty whether the row was sent or never recorded at all.
 * What these tests are about is which request a row leaves in, and only the
 * wire can answer that.
 *
 * Narrowed because jsdom keeps one `window` for the whole file while the
 * provider attaches its `scroll`, `click` and `pagehide` listeners for the life
 * of the page. Every container an earlier test built is therefore still
 * listening when a later one dispatches, and its requests land in the same
 * recorder. Giving each test a path of its own is what keeps them apart.
 *
 * `globalThis.fetch` is replaced rather than mocked: the provider builds its
 * sender inside a `start` hook, so there is nothing to substitute through DI,
 * and a plain assignment keeps the test free of `vi.mock`.
 */
const recordIngests = (path: string) => {
  const all: any[] = [];
  const originalFetch = globalThis.fetch;
  const originalUrl = location.pathname + location.search;
  globalThis.fetch = (async (_url: any, init: any) => {
    all.push(JSON.parse(init.body));
    return { json: async () => ({ ok: true }) };
  }) as any;
  history.replaceState({}, "", path);
  return {
    sent: () =>
      all.filter((env: any) =>
        [
          ...(env.views ?? []),
          ...(env.engagements ?? []),
          ...(env.vitals ?? []),
        ].some((row: any) => row.path === path),
      ),
    restore: () => {
      globalThis.fetch = originalFetch;
      history.replaceState({}, "", originalUrl);
    },
  };
};

describe("SigilBrowserProvider", () => {
  describe("where envelopes are posted", () => {
    const urlOf = async (hostname?: string) => {
      const alepha = Alepha.create({
        env: {
          NODE_ENV: "production",
          APP_SECRET: "test-secret",
          SERVER_PORT: 0,
        },
      });
      if (hostname) {
        alepha.store.set("alepha.server.links.options", {
          batch: true,
          remoteRegistryTtl: 300,
          hostname,
        });
      }
      const provider = alepha.inject(SigilBrowserProvider) as unknown as {
        ingestUrl(): string;
      };
      return provider.ingestUrl();
    };

    it("posts to its own origin on a website", async () => {
      expect(await urlOf()).toBe("/api/sigil/ingest");
    });

    it("posts to the API origin in a native shell", async () => {
      expect(await urlOf("https://api.example.app")).toBe(
        "https://api.example.app/api/sigil/ingest",
      );
    });
  });

  it("enqueues a pageview on react:transition:end (prod + browser)", async () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });
    const provider = alepha.inject(SigilBrowserProvider);
    await alepha.start();
    alepha.store.set(sigilClientAtom, {
      enabled: { views: true, errors: true, vitals: true },
      feedbackButtonExcludedPaths: [],
      configAt: Date.now(),
    });
    // Hydration first — a transition before it is the hydration render itself,
    // which `react:browser:render:before` owns.
    await (alepha.events as any).emit("react:browser:render:before", {});
    await (alepha.events as any).emit("react:transition:end", {
      state: { url: { pathname: "/dash" } },
    });
    expect(provider.debugPendingViews()).toContain("/dash");
  });

  it("hands the sink integers: CLS scaled, milliseconds rounded", async () => {
    const { sent, restore } = recordIngests("/vitals-scale");
    try {
      const alepha = Alepha.create({
        env: {
          NODE_ENV: "production",
          APP_SECRET: "test-secret",
          SERVER_PORT: 0,
        },
      });
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });

      for (const [metric, value] of [
        ["cls", 0.123],
        ["lcp", 2345.6],
      ] as const) {
        await alepha.events.emit("react:vital:measured", {
          metric,
          value,
          path: "/vitals-scale",
        });
      }
      await (provider as any).queue.flush();

      const vitals = sent().flatMap((env: any) => env.vitals ?? []);
      expect(
        vitals.map(({ metric, value, path }: any) => ({ metric, value, path })),
      ).toEqual([
        { metric: "cls", value: 123, path: "/vitals-scale" },
        { metric: "lcp", value: 2346, path: "/vitals-scale" },
      ]);
    } finally {
      restore();
    }
  });

  /**
   * jsdom's `document.referrer` is a getter with no setter, and the value is
   * fixed at document creation. Redefining the property is the only way to
   * drive it, and it is done per-test rather than in a shared setup so a test
   * that does not care keeps jsdom's own empty default.
   */
  const withReferrer = (value: string) => {
    const original = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "referrer",
    );
    Object.defineProperty(document, "referrer", {
      configurable: true,
      get: () => value,
    });
    return () => {
      delete (document as any).referrer;
      if (original)
        Object.defineProperty(Document.prototype, "referrer", original);
    };
  };

  const prodAlepha = () =>
    Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });

  /**
   * Quest #1335. `react:action:error` fires for every failed `$client` call,
   * so every 4xx an API handed a form arrived as a crash: a mistyped
   * password, a duplicate email on register, a 403 on a page the visitor may
   * not see. The server side had decided this question long ago
   * (`SigilServerErrors.isCrash`) and the browser side had no filter at all.
   */
  describe("a refusal is not a crash", () => {
    const startedProvider = async () => {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });
      return { alepha, provider };
    };

    it("drops a 4xx from a failed action", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        error: Object.assign(new Error("Invalid credentials"), { status: 401 }),
      });
      expect(provider.debugPendingErrors()).toEqual([]);
    });

    /**
     * #Q2345. A caller that passed `onError` marks its failure `handled`, so
     * no toast shows it. That is the whole of what the flag decides: a quiet
     * 5xx is still a fault, and still an error.
     */
    it("keeps a 5xx its caller handled", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        type: "custom",
        handled: true,
        error: Object.assign(new Error("Quiet but broken"), { status: 503 }),
      });
      expect(provider.debugPendingErrors()).toEqual(["Quiet but broken"]);
    });

    it("keeps a 5xx from the same source", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        error: Object.assign(new Error("Internal Server Error"), {
          status: 500,
        }),
      });
      expect(provider.debugPendingErrors()).toEqual(["Internal Server Error"]);
    });

    /**
     * #Q5334. A page whose `$client` call reaches a server still starting
     * during a deploy gets the lifecycle's 503, `SERVER_NOT_READY`: the
     * server restarting, not a fault of the page. Any other 503 is one.
     */
    it("drops the lifecycle's not-ready 503, and keeps any other 503", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        type: "query",
        error: Object.assign(new Error("Server is not ready yet"), {
          name: "SERVER_NOT_READY",
          status: 503,
        }),
      });
      expect(provider.debugPendingErrors()).toEqual([]);
      await (alepha.events as any).emit("react:action:error", {
        type: "query",
        error: Object.assign(new Error("Service Unavailable"), {
          name: "SERVICE_UNAVAILABLE",
          status: 503,
        }),
      });
      expect(provider.debugPendingErrors()).toEqual(["Service Unavailable"]);
    });

    /**
     * #Q4404. A failed `$client` call said only "Internal Server Error":
     * the report now names the action the client stamped on the error, its
     * route, and the response's request id.
     */
    it("names the failed action and carries the response's request id", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        type: "query",
        error: Object.assign(new Error("Internal Server Error"), {
          name: "INTERNAL_SERVER_ERROR",
          status: 500,
          stack: "",
          data: { status: 500, requestId: "req-42" },
          action: { name: "listPrompts", method: "GET", path: "/api/prompts" },
        }),
      });
      expect(provider.debugPendingErrorRecords()).toEqual([
        expect.objectContaining({
          name: "INTERNAL_SERVER_ERROR",
          message: "listPrompts: Internal Server Error",
          action: "listPrompts",
          route: "GET /api/prompts",
          requestId: "req-42",
        }),
      ]);
    });

    it("keeps an error with no status at all", async () => {
      // A missing status means the error never became a response, which is
      // the definition of a crash - and is what keeps a plain render
      // `TypeError` reporting.
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        error: new TypeError("x is not a function"),
      });
      expect(provider.debugPendingErrors()).toEqual(["x is not a function"]);
    });

    /**
     * Error #585, #Q2343: a person submitting the quest form without a
     * title filed a crash. `FormModel` hands a schema refusal on as a
     * `FormValidationError`, which carries no status, so `isCrash` kept it.
     */
    it("drops a form's own validation refusal", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        type: "form",
        id: "quest-create",
        error: new FormValidationError({
          message: "'title' is required",
          path: "/title",
        }),
      });
      expect(provider.debugPendingErrors()).toEqual([]);
    });

    it("keeps a SchemaValidationError raised inside a form's handler", async () => {
      // A `$client` response that broke its own schema, surfacing through
      // the form that called it: a fault on the server's side, not a refusal
      // of anything the person typed.
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        type: "form",
        id: "quest-create",
        error: new SchemaValidationError({
          message: "'id' is required",
          path: "/id",
        }),
      });
      expect(provider.debugPendingErrors()).toEqual([
        "Invalid input: 'id' is required at /id",
      ]);
    });

    it("keeps a SchemaValidationError from an action that is not a form", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:action:error", {
        type: "action",
        error: new SchemaValidationError({
          message: "'items' is required",
          path: "/items",
        }),
      });
      expect(provider.debugPendingErrors()).toEqual([
        "Invalid input: 'items' is required at /items",
      ]);
    });

    it("applies the same rule to an unhandled rejection", async () => {
      // The three sources share one boundary: which listener saw it is not
      // part of whether a refusal is a crash.
      const { provider } = await startedProvider();
      window.dispatchEvent(
        Object.assign(new Event("unhandledrejection"), {
          reason: Object.assign(new Error("Forbidden"), { status: 403 }),
        }),
      );
      expect(provider.debugPendingErrors()).toEqual([]);
    });
  });

  /**
   * Quest #1328. `ReactBrowserRendererProvider` passes `onRecoverableError`,
   * which REPLACES React's default `reportError` - so a hydration mismatch no
   * longer reaches the `window.onerror` listener at all and this event is the
   * only path left. The old report was a minified `#418` with blank arguments;
   * the point of the new one is what it carries.
   */
  describe("a hydration mismatch is reported with its component stack", () => {
    const startedProvider = async () => {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });
      return { alepha, provider };
    };

    it("appends the component stack to the stack the sink fingerprints on", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:render:recovered", {
        error: Object.assign(new Error("Suspense retry failed"), {
          stack: "Error: Suspense retry failed\n    at renderRoot",
        }),
        componentStack: "\n    at StatusBar\n    at Layout",
      });

      expect(provider.debugPendingErrors()).toEqual(["Suspense retry failed"]);
      // The subtree is what separates one mismatch from another, so it belongs
      // in the field the fingerprint is taken over.
      expect(provider.debugPendingErrorStacks()[0]).toContain("at StatusBar");
    });

    it("skips hydration mismatches in react:render:recovered so ReactRuntimeRules reports them once as ui.hydration-mismatch (#Q5387)", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:render:recovered", {
        error: new Error(
          "Minified React error #418; visit https://react.dev/errors/418",
        ),
        componentStack: "\n    at StatusBar\n    at Layout",
      });
      await (alepha.events as any).emit("react:render:recovered", {
        error: new Error(
          "Hydration failed because the server rendered HTML didn't match the client.",
        ),
      });
      // Neither hydration error is double-reported as a normal client crash.
      expect(provider.debugPendingErrors()).toEqual([]);

      // The structured violation from ReactRuntimeRules still lands once.
      await alepha.events.emit("runtime:rule:violated", {
        rule: "ui.hydration-mismatch",
        route: "/projects/:slug",
        measured: 1,
        limit: 0,
        unit: "count",
        coldStart: false,
        context: {
          target: "/projects/:slug",
          action: "ui.hydration-mismatch /projects/:slug",
        },
      });
      const queued = provider.debugPendingErrorRecords();
      expect(queued).toHaveLength(1);
      expect(queued[0]?.name).toBe("RuntimeViolation: ui.hydration-mismatch");
    });

    it("reports one with no component stack rather than dropping it", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:render:recovered", {
        error: new Error("Recovered, no stack"),
      });
      expect(provider.debugPendingErrors()).toEqual(["Recovered, no stack"]);
    });

    // The same `isCrash` gate as every other source: a recoverable error
    // carrying a 4xx is the app working, and an inbox listing those is an
    // inbox nobody opens.
    it("drops a 4xx like every other source", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:render:recovered", {
        error: Object.assign(new Error("Forbidden"), { status: 403 }),
      });
      expect(provider.debugPendingErrors()).toEqual([]);
    });
  });

  /**
   * #Q3186. React fires no `window.error` for an error a boundary caught, so a
   * page that crashed into its fallback reported nothing at all.
   * `ReactBrowserRendererProvider` emits `react:render:caught` from
   * `onCaughtError`, and this listener is the only path these have.
   */
  describe("a render crash an error boundary caught is reported", () => {
    const startedProvider = async (errors = true) => {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });
      return { alepha, provider };
    };

    it("reports it with the component stack appended", async () => {
      const { alepha, provider } = await startedProvider();
      await alepha.events.emit("react:render:caught", {
        error: Object.assign(new Error("page exploded"), {
          stack: "Error: page exploded\n    at QuestPage",
        }),
        componentStack: "\n    at QuestPage\n    at NestedView",
      });

      expect(provider.debugPendingErrors()).toEqual(["page exploded"]);
      expect(provider.debugPendingErrorStacks()[0]).toContain("at NestedView");
    });

    it("drops a 4xx like every other source", async () => {
      const { alepha, provider } = await startedProvider();
      await alepha.events.emit("react:render:caught", {
        error: Object.assign(new Error("Not found"), { status: 404 }),
      });
      expect(provider.debugPendingErrors()).toEqual([]);
    });

    it("reports nothing when the project turned errors off", async () => {
      const { alepha, provider } = await startedProvider(false);
      await alepha.events.emit("react:render:caught", {
        error: new Error("page exploded"),
      });
      expect(provider.debugPendingErrors()).toEqual([]);
    });
  });

  /**
   * #Q5147. A page whose loader threw, replaced by the route's error page,
   * reported nothing: no boundary caught it and no transition failed.
   */
  describe("a page layer replaced by its error page is reported", () => {
    const startedProvider = async () => {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });
      return { alepha, provider };
    };

    it("reports a loader's failure", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:layer:error", {
        error: Object.assign(new Error("getEpicByNumber: timed out"), {
          status: 500,
        }),
        route: "projectEpic",
        state: {},
      });
      expect(provider.debugPendingErrors()).toEqual([
        "getEpicByNumber: timed out",
      ]);
    });

    it("drops a 404 page like every other source", async () => {
      const { alepha, provider } = await startedProvider();
      await (alepha.events as any).emit("react:layer:error", {
        error: Object.assign(new Error("Epic not found"), { status: 404 }),
        route: "projectEpic",
        state: {},
      });
      expect(provider.debugPendingErrors()).toEqual([]);
    });
  });

  it("attaches the referrer host to the landing pageview", async () => {
    const restore = withReferrer("https://news.ycombinator.com/item?id=42");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();

      await (alepha.events as any).emit("react:browser:render:before", {});

      expect(provider.debugPendingViews()).toEqual(["/"]);
      // Host only. The path and query belong to a third-party page.
      expect(provider.debugPendingViewReferrers()).toEqual([
        "news.ycombinator.com",
      ]);
    } finally {
      restore();
    }
  });

  it("leaves the referrer off every view after the landing one", async () => {
    const restore = withReferrer("https://news.ycombinator.com/item?id=42");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });

      await (alepha.events as any).emit("react:browser:render:before", {});
      await (alepha.events as any).emit("react:transition:end", {
        state: { url: { pathname: "/docs" } },
      });
      await (alepha.events as any).emit("react:transition:end", {
        state: { url: { pathname: "/docs/guides" } },
      });

      // `document.referrer` does not change across a client-side navigation.
      // Attaching it to each view would report one arrival from Hacker News
      // as three.
      expect(provider.debugPendingViews()).toEqual([
        "/",
        "/docs",
        "/docs/guides",
      ]);
      expect(provider.debugPendingViewReferrers()).toEqual([
        "news.ycombinator.com",
        undefined,
        undefined,
      ]);
    } finally {
      restore();
    }
  });

  it("drops a same-origin referrer instead of reporting itself", async () => {
    const restore = withReferrer(`${location.origin}/docs/guides`);
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();

      await (alepha.events as any).emit("react:browser:render:before", {});

      expect(provider.debugPendingViewReferrers()).toEqual([undefined]);
    } finally {
      restore();
    }
  });

  it("marks the landing view as an entry and carries its campaign tag", async () => {
    const restore = withReferrer("https://news.ycombinator.com/x");
    const search = Object.getOwnPropertyDescriptor(window, "location");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });

      history.replaceState({}, "", "/?utm_source=HN&token=secret");
      await (alepha.events as any).emit("react:browser:render:before", {});
      await (alepha.events as any).emit("react:transition:end", {
        state: { url: { pathname: "/docs" } },
      });

      const records = provider.debugPendingViewRecords();
      expect(records[0]).toMatchObject({
        path: "/",
        entry: true,
        referrer: "news.ycombinator.com",
        campaign: "hn",
      });
      // A client-side navigation is not an arrival, so it carries none of the
      // three arrival facts — otherwise one visit would report as several.
      expect(records[1].entry).toBeUndefined();
      expect(records[1].campaign).toBeUndefined();
      expect(records[1].referrer).toBeUndefined();
    } finally {
      restore();
      if (search) Object.defineProperty(window, "location", search);
    }
  });

  it("records engagement once per path, on the first real signal", async () => {
    const { sent, restore } = recordIngests("/engage-once");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });

      await (alepha.events as any).emit("react:browser:render:before", {});
      expect(provider.debugPendingEngagements()).toEqual([]);

      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("click"));

      // Three signals, one row: `engaged` is a fraction of `count`, so a page
      // scrolled twice must not report as engaged twice.
      expect(sent()).toHaveLength(1);
      expect(sent()[0].engagements.map((e: any) => e.path)).toEqual([
        "/engage-once",
      ]);
    } finally {
      restore();
    }
  });

  it("re-arms engagement for each new path", async () => {
    const { sent, restore } = recordIngests("/rearm");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(SigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });

      await (alepha.events as any).emit("react:browser:render:before", {});
      window.dispatchEvent(new Event("scroll"));

      await (alepha.events as any).emit("react:transition:end", {
        state: { url: { pathname: "/rearm-docs" } },
      });
      window.dispatchEvent(new Event("scroll"));

      // Without the reset, scrolling the landing page would have marked every
      // later page engaged too, whether or not the visitor read any of them.
      // The landing page's row left with the opening envelope; the second one
      // is still queued behind the debounce.
      expect(sent()[0].engagements.map((e: any) => e.path)).toEqual(["/rearm"]);
      expect(provider.debugPendingEngagements()).toEqual(["/rearm-docs"]);
    } finally {
      restore();
    }
  });

  it("counts dwelling as engagement for a page nobody scrolls", async () => {
    const { sent, restore } = recordIngests("/dwell");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(TestSigilBrowserProvider);
      await alepha.start();
      alepha.store.set(sigilClientAtom, {
        enabled: { views: true, errors: true, vitals: true },
        feedbackButtonExcludedPaths: [],
        configAt: Date.now(),
      });

      provider.testSetDwell(5);
      await (alepha.events as any).emit("react:browser:render:before", {});
      expect(provider.debugPendingEngagements()).toEqual([]);

      await new Promise((r) => setTimeout(r, 25));

      // The reader who opens a short page, reads it without moving, and leaves.
      expect(sent()).toHaveLength(1);
      expect(sent()[0].engagements.map((e: any) => e.path)).toEqual(["/dwell"]);
    } finally {
      restore();
    }
  });

  it("records no engagement when the views tracker is off", async () => {
    const alepha = prodAlepha();
    const provider = alepha.inject(SigilBrowserProvider);
    await alepha.start();
    alepha.store.set(sigilClientAtom, {
      enabled: { views: false, errors: true, vitals: true },
      feedbackButtonExcludedPaths: [],
      configAt: Date.now(),
    });

    await (alepha.events as any).emit("react:browser:render:before", {});
    window.dispatchEvent(new Event("scroll"));

    // An `engaged` total outliving the `count` it divides into would be worse
    // than collecting nothing.
    expect(provider.debugPendingViews()).toEqual([]);
    expect(provider.debugPendingEngagements()).toEqual([]);
  });

  it("counts the hydration render once, not twice", async () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });
    const provider = alepha.inject(SigilBrowserProvider);
    await alepha.start();
    // A page rendered for this visit. A stale stamp would trigger the config
    // handshake, which flushes the queue — correct, and not what this asserts.
    alepha.store.set(sigilClientAtom, {
      enabled: { views: true, errors: true, vitals: true },
      feedbackButtonExcludedPaths: [],
      configAt: Date.now(),
    });

    // What `ReactBrowserProvider.ready` actually does: await `render()`, which
    // emits the transition, then emit the browser render ~2ms later. Counting
    // both inflated every visit's landing page by exactly one view.
    await (alepha.events as any).emit("react:transition:end", {
      state: { url: { pathname: "/" } },
    });
    await (alepha.events as any).emit("react:browser:render:before", {});

    expect(provider.debugPendingViews()).toEqual(["/"]);

    // And the transition listener takes over from there.
    await (alepha.events as any).emit("react:transition:end", {
      state: { url: { pathname: "/docs/intro" } },
    });
    expect(provider.debugPendingViews()).toEqual(["/", "/docs/intro"]);
  });

  it("does not enqueue a pageview when the beacon feature is off", async () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });
    const provider = alepha.inject(SigilBrowserProvider);
    await alepha.start();
    // The sink turned views off: nothing is collected, rather than collected
    // and discarded later.
    alepha.store.set(sigilClientAtom, {
      enabled: { views: false, errors: true, vitals: true },
      feedbackButtonExcludedPaths: [],
      configAt: Date.now(),
    });
    await (alepha.events as any).emit("react:browser:render:before", {});
    await (alepha.events as any).emit("react:transition:end", {
      state: { url: { pathname: "/dash" } },
    });
    expect(provider.debugPendingViews()).toEqual([]);
  });

  it("is inert in dev (no queue built)", async () => {
    const alepha = Alepha.create({ env: { NODE_ENV: "development" } });
    const provider = alepha.inject(SigilBrowserProvider);
    await alepha.start();
    await (alepha.events as any).emit("react:transition:end", {
      state: { url: { pathname: "/x" } },
    });
    expect(provider.debugPendingViews()).toEqual([]);
  });

  /**
   * The page was prerendered, so its stamped config is stale and the browser
   * has to ask. It used to ask the instant the render hook fired, which put a
   * request on the wire while the main thread was still hydrating and spent a
   * whole round trip carrying a single pageview. The ask now waits for LCP or
   * the fallback timer, so the view rides along with whatever else the page
   * has produced by then.
   */
  it("does not ask for config the instant the render hook fires", async () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });
    const provider = alepha.inject(SigilBrowserProvider);
    await alepha.start();
    // `configAt: 0` is the atom's default — stale by construction, which is
    // exactly what a prerendered page carries.
    await (alepha.events as any).emit("react:browser:render:before", {});

    expect(provider.debugPendingViews()).toEqual(["/"]);
  });

  it("sends the first ingest as soon as LCP arrives", async () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });
    const provider = alepha.inject(TestSigilBrowserProvider);
    await alepha.start();
    await (alepha.events as any).emit("react:browser:render:before", {});
    expect(provider.debugPendingViews()).toEqual(["/"]);

    provider.testLcpArrived();

    expect(provider.debugPendingViews()).toEqual([]);
  });

  /**
   * LCP never arrives on a browser without the entry type, and never arrives
   * on a page whose largest element is already painted at first paint. The
   * timer is what stops such a page from never hearing its config again.
   */
  it("sends the first ingest on the fallback timer when LCP never arrives", async () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });
    const provider = alepha.inject(TestSigilBrowserProvider);
    await alepha.start();
    provider.testSetFirstIngestDelay(5);
    await (alepha.events as any).emit("react:browser:render:before", {});
    expect(provider.debugPendingViews()).toEqual(["/"]);

    await new Promise((r) => setTimeout(r, 40));

    expect(provider.debugPendingViews()).toEqual([]);
  });

  /**
   * LCP can be reported before the render hook has run, and the pageview is
   * only queued by that hook. Firing the ingest on the earlier signal would
   * send an envelope without the view and leave the view for a second request
   * — the exact cost this change exists to remove.
   */
  it("still carries the pageview when LCP lands before the render hook", async () => {
    const alepha = Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });
    const provider = alepha.inject(TestSigilBrowserProvider);
    await alepha.start();

    provider.testLcpArrived();
    expect(provider.debugPendingViews()).toEqual([]);

    await (alepha.events as any).emit("react:browser:render:before", {});

    expect(provider.debugPendingViews()).toEqual([]);
  });
});

/**
 * A page load produces its facts on three different clocks: the view at
 * hydration, TTFB and FCP a beat later, and the engagement verdict only once
 * the visitor has had time to give one. The queue's debounce is armed by the
 * first of them, so it used to send at +5s and leave the verdict to a second
 * request at +15s. These are the tests that say it is one request now.
 */
describe("SigilBrowserProvider - one request per page load", () => {
  const prodAlepha = () =>
    Alepha.create({
      env: {
        NODE_ENV: "production",
        APP_SECRET: "test-secret",
        SERVER_PORT: 0,
      },
    });

  /**
   * A page rendered for this visitor rather than served from something that
   * kept it. Its stamp is now, so it has nothing to ask the sink for and can
   * afford to wait for the verdict.
   */
  const freshConfig = (alepha: Alepha, enabled?: Record<string, boolean>) =>
    alepha.store.set(sigilClientAtom, {
      enabled: enabled ?? { views: true, errors: true, vitals: true },
      feedbackButtonExcludedPaths: [],
      configAt: alepha.inject(DateTimeProvider).nowMillis(),
    });

  it("sends the view and the engagement verdict in the same request", async () => {
    const { sent, restore } = recordIngests("/one-request");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(TestSigilBrowserProvider);
      await alepha.start();
      freshConfig(alepha);
      provider.testSetDwell(5);

      await (alepha.events as any).emit("react:browser:render:before", {});

      // Held: the debounce is not armed, so nothing can leave before the
      // verdict is in.
      expect(sent()).toHaveLength(0);
      expect(provider.debugQueueHeld()).toBe(true);

      await new Promise((r) => setTimeout(r, 25));

      expect(sent()).toHaveLength(1);
      expect(sent()[0].views.map((v: any) => v.path)).toEqual(["/one-request"]);
      expect(sent()[0].engagements.map((e: any) => e.path)).toEqual([
        "/one-request",
      ]);
    } finally {
      restore();
    }
  });

  /**
   * The hold suspends the debounce, not the queue. A visitor who leaves before
   * the verdict is in has still visited, and losing that would be a far worse
   * trade than the request this saves.
   */
  it("still reports a visitor who leaves during the hold", async () => {
    const { sent, restore } = recordIngests("/leaves-early");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(TestSigilBrowserProvider);
      await alepha.start();
      freshConfig(alepha);
      // Long enough that the verdict cannot be what sends this.
      provider.testSetDwell(60_000);

      await (alepha.events as any).emit("react:browser:render:before", {});
      expect(sent()).toHaveLength(0);

      window.dispatchEvent(new Event("pagehide"));

      expect(sent()).toHaveLength(1);
      expect(sent()[0].views.map((v: any) => v.path)).toEqual([
        "/leaves-early",
      ]);
      expect(sent()[0].engagements).toBeUndefined();
    } finally {
      restore();
    }
  });

  /**
   * The accepted cost of the other wait. A page whose stamped config has gone
   * stale cannot render its feedback button until the answer comes back, so it
   * asks as soon as the page settles and its engagement follows in a request of
   * its own. Only pages served from something that kept them pay this.
   */
  it("lets a stale page ask early and report engagement separately", async () => {
    const { sent, restore } = recordIngests("/stale-asks");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(TestSigilBrowserProvider);
      await alepha.start();
      // `configAt: 0` is the atom's default: stale by construction, which is
      // exactly what a prerendered page carries.
      provider.testSetDwell(5);

      await (alepha.events as any).emit("react:browser:render:before", {});
      expect(sent()).toHaveLength(0);

      provider.testLcpArrived();
      expect(sent()).toHaveLength(1);
      expect(sent()[0].views.map((v: any) => v.path)).toEqual(["/stale-asks"]);
      expect(sent()[0].engagements).toBeUndefined();

      await new Promise((r) => setTimeout(r, 25));

      // Ten seconds in rather than fifteen: nothing else is coming for this
      // path, so the row is not made to sit through a debounce window as well.
      expect(sent()).toHaveLength(2);
      expect(sent()[1].engagements.map((e: any) => e.path)).toEqual([
        "/stale-asks",
      ]);
    } finally {
      restore();
    }
  });

  /**
   * LCP is the release signal for one wait only. A fresh page is waiting on the
   * engagement verdict, and the main content having painted says nothing about
   * that. Honouring it here would send the view on its own and leave the
   * verdict to the second request this all exists to remove.
   */
  it("does not let LCP cut short a fresh page's wait", async () => {
    const { sent, restore } = recordIngests("/lcp-no-cut");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(TestSigilBrowserProvider);
      await alepha.start();
      freshConfig(alepha);
      provider.testSetDwell(5);

      await (alepha.events as any).emit("react:browser:render:before", {});
      provider.testLcpArrived();

      expect(sent()).toHaveLength(0);

      await new Promise((r) => setTimeout(r, 25));

      expect(sent()).toHaveLength(1);
      expect(sent()[0].engagements.map((e: any) => e.path)).toEqual([
        "/lcp-no-cut",
      ]);
    } finally {
      restore();
    }
  });

  /**
   * The verdict is reached whether or not a row is written for it. A page with
   * the views tracker off writes none, and a release that only happened on a
   * written row would leave such a page holding until `pagehide`.
   */
  it("releases the hold on a page that records no engagement", async () => {
    const { sent, restore } = recordIngests("/views-off");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(TestSigilBrowserProvider);
      await alepha.start();
      freshConfig(alepha, { views: false, errors: true, vitals: true });
      provider.testSetDwell(5);

      await (alepha.events as any).emit("react:browser:render:before", {});
      expect(provider.debugQueueHeld()).toBe(true);

      await new Promise((r) => setTimeout(r, 25));

      // Nothing to say and no reason to say it: a fresh config already knows
      // what it was switched to, so the release is unforced and sends nothing.
      expect(sent()).toHaveLength(0);
      // The hold is lifted all the same, so whatever the page produces next
      // goes back to the ordinary debounce instead of waiting for a `pagehide`.
      expect(provider.debugQueueHeld()).toBe(false);
    } finally {
      restore();
    }
  });

  /**
   * The hook is meant to fire once per load. A second one used to re-hold a
   * queue whose only release point had already been spent, and the page then
   * reported nothing until `pagehide`.
   */
  it("does not re-hold on a second render event", async () => {
    const { sent, restore } = recordIngests("/second-render");
    try {
      const alepha = prodAlepha();
      const provider = alepha.inject(TestSigilBrowserProvider);
      await alepha.start();
      freshConfig(alepha);
      provider.testSetDwell(5);

      await (alepha.events as any).emit("react:browser:render:before", {});
      await new Promise((r) => setTimeout(r, 25));
      expect(sent()).toHaveLength(1);

      await (alepha.events as any).emit("react:browser:render:before", {});

      expect(provider.debugQueueHeld()).toBe(false);
    } finally {
      restore();
    }
  });

  it("forwards allowlisted browser runtime violations with per-page-load dedup and ignores server rules (#Q5384)", async () => {
    const alepha = prodAlepha();
    const provider = alepha.inject(TestSigilBrowserProvider);
    await alepha.start();
    freshConfig(alepha);

    await alepha.events.emit("runtime:rule:violated", {
      rule: "ui.slow-interaction",
      route: "/projects/:id",
      measured: 340,
      limit: 200,
      unit: "ms",
      coldStart: false,
      context: { target: "button[data-testid=save]" },
    });
    // Duplicate (rule, route, action) on the same page load is deduped.
    await alepha.events.emit("runtime:rule:violated", {
      rule: "ui.slow-interaction",
      route: "/projects/:id",
      measured: 410,
      limit: 200,
      unit: "ms",
      coldStart: false,
      context: { target: "button[data-testid=save]" },
    });
    // Server rule is never forwarded from the browser.
    await alepha.events.emit("runtime:rule:violated", {
      rule: "db.slow-query",
      route: "/api/projects",
      measured: 500,
      limit: 100,
      unit: "ms",
      coldStart: false,
      context: { op: "select", table: "projects" },
    });

    const queued = provider.debugPendingErrorRecords();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      name: "RuntimeViolation: ui.slow-interaction",
      origin: "client",
      route: "/projects/:id",
      action: "ui.slow-interaction /projects/:id button[data-testid=save]",
      violation: {
        rule: "ui.slow-interaction",
        measured: 340,
        limit: 200,
        unit: "ms",
        coldStart: false,
      },
    });
  });

  it("preserves eventType and ancestor target from ReactRuntimeRules ui.slow-interaction end-to-end (#Q5671)", async () => {
    const originalPO = globalThis.PerformanceObserver;
    const observers: Array<{
      type?: string;
      cb: (list: { getEntries: () => any[] }) => void;
      disconnected: boolean;
    }> = [];

    class FakePerformanceObserver {
      public static supportedEntryTypes = [
        "paint",
        "largest-contentful-paint",
        "layout-shift",
        "event",
        "navigation",
      ];
      protected entry: (typeof observers)[number];
      constructor(cb: (list: { getEntries: () => any[] }) => void) {
        this.entry = { cb, disconnected: false };
        observers.push(this.entry);
      }
      public observe(options: { type?: string }): void {
        this.entry.type = options.type;
      }
      public disconnect(): void {
        this.entry.disconnected = true;
      }
    }

    (globalThis as any).PerformanceObserver = FakePerformanceObserver;

    const alepha = prodAlepha();
    alepha.with(AlephaReactRouter);
    alepha.inject(ReactRuntimeRules);
    const provider = alepha.inject(TestSigilBrowserProvider);

    const btn = document.createElement("button");
    btn.setAttribute("data-testid", "create-quest");
    btn.setAttribute("aria-label", "Private Quest Action");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.appendChild(path);
    btn.appendChild(svg);
    document.body.appendChild(btn);

    try {
      await alepha.start();
      freshConfig(alepha);

      alepha.store.set("alepha.react.router.state", {
        url: new URL("http://localhost/projects/secret-co/quests"),
        name: "/projects/:slug/quests",
        params: {},
        query: {},
        layers: [
          {
            route: {
              name: "/projects/:slug/quests",
              path: "/projects/:slug/quests",
              match: "/projects/:slug/quests",
            },
          },
        ],
      } as unknown as ReactRouterState);

      for (const inst of observers) {
        if (!inst.disconnected && inst.type === "event") {
          inst.cb({
            getEntries: () => [
              {
                name: "click",
                duration: 620,
                interactionId: 42,
                target: path,
              },
            ],
          });
        }
      }

      const queued = provider.debugPendingErrorRecords();
      expect(queued).toHaveLength(1);
      expect(queued[0]).toMatchObject({
        name: "RuntimeViolation: ui.slow-interaction",
        origin: "client",
        route: "/projects/:slug/quests",
        action:
          'ui.slow-interaction /projects/:slug/quests click button[data-testid="create-quest"]',
        violation: {
          rule: "ui.slow-interaction",
          measured: 620,
          limit: 500,
          unit: "ms",
          coldStart: false,
        },
      });
      const serialized = JSON.stringify(queued[0]);
      expect(serialized).not.toContain("secret-co");
      expect(serialized).not.toContain("Private Quest Action");
    } finally {
      btn.remove();
      await alepha.stop();
      (globalThis as any).PerformanceObserver = originalPO;
    }
  });
});
