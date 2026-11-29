import { describe, it } from "vitest";

import { withWorkerd } from "../../../ai/core/__tests__/workerdHarness.ts";

/**
 * The site gate on workerd: the same middleware, the same credential check
 * (`atob`, WebCrypto-backed comparison) and the same cookie, in a Worker.
 */
describe("ServerSiteGateProvider (workerd)", () => {
  it("refuses without the credential, admits with it, and keeps /health open", async ({
    expect,
  }) => {
    const result = await withWorkerd(
      {
        name: "site-gate",
        source: `
import { Alepha, run } from "alepha";
import { $route } from "alepha/server";
class App { home = $route({ path: "/", handler: ({ headers }) => "home:" + (headers.authorization ?? "-") }); }
const app = run(Alepha.create({ env: {
 APP_SECRET: "a-secret", SITE_GATE_USERNAME: "acme", SITE_GATE_PASSWORD: "correct-horse-battery",
} }).with(App));
let started = false;
export default { async fetch(request, env) {
 if (!started) { started = true; app.set("cloudflare.env", env); await app.start(); }
 const ctx = { req: request };
 await app.events.emit("web:request:before", ctx);
 return ctx.res ?? new Response("no response", { status: 500 });
} };
`,
      },
      async (dispatch) => {
        const get = async (
          path: string,
          headers: Record<string, string> = {},
        ) => {
          const res = await dispatch(undefined, {
            method: "GET",
            path,
            headers,
            body: undefined,
          });
          return {
            status: res.status,
            text: await res.text(),
            cookie: res.headers.get("set-cookie") ?? "",
            challenge: res.headers.get("www-authenticate") ?? "",
          };
        };
        const refused = await get("/");
        const admitted = await get("/", {
          authorization: `Basic ${btoa("acme:correct-horse-battery")}`,
        });
        const withCookie = await get("/", {
          cookie: admitted.cookie.split(";")[0] ?? "",
        });
        const health = await get("/health");
        return { refused, admitted, withCookie, health };
      },
    );

    expect(result.refused.status).toBe(401);
    expect(result.refused.challenge).toMatch(/^Basic realm=/);
    expect(result.admitted.status).toBe(200);
    // Stripped before the handler: the app never sees the gate's header.
    expect(result.admitted.text).toBe("home:-");
    expect(result.admitted.cookie).toMatch(/^alepha_site_gate=/);
    expect(result.withCookie.status).toBe(200);
    expect(result.health.status).toBe(200);
  }, 60_000);
});
