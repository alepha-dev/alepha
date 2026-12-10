import { Alepha } from "alepha";
import { describe, it } from "vitest";

import { HttpClient, httpClientOptions } from "../index.ts";

/**
 * A read that got no HTTP answer is sent again, when `networkRetries` says
 * so (#Q3910): a connection reset between the caller and the edge says
 * nothing about the server.
 */
describe("HttpClient networkRetries", () => {
  /**
   * A transport that fails its first `failures` sends the way undici does on
   * a reset, then answers.
   */
  class FlakyHttpClient extends HttpClient {
    failures = 0;
    sent: string[] = [];
    answer = () => Response.json({ ok: true });

    protected override retryDelay(): number {
      return 0;
    }

    protected override async transport(
      _url: string,
      request: RequestInit,
    ): Promise<Response> {
      this.sent.push(request.method ?? "GET");
      if (this.sent.length <= this.failures) {
        throw new TypeError("fetch failed", {
          cause: new Error("read ECONNRESET"),
        });
      }
      return this.answer();
    }
  }

  const start = async (networkRetries?: number) => {
    const alepha = Alepha.create().with(FlakyHttpClient);
    if (networkRetries !== undefined) {
      alepha.store.mut(httpClientOptions, (options) => ({
        ...options,
        networkRetries,
      }));
    }
    await alepha.start();
    return alepha.inject(FlakyHttpClient);
  };

  it("sends a GET again after a reset", async ({ expect }) => {
    const http = await start(2);
    http.failures = 2;

    const { data } = await http.fetch("http://upstream.test/hosts");

    expect(data).toEqual({ ok: true });
    expect(http.sent).toEqual(["GET", "GET", "GET"]);
  });

  it("gives up past the bound, with the transport's own error", async ({
    expect,
  }) => {
    const http = await start(2);
    http.failures = 3;

    await expect(http.fetch("http://upstream.test/hosts")).rejects.toThrow(
      "fetch failed",
    );
    expect(http.sent).toHaveLength(3);
  });

  it("retries nothing by default", async ({ expect }) => {
    const http = await start();
    http.failures = 1;

    await expect(http.fetch("http://upstream.test/hosts")).rejects.toThrow(
      "fetch failed",
    );
    expect(http.sent).toHaveLength(1);
  });

  it("never sends a write again", async ({ expect }) => {
    const http = await start(2);
    http.failures = 1;

    await expect(
      http.fetch("http://upstream.test/deployments", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toThrow("fetch failed");
    expect(http.sent).toEqual(["POST"]);
  });

  it("never sends an aborted call again", async ({ expect }) => {
    const http = await start(2);
    http.failures = 1;
    const controller = new AbortController();
    controller.abort();

    await expect(
      http.fetch("http://upstream.test/hosts", { signal: controller.signal }),
    ).rejects.toThrow();
    expect(http.sent.length).toBeLessThanOrEqual(1);
  });

  it("takes an HTTP error as an answer", async ({ expect }) => {
    const http = await start(2);
    http.answer = () => new Response("down", { status: 503 });

    await expect(http.fetch("http://upstream.test/hosts")).rejects.toThrow();
    expect(http.sent).toHaveLength(1);
  });
});

/**
 * An intermediate edge or proxy (e.g. Cloudflare) can answer with an HTML
 * 502/503/504/520-527/530 error page before routing the request to the app
 * (#Q4932). With `edgeRetries`, those edge pages are retried with backoff,
 * while an app JSON error or any 4xx/500 fails at once.
 */
describe("HttpClient edgeRetries", () => {
  class ScriptedHttpClient extends HttpClient {
    sent: Array<{ method: string; url: string }> = [];
    responses: Array<() => Response> = [];

    protected override retryDelay(): number {
      return 0;
    }

    protected override async transport(
      url: string,
      request: RequestInit,
    ): Promise<Response> {
      this.sent.push({ method: request.method ?? "GET", url });
      const next = this.responses.shift();
      return next ? next() : Response.json({ ok: true });
    }
  }

  const start = async (edgeRetries?: number) => {
    const alepha = Alepha.create().with(ScriptedHttpClient);
    if (edgeRetries !== undefined) {
      alepha.store.mut(httpClientOptions, (options) => ({
        ...options,
        edgeRetries,
      }));
    }
    await alepha.start();
    return alepha.inject(ScriptedHttpClient);
  };

  it("retries an edge HTML 502 and succeeds on 200", async ({ expect }) => {
    const http = await start(2);
    http.responses = [
      () =>
        new Response("<!doctype html><html>502 Bad Gateway</html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
      () => Response.json({ ok: true }),
    ];

    const { data } = await http.fetch("https://lore.example.app/api/projects");

    expect(data).toEqual({ ok: true });
    expect(http.sent).toHaveLength(2);
  });

  it("retries Cloudflare 520-527 and 530 HTML pages", async ({ expect }) => {
    const http = await start(3);
    http.responses = [
      () =>
        new Response("<html>520 Web Server Returned an Unknown Error</html>", {
          status: 520,
          headers: { "content-type": "text/html" },
        }),
      () =>
        new Response("<html>522 Connection Timed Out</html>", {
          status: 522,
          headers: { "content-type": "text/html" },
        }),
      () =>
        new Response("<html>530 Origin DNS Error</html>", {
          status: 530,
          headers: { "content-type": "text/html" },
        }),
      () => Response.json({ recovered: true }),
    ];

    const { data } = await http.fetch("https://lore.example.app/api/projects");

    expect(data).toEqual({ recovered: true });
    expect(http.sent).toHaveLength(4);
  });

  it("fails at once on an app JSON 500 or JSON 503", async ({ expect }) => {
    const http = await start(3);
    http.responses = [
      () =>
        Response.json(
          {
            name: "INTERNAL_SERVER_ERROR",
            message: "Database query failed",
            data: { status: 500, requestId: "req-1" },
          },
          { status: 500 },
        ),
    ];

    await expect(
      http.fetch("https://lore.example.app/api/projects"),
    ).rejects.toThrow("Database query failed");
    expect(http.sent).toHaveLength(1);

    http.sent = [];
    http.responses = [
      () =>
        Response.json(
          {
            name: "SERVICE_UNAVAILABLE",
            message: "Database busy",
            data: { status: 503, requestId: "req-2" },
          },
          { status: 503 },
        ),
    ];

    await expect(
      http.fetch("https://lore.example.app/api/projects"),
    ).rejects.toThrow("Database busy");
    expect(http.sent).toHaveLength(1);
  });

  it("never retries a 4xx even when non-JSON", async ({ expect }) => {
    const http = await start(3);
    http.responses = [
      () =>
        new Response("<html>403 Forbidden</html>", {
          status: 403,
          headers: { "content-type": "text/html" },
        }),
    ];

    await expect(
      http.fetch("https://lore.example.app/api/projects"),
    ).rejects.toThrow(/403 GET https:\/\/lore\.example\.app\/api\/projects/);
    expect(http.sent).toHaveLength(1);
  });

  it("retries a POST only on pre-origin edge errors (521/522/523/525/526/530), never on ambiguous 502/524 or app answers", async ({
    expect,
  }) => {
    const http = await start(2);
    http.responses = [
      () =>
        new Response("<!doctype html><html>522 Connection Timed Out</html>", {
          status: 522,
          headers: { "content-type": "text/html" },
        }),
      () => Response.json({ created: true }),
    ];

    const { data } = await http.fetch("https://lore.example.app/api/deploys", {
      method: "POST",
      body: JSON.stringify({ tag: "1.1.0" }),
    });
    expect(data).toEqual({ created: true });
    expect(http.sent).toHaveLength(2);

    // Ambiguous 502/524 on POST: origin may already have processed the write.
    http.sent = [];
    http.responses = [
      () =>
        new Response("<!doctype html><html>502 Bad Gateway</html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
    ];

    await expect(
      http.fetch("https://lore.example.app/api/deploys", {
        method: "POST",
        body: JSON.stringify({ tag: "1.1.0" }),
      }),
    ).rejects.toThrow(/502 POST https:\/\/lore\.example\.app\/api\/deploys/);
    expect(http.sent).toHaveLength(1);

    http.sent = [];
    http.responses = [
      () =>
        new Response("<!doctype html><html>524 A Timeout Occurred</html>", {
          status: 524,
          headers: { "content-type": "text/html" },
        }),
    ];

    await expect(
      http.fetch("https://lore.example.app/api/deploys", {
        method: "POST",
        body: JSON.stringify({ tag: "1.1.0" }),
      }),
    ).rejects.toThrow(/524 POST https:\/\/lore\.example\.app\/api\/deploys/);
    expect(http.sent).toHaveLength(1);

    // App JSON answer on POST: never replayed.
    http.sent = [];
    http.responses = [
      () =>
        Response.json(
          {
            name: "CONFLICT",
            message: "Already running",
            data: { status: 409, requestId: "req-3" },
          },
          { status: 409 },
        ),
    ];

    await expect(
      http.fetch("https://lore.example.app/api/deploys", {
        method: "POST",
        body: JSON.stringify({ tag: "1.1.0" }),
      }),
    ).rejects.toThrow("Already running");
    expect(http.sent).toHaveLength(1);
  });

  it("never replays a ReadableStream body on a pre-origin edge error", async ({
    expect,
  }) => {
    const http = await start(2);
    http.responses = [
      () =>
        new Response("<html>522</html>", {
          status: 522,
          headers: { "content-type": "text/html" },
        }),
    ];
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("chunk"));
        controller.close();
      },
    });

    await expect(
      http.fetch("https://lore.example.app/api/artifacts", {
        method: "POST",
        body,
      }),
    ).rejects.toThrow(/522 POST https:\/\/lore\.example\.app\/api\/artifacts/);
    expect(http.sent).toHaveLength(1);
  });

  it("names status, method and URL in the surfaced error when retries exhaust", async ({
    expect,
  }) => {
    const http = await start(1);
    http.responses = [
      () =>
        new Response("<!doctype html><title>502 Bad Gateway</title>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
      () =>
        new Response("<!doctype html><title>502 Bad Gateway</title>", {
          status: 502,
          headers: { "content-type": "text/html" },
        }),
    ];

    await expect(
      http.fetch("https://lore.example.app/api/projects/by-slug/alepha"),
    ).rejects.toThrow(
      "502 GET https://lore.example.app/api/projects/by-slug/alepha: <!doctype html><title>502 Bad Gateway</title>",
    );
    expect(http.sent).toHaveLength(2);
  });
});
