import { Alepha } from "alepha";
import type { UserAccount } from "alepha/security";
import { $route, ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { $auth } from "../primitives/$auth.ts";
import { ServerAuthProvider } from "../providers/ServerAuthProvider.ts";

const issuer = {
  name: "users",
  createToken: async (user: UserAccount) => ({
    access_token: `access-${user.id}`,
    refresh_token: `refresh-${user.id}`,
    expires_in: 900,
    issued_at: Math.floor(Date.now() / 1000),
  }),
  options: {},
} as any;

class App {
  credentials = $auth({
    name: "credentials",
    issuer,
    credentials: {
      account: async (body) =>
        ({ id: body.username, name: body.username }) as UserAccount,
    },
  });

  echo = $route({
    path: "/echo-auth",
    handler: ({ headers }) => headers.authorization ?? "",
  });

  appBasic = $route({
    path: "/echo-raw",
    handler: ({ headers }) => headers.authorization ?? "",
  });
}

const GATE = `Basic ${btoa("acme:correct-horse-battery")}`;

const boot = async () => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      APP_SECRET: "a-secret",
      SITE_GATE_USERNAME: "acme",
      SITE_GATE_PASSWORD: "correct-horse-battery",
    },
  });
  alepha.with(App);
  alepha.with(ServerAuthProvider);
  await alepha.start();
  return alepha.inject(ServerProvider).hostname;
};

describe("a session behind the site gate", () => {
  it("is read from its cookie although the browser sends the gate's Basic credential", async ({
    expect,
  }) => {
    const hostname = await boot();
    const signIn = await fetch(`${hostname}/_auth/token?provider=credentials`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: GATE },
      body: JSON.stringify({ username: "agent", password: "secret" }),
    });
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers
      .getSetCookie()
      .map((it) => it.split(";")[0])
      .join("; ");

    // As a browser does after the prompt: the gate's Basic header on every
    // request, beside the session cookie.
    const response = await fetch(`${hostname}/echo-auth`, {
      headers: { cookie, authorization: GATE },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("Bearer access-agent");
  });

  it("leaves an app's own Basic credential to the app", async ({ expect }) => {
    const hostname = await boot();
    const gate = await fetch(`${hostname}/echo-raw`, {
      headers: { authorization: GATE },
    });
    const cookie = gate.headers
      .getSetCookie()
      .map((it) => it.split(";")[0])
      .join("; ");
    const own = `Basic ${btoa("api:other")}`;

    const response = await fetch(`${hostname}/echo-raw`, {
      headers: { cookie, authorization: own },
    });
    expect(await response.text()).toBe(own);
  });
});
