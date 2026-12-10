import { Alepha } from "alepha";
import {
  LogDestinationProvider,
  MemoryDestinationProvider,
} from "alepha/logger";
import { HttpClient } from "alepha/server";
import { describe, it } from "vitest";

import { AlephaLoreDeploy } from "../AlephaLoreDeploy.ts";

/**
 * The Lore CLI (`AlephaLoreDeploy`, imported by `AlephaLoreCli` and by the
 * `lore()` deploy adapter) configures `HttpClient` to retry transient network
 * errors and Cloudflare edge error pages (502, 503, 504, 520-527, 530) while
 * failing immediately on Lore's own JSON errors or any 4xx (#Q4932).
 */
describe("Lore CLI HTTP retries", () => {
  class ScriptedLoreHttpClient extends HttpClient {
    sent: Array<{ method: string; url: string }> = [];
    handlers: Array<() => Response> = [];

    protected override retryDelay(): number {
      return 0;
    }

    protected override async transport(
      url: string,
      request: RequestInit,
    ): Promise<Response> {
      this.sent.push({ method: request.method ?? "GET", url });
      const next = this.handlers.shift();
      return next ? next() : Response.json({ ok: true });
    }
  }

  const start = async () => {
    const alepha = Alepha.create({ env: { LOG_LEVEL: "warn" } })
      .with({ provide: HttpClient, use: ScriptedLoreHttpClient })
      .with({
        provide: LogDestinationProvider,
        use: MemoryDestinationProvider,
      })
      .with(AlephaLoreDeploy);
    await alepha.start();
    return {
      http: alepha.inject(HttpClient) as ScriptedLoreHttpClient,
      logs: alepha.inject(MemoryDestinationProvider),
    };
  };

  it("retries an edge HTML 502 then succeeds on 200 and logs status, method and URL", async ({
    expect,
  }) => {
    const { http, logs } = await start();
    http.handlers = [
      () =>
        new Response(
          '<!doctype html><html class="no-js ie6 oldie">502 Bad Gateway</html>',
          {
            status: 502,
            headers: { "content-type": "text/html; charset=utf-8" },
          },
        ),
      () => Response.json({ id: 1, slug: "alepha" }),
    ];

    const res = await http.fetch(
      "https://lore.alepha.app/api/projects/by-slug/alepha",
    );

    expect(res.data).toEqual({ id: 1, slug: "alepha" });
    expect(http.sent).toHaveLength(2);
    expect(
      logs.logs.some(
        (entry) =>
          entry.message.includes("502") &&
          entry.message.includes("GET") &&
          entry.message.includes(
            "https://lore.alepha.app/api/projects/by-slug/alepha",
          ),
      ),
    ).toBe(true);
  });

  it("fails at once on a Lore JSON 500", async ({ expect }) => {
    const { http } = await start();
    http.handlers = [
      () =>
        Response.json(
          {
            name: "INTERNAL_SERVER_ERROR",
            message: "Internal Server Error",
            data: { status: 500, requestId: "req-lore-500" },
          },
          { status: 500 },
        ),
    ];

    await expect(
      http.fetch("https://lore.alepha.app/api/projects/by-slug/alepha"),
    ).rejects.toThrow("Internal Server Error");
    expect(http.sent).toHaveLength(1);
  });

  it("does not replay a POST after a Lore answer", async ({ expect }) => {
    const { http } = await start();
    http.handlers = [
      () =>
        Response.json(
          {
            name: "SERVICE_UNAVAILABLE",
            message: "Database busy",
            data: { status: 503, requestId: "req-lore-503" },
          },
          { status: 503 },
        ),
    ];

    await expect(
      http.fetch("https://lore.alepha.app/api/projects/1/releases", {
        method: "POST",
        body: JSON.stringify({ tag: "1.1.0" }),
      }),
    ).rejects.toThrow("Database busy");
    expect(http.sent).toHaveLength(1);
  });

  it("surfaces status, method and URL when an edge error exhausts retries", async ({
    expect,
  }) => {
    const { http } = await start();
    const edgePage = () =>
      new Response("<!doctype html><title>520 Error</title>", {
        status: 520,
        headers: { "content-type": "text/html" },
      });
    http.handlers = [edgePage, edgePage, edgePage, edgePage];

    await expect(
      http.fetch("https://lore.alepha.app/api/projects/by-slug/alepha"),
    ).rejects.toThrow(
      "520 GET https://lore.alepha.app/api/projects/by-slug/alepha: <!doctype html><title>520 Error</title>",
    );
    expect(http.sent).toHaveLength(4);
  });
});
