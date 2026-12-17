import { Alepha, AlephaError, z } from "alepha";
import {
  $secure,
  AlephaSecurity,
  JwtProvider,
  SecurityProvider,
} from "alepha/security";
import {
  $action,
  ForbiddenError,
  ServerProvider,
  UnauthorizedError,
} from "alepha/server";
import {
  $client,
  ActionForbiddenError,
  ActionNotFoundError,
  ActionRegistryError,
  AlephaServerLinks,
  AlephaServerLinksClient,
} from "alepha/server/links";
import { describe, it } from "vitest";

import * as browserLinks from "../index.browser.ts";

class Api {
  secret = $action({
    method: "POST",
    path: "/secret",
    use: [$secure()],
    schema: { response: z.text() },
    handler: () => "ok",
  });

  adminOnly = $action({
    method: "POST",
    path: "/adminOnly",
    use: [$secure({ roles: ["admin"] })],
    schema: { response: z.text() },
    handler: () => "ok",
  });
}

describe("LinkProvider typed $error classes", () => {
  it("exports all three errors from both index and index.browser", ({
    expect,
  }) => {
    expect(browserLinks.ActionForbiddenError).toBe(ActionForbiddenError);
    expect(browserLinks.ActionNotFoundError).toBe(ActionNotFoundError);
    expect(browserLinks.ActionRegistryError).toBe(ActionRegistryError);
  });

  it("throws ActionNotFoundError and ActionForbiddenError for remote registry refusals", async ({
    expect,
  }) => {
    const server = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaServerLinks)
      .with(AlephaSecurity)
      .with(Api);
    await server.start();

    const jwt = server.inject(JwtProvider);
    const realm = server.inject(SecurityProvider).getRealms()[0]?.name;
    const token = await jwt.create({ sub: "u1", roles: [] }, realm, {
      header: { typ: jwt.accessTokenTyp },
    });
    const hostname = server.inject(ServerProvider).hostname;

    class AnonClient {
      api = $client<Api>({ hostname });
    }

    const anonAlepha = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
      AlephaServerLinksClient,
    );
    const anon = anonAlepha.inject(AnonClient);
    await anonAlepha.start();

    const notFound = await anon.api.secret().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(notFound).toBeInstanceOf(ActionNotFoundError);
    expect(notFound).toBeInstanceOf(UnauthorizedError);
    expect((notFound as ActionNotFoundError).data.action).toBe("secret");
    expect((notFound as ActionNotFoundError).message).toBe(
      "Action secret not found.",
    );

    class AuthedClient {
      api = $client<Api>({
        hostname,
        authorization: () => `Bearer ${token}`,
      });
    }

    const authedAlepha = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
      AlephaServerLinksClient,
    );
    const authed = authedAlepha.inject(AuthedClient);
    await authedAlepha.start();

    const forbidden = await authed.api.adminOnly().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(forbidden).toBeInstanceOf(ActionForbiddenError);
    expect(forbidden).toBeInstanceOf(ForbiddenError);
    expect((forbidden as ActionForbiddenError).data.action).toBe("adminOnly");
    expect((forbidden as ActionForbiddenError).message).toBe(
      "Action adminOnly is not allowed for this user.",
    );
  });

  it("throws ActionRegistryError when the remote registry is unreachable", async ({
    expect,
  }) => {
    const host = "http://127.0.0.1:1";

    class BrokenClient {
      api = $client<Api>({ hostname: host });
    }

    const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } }).with(
      AlephaServerLinksClient,
    );
    const client = alepha.inject(BrokenClient);
    await alepha.start();

    const error = await client.api.secret().then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(ActionRegistryError);
    expect(error).toBeInstanceOf(AlephaError);
    expect((error as ActionRegistryError).data).toEqual({
      host,
      url: `${host}/api/_links`,
    });
    expect((error as ActionRegistryError).message).toBe(
      `Could not fetch the action registry of ${host}/api/_links.`,
    );
    expect((error as ActionRegistryError).cause).toBeDefined();
  });
});
