import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import {
  $action,
  $route,
  ServerProvider,
  ServerSiteGateProvider,
} from "../index.ts";

class App {
  seen: Array<string | undefined> = [];
  ran = 0;

  inner = $action({
    method: "GET",
    path: "/inner",
    handler: () => "inner",
  });

  // As a server-rendered page whose loader calls an action in the same
  // request, after the gate stripped the credential.
  outer = $route({
    path: "/outer",
    handler: async () => {
      this.ran += 1;
      return `outer+${await this.inner.run()}`;
    },
  });

  home = $route({
    path: "/",
    handler: () => "home",
  });

  echo = $route({
    path: "/echo",
    handler: ({ headers }) => {
      this.seen.push(headers.authorization ?? headers["x-site-gate"]);
      return "echo";
    },
  });

  ticket = $route({
    path: "/_lore/persona",
    handler: async ({ reply }) => {
      await this.gate.pass(reply);
      return "ticket";
    },
  });

  near = $route({
    path: "/_lore/personas",
    handler: () => "near",
  });

  protected readonly gate = $inject(ServerSiteGateProvider);
}

const basic = (user: string, pass: string) =>
  `Basic ${btoa(`${user}:${pass}`)}`;

const boot = async (env: Record<string, string> = {}) => {
  const alepha = Alepha.create({
    env: {
      APP_SECRET: "a-secret",
      SITE_GATE_USERNAME: "acme",
      SITE_GATE_PASSWORD: "correct-horse-battery",
      ...env,
    },
  });
  const gate = alepha.inject(ServerSiteGateProvider);
  gate.allow("/_lore/persona");
  const app = alepha.inject(App);
  await alepha.start();
  const host = alepha.inject(ServerProvider).hostname;
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${host}${path}`, { headers, redirect: "manual" });
  return { alepha, app, gate, get };
};

describe("ServerSiteGateProvider", () => {
  it("is off with neither variable, and every route answers", async ({
    expect,
  }) => {
    const alepha = Alepha.create({ env: { APP_SECRET: "x" } });
    alepha.inject(App);
    await alepha.start();
    const host = alepha.inject(ServerProvider).hostname;
    expect(alepha.inject(ServerSiteGateProvider).enabled).toBe(false);
    expect((await fetch(`${host}/`)).status).toBe(200);
    await alepha.stop();
  });

  it("refuses to start with only one of the two variables", async ({
    expect,
  }) => {
    for (const env of [
      { SITE_GATE_USERNAME: "acme" },
      { SITE_GATE_PASSWORD: "correct-horse-battery" },
    ]) {
      const alepha = Alepha.create({ env: { APP_SECRET: "x", ...env } });
      alepha.inject(App);
      await expect(alepha.start()).rejects.toThrow("needs both, or neither");
    }
  });

  it("answers 401 with a challenge without the credential, 200 with it", async ({
    expect,
  }) => {
    const { alepha, get } = await boot();

    const refused = await get("/");
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toMatch(/^Basic realm=/);

    const wrong = await get("/", {
      authorization: basic("acme", "wrong-password"),
    });
    expect(wrong.status).toBe(401);

    const ok = await get("/", {
      authorization: basic("acme", "correct-horse-battery"),
    });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("home");
    await alepha.stop();
  });

  it("refuses before the route runs, and lets a call made inside a passed request through", async ({
    expect,
  }) => {
    const { alepha, app, get } = await boot();

    const refused = await get("/outer", { accept: "text/html" });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("location")).toBeNull();
    expect(app.ran).toBe(0);

    const ok = await get("/outer", {
      authorization: basic("acme", "correct-horse-battery"),
    });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("outer+inner");
    await alepha.stop();
  });

  it("strips the credential before the app sees it, from either header", async ({
    expect,
  }) => {
    const { alepha, app, get } = await boot();

    expect(
      (
        await get("/echo", {
          authorization: basic("acme", "correct-horse-battery"),
        })
      ).status,
    ).toBe(200);
    expect(
      (await get("/echo", { "x-site-gate": "acme:correct-horse-battery" }))
        .status,
    ).toBe(200);
    expect(app.seen).toEqual([undefined, undefined]);

    // A script's own bearer token passes through untouched beside x-site-gate.
    await get("/echo", {
      authorization: "Bearer abc",
      "x-site-gate": "acme:correct-horse-battery",
    });
    expect(app.seen[2]).toBe("Bearer abc");
    await alepha.stop();
  });

  it("sets a gate cookie once passed, which lets the browser in after", async ({
    expect,
  }) => {
    const { alepha, get } = await boot();

    const first = await get("/", {
      authorization: basic("acme", "correct-horse-battery"),
    });
    const cookie = first.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^alepha_site_gate=\d+\.[0-9a-f]+;/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");

    const value = cookie.split(";")[0] ?? "";
    expect((await get("/", { cookie: value })).status).toBe(200);
    expect(
      (await get("/", { cookie: "alepha_site_gate=1.forged" })).status,
    ).toBe(401);
    await alepha.stop();
  });

  it("lets a passed browser send the app's own Basic credential through, untouched", async ({
    expect,
  }) => {
    const { alepha, app, get } = await boot();
    const first = await get("/", {
      authorization: basic("acme", "correct-horse-battery"),
    });
    const value = (first.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const theirs = basic("api-user", "the-route-password");

    const res = await get("/echo", { cookie: value, authorization: theirs });
    expect(res.status).toBe(200);
    // Not the gate's credential, so not stripped: the app's own auth reads it.
    expect(app.seen.at(-1)).toBe(theirs);
    await alepha.stop();
  });

  it("voids the cookie when the password changes", async ({ expect }) => {
    const before = await boot();
    const res = await before.get("/", {
      authorization: basic("acme", "correct-horse-battery"),
    });
    const value = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await before.alepha.stop();

    const after = await boot({ SITE_GATE_PASSWORD: "a-new-password-now" });
    expect((await after.get("/", { cookie: value })).status).toBe(401);
    await after.alepha.stop();
  });

  it("expires the cookie after its lifetime", async ({ expect }) => {
    const { alepha, get } = await boot();
    const res = await get("/", {
      authorization: basic("acme", "correct-horse-battery"),
    });
    const value = (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    await alepha
      .inject(DateTimeProvider)
      .travel(ServerSiteGateProvider.COOKIE_MAX_AGE + 60, "seconds");
    expect((await get("/", { cookie: value })).status).toBe(401);
    await alepha.stop();
  });

  it("leaves the health probes open and keeps /version gated", async ({
    expect,
  }) => {
    const { alepha, get } = await boot();

    for (const path of ["/health", "/healthz", "/readyz", "/livez"]) {
      expect((await get(path)).status, path).toBe(200);
    }
    expect((await get("/version")).status).toBe(401);
    await alepha.stop();
  });

  it("opens a prefix a module allowed, not its neighbours, and pass() sets the cookie", async ({
    expect,
  }) => {
    const { alepha, get } = await boot();

    const ticket = await get("/_lore/persona");
    expect(ticket.status).toBe(200);
    const value = (ticket.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(value).toMatch(/^alepha_site_gate=/);
    expect((await get("/", { cookie: value })).status).toBe(200);

    expect((await get("/_lore/personas")).status).toBe(401);
    await alepha.stop();
  });
});
