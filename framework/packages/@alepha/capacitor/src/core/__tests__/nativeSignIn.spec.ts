import "../../../../../alepha/src/server/core/__tests__/browser-fetch.ts";
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";

import { Alepha, z } from "alepha";
import { ReactAuth, ReactAuthTransport } from "alepha/react/auth";
import { ReactBrowserProvider } from "alepha/react/router";
import { $issuer, currentUserAtom } from "alepha/security";
import { $route, AlephaServer, ServerProvider } from "alepha/server";
import { $auth } from "alepha/server/auth";
import { afterEach, describe, it } from "vitest";

import {
  CapacitorConfigProvider,
  IdentitySheetProvider,
  MemoryCapacitorConfigProvider,
  MemoryIdentitySheetProvider,
  MemoryTokenStorageProvider,
  NativeAuthTransport,
  NativeSession,
  NativeSignIn,
  TokenStorageProvider,
} from "../index.ts";

const BUNDLE_ID = "dev.alepha.notes";

/**
 * The provider's published keys, which is all a native token is checked with.
 */
class Google {
  public keys: Record<string, unknown>[] = [];
  public origin = "";

  discovery = $route({
    path: "/.well-known/openid-configuration",
    schema: { response: z.record(z.text(), z.any()) },
    handler: () => ({
      issuer: this.origin,
      authorization_endpoint: `${this.origin}/authorize`,
      token_endpoint: `${this.origin}/token`,
      jwks_uri: `${this.origin}/keys`,
    }),
  });

  jwks = $route({
    path: "/keys",
    schema: { response: z.record(z.text(), z.any()) },
    handler: () => ({ keys: this.keys }),
  });
}

/**
 * The router without a document: only where it was asked to go.
 */
class RouterProbe {
  public pushed: Array<[string, boolean]> = [];

  public async push(path: string, options: { force?: boolean }): Promise<void> {
    this.pushed.push([path, !!options.force]);
  }
}

const idTokenOf = (key: KeyObject, claims: object): string => {
  const body = [{ alg: "RS256", kid: "g" }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return `${body}.${sign("sha256", Buffer.from(body), key).toString("base64url")}`;
};

const containers: Alepha[] = [];

afterEach(async () => {
  await Promise.all(containers.splice(0).map((it) => it.stop()));
});

const boot = async (options: { native?: boolean } = {}) => {
  const issuer = Alepha.create({ env: { LOG_LEVEL: "silent" } })
    .with(AlephaServer)
    .with(Google);
  containers.push(issuer);
  await issuer.start();
  const google = issuer.inject(Google);
  google.origin = issuer.inject(ServerProvider).hostname;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  google.keys = [
    { ...publicKey.export({ format: "jwk" }), kid: "g", alg: "RS256" },
  ];

  class Api {
    realm = $issuer({ secret: "native-sign-in-spec-secret-0123456789" });
    google = $auth({
      name: "google",
      issuer: this.realm,
      oidc: {
        issuer: google.origin,
        clientId: "web-client",
        clientSecret: "unused",
        nativeClientIds: options.native === false ? [] : [BUNDLE_ID],
      },
    });
  }
  const api = Alepha.create({
    env: {
      LOG_LEVEL: "silent",
      APP_SECRET: "native-sign-in-spec-secret-0123456789",
    },
  })
    .with(AlephaServer)
    .with(Api);
  containers.push(api);
  await api.start();

  const app = Alepha.create({ env: { LOG_LEVEL: "silent" } })
    .with({
      provide: CapacitorConfigProvider,
      use: MemoryCapacitorConfigProvider,
    })
    .with({ provide: TokenStorageProvider, use: MemoryTokenStorageProvider })
    .with({ provide: IdentitySheetProvider, use: MemoryIdentitySheetProvider })
    .with({ provide: ReactBrowserProvider, use: RouterProbe as any })
    .with({ provide: ReactAuthTransport, use: NativeAuthTransport })
    .with(NativeSignIn);
  containers.push(app);
  app.inject(MemoryCapacitorConfigProvider).config = {
    appId: BUNDLE_ID,
    variant: "production",
    scheme: BUNDLE_ID,
    mode: "bundled",
    apiUrl: api.inject(ServerProvider).hostname,
    env: {},
  };
  app.inject(ReactAuth);
  await app.start();

  const sheet = app.inject(MemoryIdentitySheetProvider);
  sheet.answer = async (_name, nonce) => ({
    idToken: idTokenOf(privateKey, {
      iss: google.origin,
      aud: BUNDLE_ID,
      sub: "google-ada",
      exp: Math.floor(Date.now() / 1000) + 300,
      nonce,
      email: "ada@example.com",
      name: "Ada Lovelace",
    }),
  });

  return {
    sheet,
    signIn: app.inject(NativeSignIn),
    session: app.inject(NativeSession),
    pushed: app.inject(RouterProbe).pushed,
    user: () => app.store.get(currentUserAtom),
  };
};

describe("NativeSignIn", () => {
  it("signs in with the phone's sheet and lands on the page asked for", async ({
    expect,
  }) => {
    const { pushed, sheet, signIn, user } = await boot();

    // Only what the server takes too: it knows no Apple here.
    expect(await signIn.available()).toEqual(["google"]);
    expect(await signIn.signIn("google", { redirect: "/notes" })).toBe(
      "signedIn",
    );
    // The hash, never the nonce itself.
    expect(sheet.shown).toEqual([
      { name: "google", nonce: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(user()).toMatchObject({ id: "google-ada" });
    expect(pushed).toEqual([["/notes", true]]);
  });

  it("changes nothing when the person closes the sheet or the phone has none", async ({
    expect,
  }) => {
    const { pushed, sheet, signIn, user } = await boot();
    for (const outcome of ["cancelled", "unavailable"] as const) {
      sheet.answer = async () => outcome;
      expect(await signIn.signIn("google")).toBe(outcome);
    }
    expect(await signIn.signIn("apple")).toBe("unavailable");
    expect(user()).toBeUndefined();
    expect(pushed).toEqual([]);

    sheet.names = [];
    expect(await signIn.available()).toEqual([]);
  });

  it("rejects when the server refuses the token", async ({ expect }) => {
    const { sheet, signIn, user } = await boot();
    const answer = sheet.answer;
    sheet.answer = (name) => answer(name, "another-nonce");
    await expect(signIn.signIn("google")).rejects.toThrow();
    expect(user()).toBeUndefined();
  });

  it("offers nothing to an app whose server takes no native token", async ({
    expect,
  }) => {
    const { sheet, signIn } = await boot({ native: false });
    expect(await signIn.available()).toEqual([]);
    expect(await signIn.signIn("google")).toBe("unavailable");
    expect(sheet.shown).toEqual([]);
  });
});
