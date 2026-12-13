import { Alepha, z } from "alepha";
import { beforeEach, describe, it } from "vitest";

import { $action, ServerProvider } from "../index.ts";

/**
 * The origin an action sees on a Web request (Bun, workerd), driven through
 * `handleWebRequest` as those runtimes' providers do. Behind a proxy that
 * ends TLS the request arrives as http, and only `x-forwarded-proto` says
 * the client used https.
 */
class TestApp {
  origin = $action({
    method: "GET",
    path: "/origin",
    schema: { response: z.object({ origin: z.text() }) },
    handler: ({ url }) => ({ origin: url.origin }),
  });
}

describe("ServerProvider on a Web request behind a proxy", () => {
  let server: ServerProvider;

  const originOf = async (url: string, headers: Record<string, string>) => {
    const ev = {
      req: new Request(url, { headers }),
      res: undefined as Response | undefined,
    };
    await server.handleWebRequest(ev);
    return ((await (ev.res as Response).json()) as { origin: string }).origin;
  };

  beforeEach(async () => {
    const alepha = Alepha.create().with(TestApp);
    await alepha.start();
    server = alepha.inject(ServerProvider);
  });

  it("answers https when the proxy says the client used https", async ({
    expect,
  }) => {
    expect(
      await originOf("http://example.app/api/origin", {
        "x-forwarded-proto": "https",
      }),
    ).toBe("https://example.app");
  });

  it("keeps the request's own scheme otherwise", async ({ expect }) => {
    expect(await originOf("http://example.app/api/origin", {})).toBe(
      "http://example.app",
    );
    expect(
      await originOf("http://example.app/api/origin", {
        "x-forwarded-proto": "http",
      }),
    ).toBe("http://example.app");
    expect(await originOf("https://example.app/api/origin", {})).toBe(
      "https://example.app",
    );
  });
});
