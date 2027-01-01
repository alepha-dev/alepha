import "../../../server/core/__tests__/browser-fetch.ts";
import { randomUUID } from "node:crypto";

import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $issuer, AlephaSecurity } from "alepha/security";
import { AlephaServer, HttpClient, ServerProvider } from "alepha/server";
import {
  $auth,
  alephaServerAuthRoutes,
  type TokenResponse,
  tokenResponseSchema,
  tokensSchema,
} from "alepha/server/auth";
import { $client } from "alepha/server/links";
import { describe, it } from "vitest";

import { ReactAuth, type ReactAuthProvider } from "../index.ts";

describe("$auth", () => {
  const user = {
    id: randomUUID(),
    name: "John Doe",
    username: "john",
    password: "***",
    roles: ["admin"],
  };

  class App {
    issuer = $issuer({
      secret: "my-secret-key",
      roles: [
        {
          name: "admin",
          permissions: [{ name: "*" }],
        },
      ],
    });

    auth = $auth({
      issuer: this.issuer,
      credentials: {
        account: () => user,
      },
    });

    api = $client<ReactAuthProvider>();
  }

  const userinfo = (alepha: Alepha, token?: string) =>
    alepha
      .inject(HttpClient)
      .fetch(
        `${alepha.inject(ServerProvider).hostname}${alephaServerAuthRoutes.userinfo}`,
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
          },
        },
      )
      .then((it) => it.data);

  const login = (alepha: Alepha) =>
    alepha
      .inject(HttpClient)
      .fetch(
        `${alepha.inject(ServerProvider).hostname}${alephaServerAuthRoutes.token}?provider=auth`,
        {
          method: "POST",
          body: JSON.stringify({
            username: user.username,
            password: user.password,
          }),
          schema: {
            response: tokenResponseSchema,
          },
        },
      );

  const refresh = (alepha: Alepha, tokens: TokenResponse) =>
    alepha
      .inject(HttpClient)
      .fetch(
        `${alepha.inject(ServerProvider).hostname}${alephaServerAuthRoutes.refresh}?provider=auth`,
        {
          method: "POST",
          body: JSON.stringify({
            refresh_token: tokens.refresh_token!,
            access_token: tokens.access_token,
          }),
          schema: {
            response: tokensSchema,
          },
        },
      );

  it("should login with credentials", async ({ expect }) => {
    const alepha = Alepha.create()
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(App);
    const auth = alepha.inject(ReactAuth);
    await alepha.start();

    expect(auth.user).toBeUndefined();
    await auth.login("auth", {
      username: user.username,
      password: user.password,
      hostname: alepha.inject(ServerProvider).hostname,
    });
    expect(auth.user).toEqual({
      id: user.id,
      name: user.name,
      roles: user.roles,
      username: user.username,
    });
  });

  it("should encode the provider and the redirect of a server-side redirect sign-in", async ({
    expect,
  }) => {
    const alepha = Alepha.create()
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(App);
    const auth = alepha.inject(ReactAuth);
    await alepha.start();

    // Unencoded, the server read `redirect_uri` as `/orders?tab=open` and
    // `page=2` as a parameter of the login route.
    await expect(
      auth.login("auth", { redirect: "/orders?tab=open&page=2" }),
    ).rejects.toMatchObject({
      data: {
        redirect: `${alephaServerAuthRoutes.login}?provider=auth&redirect_uri=%2Forders%3Ftab%3Dopen%26page%3D2`,
      },
    });

    await expect(
      auth.login("my provider&realm=other", {}),
    ).rejects.toMatchObject({
      data: {
        redirect: `${alephaServerAuthRoutes.login}?provider=my%20provider%26realm%3Dother&redirect_uri=%2F`,
      },
    });
  });

  it("should get userinfo", async ({ expect }) => {
    const alepha = Alepha.create()
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(App);
    await alepha.start();

    const { data: tokens } = await login(alepha);

    expect(await userinfo(alepha, tokens.access_token)).toEqual({
      user: {
        id: user.id,
        name: user.name,
        roles: user.roles,
        username: user.username,
        sessionId: expect.any(String),
        realm: "issuer",
      },
      api: {
        prefix: "/api",
        actions: {},
      },
    });
  });

  it("should reject expired token", async ({ expect }) => {
    const alepha = Alepha.create()
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(App);
    await alepha.start();

    const { data: tokens } = await login(alepha);

    await alepha.inject(DateTimeProvider).travel(1, "hour");

    expect(await userinfo(alepha, tokens.access_token)).toEqual({
      api: {
        prefix: "/api",
        actions: {},
      },
    });
  });

  it("should refresh expired token", async ({ expect }) => {
    const alepha = Alepha.create()
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(App);
    await alepha.start();

    const { data: tokens } = await login(alepha);
    const before = (await userinfo(alepha, tokens.access_token)) as {
      user: { sessionId: string };
    };

    await alepha.inject(DateTimeProvider).travel(1, "hour");

    const { data: tokens2 } = await refresh(alepha, tokens);

    // The refresh token carries the session id, so the refreshed access
    // token stays bound to the session it came from instead of losing it.
    expect(await userinfo(alepha, tokens2.access_token)).toEqual({
      user: {
        id: user.id,
        name: user.name,
        roles: user.roles,
        username: user.username,
        sessionId: before.user.sessionId,
        realm: "issuer",
      },
      api: {
        prefix: "/api",
        actions: {},
      },
    });
  });

  it("should reject expired refresh token", async ({ expect }) => {
    const alepha = Alepha.create()
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(App);
    await alepha.start();

    const { data: tokens } = await login(alepha);

    await alepha.inject(DateTimeProvider).travel(40, "days");

    // A dead refresh token is a 401, which tells the client to sign in
    // again (#Q2658); it used to be wrapped into a 403 SecurityError.
    await expect(refresh(alepha, tokens)).rejects.toMatchObject({
      status: 401,
    });
  });
});
