import { createHash, randomUUID } from "node:crypto";

import { Alepha, AlephaError } from "alepha";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { $issuer, type UserAccount } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { describe, it } from "vitest";

import { AlephaOAuth, oauthOptions } from "../index.ts";
import { OAuthClientService } from "../services/OAuthClientService.ts";

const REDIRECT = "com.example.notes://auth/callback";
const VERIFIER = "the-code-verifier-value-1234567890-abcdef";

const create = (redirectUris: string[]) => {
  const configs: { clientId?: string; scopes?: string[] }[] = [];

  class App {
    issuer = $issuer({
      name: "users",
      secret: "test-secret",
      settings: {
        onCreateSession: async (_user, config) => {
          configs.push(config);
          return { refreshToken: randomUUID(), sessionId: randomUUID() };
        },
        onRefreshSession: async () => {
          throw new AlephaError("not part of this spec");
        },
      },
    });
  }

  const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
    .with(AlephaServer)
    .with(AlephaOrmTestPostgres)
    .with(AlephaOAuth);
  alepha.set(oauthOptions, {
    realm: "users",
    resource: "/mcp",
    loginPath: "/login",
    connectionsPath: "/connections",
    scopes: { mcp: { label: "Everything", permissions: ["*"] } },
    firstPartyClients: [
      { clientId: "notes-mobile", clientName: "Notes", redirectUris },
    ],
  });
  return { alepha, app: alepha.inject(App), configs };
};

const boot = async () => {
  const { alepha, app, configs } = create([REDIRECT]);
  await alepha.start();
  const service = alepha.inject(OAuthClientService);
  const user = (id: string) => ({ id, roles: [] }) as unknown as UserAccount;
  service.registerIssuer("users", app.issuer, async (id) => user(id));
  const { hostname } = alepha.inject(ServerProvider);
  const { access_token } = await app.issuer.createToken(user("user-1"));
  configs.length = 0;

  const authorize = (redirectUri: string) =>
    fetch(
      `${hostname}/oauth/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: "notes-mobile",
        redirect_uri: redirectUri,
        code_challenge: createHash("sha256")
          .update(VERIFIER)
          .digest("base64url"),
        code_challenge_method: "S256",
        state: "s",
      })}`,
      {
        redirect: "manual",
        headers: { authorization: `Bearer ${access_token}` },
      },
    );

  return { hostname, service, configs, authorize };
};

describe("first-party OAuth clients", () => {
  it("asks for consent, naming the app, the session it gets and its scheme", async ({
    expect,
  }) => {
    const { authorize } = await boot();

    const resp = await authorize(REDIRECT);
    const html = await resp.text();

    expect(resp.status).toBe(200);
    expect(html).toContain("Notes");
    expect(html).toContain("Sign in as you");
    expect(html).toContain("com.example.notes");
    // Its session is not a connected app: nothing to revoke over there.
    expect(html).not.toContain("/connections");
  });

  it("refuses a redirect that was not declared", async ({ expect }) => {
    const { authorize } = await boot();

    const resp = await authorize("com.example.notes://auth/elsewhere");

    expect(resp.status).toBe(400);
    expect(resp.headers.get("location")).toBeNull();
  });

  it("exchanges its code for a session no client and no scope is on", async ({
    expect,
  }) => {
    const { hostname, service, configs } = await boot();
    const code = await service.createAuthorizationCode("users", {
      userId: "user-1",
      clientId: "notes-mobile",
      redirectUri: REDIRECT,
      codeChallenge: createHash("sha256").update(VERIFIER).digest("base64url"),
      scopes: [],
    });
    const exchange = (verifier: string) =>
      fetch(`${hostname}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: "notes-mobile",
          redirect_uri: REDIRECT,
          code,
          code_verifier: verifier,
        }).toString(),
      });

    expect((await exchange("another-verifier")).status).toBe(400);
    const resp = await exchange(VERIFIER);
    const tokens = (await resp.json()) as Record<string, unknown>;

    expect(resp.status).toBe(200);
    expect(tokens.access_token).toBeTruthy();
    expect(tokens.refresh_token).toBeTruthy();
    expect(configs).toHaveLength(1);
    expect(configs[0].clientId).toBeUndefined();
    expect(configs[0].scopes).toBeUndefined();
    // The code is spent.
    expect((await exchange(VERIFIER)).status).toBe(400);
  });

  it("has no device grant", async ({ expect }) => {
    const { hostname } = await boot();

    const resp = await fetch(`${hostname}/oauth/device_authorization`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: "notes-mobile",
        scope: "mcp",
      }).toString(),
    });

    expect(resp.status).toBe(400);
    expect(await resp.json()).toMatchObject({ error: "invalid_scope" });
  });

  it("refuses to start on a redirect no client may have", async ({
    expect,
  }) => {
    const { alepha } = create(["javascript:alert(1)"]);

    await expect(alepha.start()).rejects.toThrow();
  });
});
