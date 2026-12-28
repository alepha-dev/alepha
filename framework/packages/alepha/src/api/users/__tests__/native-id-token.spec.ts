import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { AlephaSecurity, CryptoProvider } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { $authApple } from "alepha/server/auth";
import { generateKeyPair } from "jose";
import { afterEach, describe, it } from "vitest";

import { $realm, RealmProvider, UserService } from "../index.ts";
import {
  BUNDLE_ID,
  type IdTokenOptions,
  KEY_ID,
  SERVICE_ID,
  startApple,
  TEAM_ID,
  WebBrowser,
} from "./appleHarness.ts";

const REALM = "native-realm";

interface Answer {
  status: number;
  body: any;
  cookies: string[];
}

/**
 * Sign-in from a phone's own sheet (`/_auth/id-token`): the ID token is
 * checked against the provider's published keys, over the same harness as the
 * browser flow.
 */
describe("sign-in with a native ID token", () => {
  const cleanups: Array<() => Promise<unknown>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
  });

  const boot = async (nativeClientIds: string | undefined = BUNDLE_ID) => {
    const server = await startApple();
    cleanups.push(server.stop);
    const { apple, privateKey } = server;

    class App {
      realm = $realm({
        issuer: { name: REALM },
        identities: { credentials: true },
      });
      apple = $authApple(this.realm, { issuer: apple.origin });
    }

    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "silent",
        APPLE_CLIENT_ID: SERVICE_ID,
        APPLE_TEAM_ID: TEAM_ID,
        APPLE_KEY_ID: KEY_ID,
        APPLE_PRIVATE_KEY: privateKey,
        ...(nativeClientIds
          ? { APPLE_NATIVE_CLIENT_IDS: nativeClientIds }
          : {}),
      },
    });
    alepha
      .with(AlephaOrmTestPostgres)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(App);
    await alepha.start();
    cleanups.push(() => alepha.stop());

    const tag = Math.random().toString(36).slice(2, 10);
    apple.account = {
      sub: `apple-${tag}`,
      email: `ada-${tag}@example.com`,
      name: { firstName: "Ada", lastName: "Lovelace" },
    };

    const browser = new WebBrowser(alepha);
    const call = async (path: string, body?: unknown): Promise<Answer> => {
      const response = await browser.fetch(
        path,
        body
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }
          : {},
      );
      const text = await response.text();
      return {
        status: response.status,
        body: text.startsWith("{") ? JSON.parse(text) : text,
        cookies: response.headers.getSetCookie(),
      };
    };
    const nonce = async (): Promise<string> =>
      (await call("/_auth/id-token/nonce")).body.nonce;
    const hash = (value: string) =>
      alepha.inject(CryptoProvider).hash(value, "sha256");
    const send = (body: unknown) =>
      call(`/_auth/id-token?provider=apple&realm=${REALM}`, body);
    const signIn = async (token?: Partial<IdTokenOptions>) => {
      const value = await nonce();
      return send({
        ...(await apple.sheet(await hash(value), token)),
        nonce: value,
      });
    };

    /** The same person, in a browser. */
    const browserSignIn = async () => {
      const login = await browser.fetch(
        "/oauth/login?provider=apple&redirect_uri=/home",
      );
      const { url, form } = apple.answer(
        new URL(login.headers.get("location")!),
      );
      await browser.fetch(url, {
        method: "POST",
        crossSite: true,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
      const info = await (await browser.fetch("/_auth/userinfo")).json();
      return (info as { user?: { id: string } }).user;
    };

    const realms = alepha.inject(RealmProvider);
    return {
      alepha,
      apple,
      browser,
      browserSignIn,
      call,
      hash,
      nonce,
      send,
      signIn,
      tag,
      users: realms.userRepository(REALM),
      identities: realms.identityRepository(REALM),
    };
  };

  it("opens a session the app keeps itself, for a new account with its name", async ({
    expect,
  }) => {
    const { browser, call, signIn, tag, users } = await boot();

    expect((await call("/_auth/id-token/nonce")).body.providers).toEqual([
      "apple",
    ]);
    const { status, body, cookies } = await signIn();
    expect(status).toBe(200);
    expect(body).toMatchObject({ provider: "apple", realm: REALM });
    // Never a cookie: another site could sign a browser in.
    expect(cookies).toEqual([]);

    const user = await users.getOne({
      where: { email: { eq: `ada-${tag}@example.com` } },
    });
    expect(user).toMatchObject({
      id: body.user.id,
      firstName: "Ada",
      lastName: "Lovelace",
      emailVerified: true,
    });

    const info = await browser.fetch("/_auth/userinfo", {
      headers: { authorization: `Bearer ${body.access_token}` },
    });
    expect(((await info.json()) as any).user.id).toBe(user.id);
    const refreshed = await call(
      `/_auth/refresh?provider=apple&realm=${REALM}`,
      { refresh_token: body.refresh_token },
    );
    expect(refreshed.status).toBe(200);
  });

  it("gives the browser's account to the sheet, and the sheet's to the browser", async ({
    expect,
  }) => {
    const { apple, browserSignIn, signIn, tag } = await boot();
    const web = await browserSignIn();
    expect((await signIn()).body.user.id).toBe(web!.id);

    apple.account = { sub: `second-${tag}`, email: `bob-${tag}@example.com` };
    const native = (await signIn()).body.user;
    expect(native.id).not.toBe(web!.id);
    expect((await browserSignIn())!.id).toBe(native.id);
  });

  it("refuses a token used twice, by the same nonce or another", async ({
    expect,
  }) => {
    const { apple, hash, nonce, send } = await boot();
    const value = await nonce();
    const body = { ...(await apple.sheet(await hash(value))), nonce: value };

    // Two at once: one wins.
    const answers = await Promise.all([send(body), send(body)]);
    expect(answers.map((it) => it.status).toSorted((a, b) => a - b)).toEqual([
      200, 401,
    ]);
    expect((await send(body)).status).toBe(401);
    expect((await send({ ...body, nonce: await nonce() })).status).toBe(401);
  });

  it("refuses a forged or expired token, and one made for another app", async ({
    expect,
  }) => {
    const { signIn, users, tag } = await boot();
    const { privateKey } = await generateKeyPair("RS256");
    expect((await signIn({ key: privateKey })).status).toBe(401);
    expect((await signIn({ expiresIn: "-1m" })).status).toBe(401);
    expect((await signIn({ audience: "app.somebody.else" })).status).toBe(401);
    expect((await signIn({ nonce: undefined })).status).toBe(401);
    expect(await users.count({ email: { eq: `ada-${tag}@example.com` } })).toBe(
      0,
    );
  });

  it("refuses a nonce it did not issue, or issued too long ago", async ({
    expect,
  }) => {
    const { alepha, apple, hash, nonce, send } = await boot();
    const attempt = async (value: string) =>
      (
        await send({
          ...(await apple.sheet(await hash(value), { expiresIn: "2h" })),
          nonce: value,
        })
      ).status;

    const far = Math.floor(Date.now() / 1000) + 600;
    expect(await attempt(`made-up.${far}.0000`)).toBe(401);
    expect(await attempt("nonsense")).toBe(401);
    const [id, expiry, signature] = (await nonce()).split(".");
    expect(await attempt(`${id}.${Number(expiry) + 9999}.${signature}`)).toBe(
      401,
    );

    const old = await nonce();
    await alepha.inject(DateTimeProvider).travel([11, "minutes"]);
    expect(await attempt(old)).toBe(401);
  });

  it("revokes at Apple what the sheet granted, as the app it was granted to", async ({
    expect,
  }) => {
    const { alepha, apple, identities, signIn } = await boot();
    const { user } = (await signIn()).body;
    expect(apple.granted).toHaveLength(1);
    const identity = await identities.getOne({
      where: { userId: { eq: user.id }, provider: { eq: "apple" } },
    });
    // Sealed, as from the browser flow.
    expect(JSON.stringify(identity.providerData)).not.toContain(
      apple.granted[0],
    );

    await alepha.inject(UserService).deleteUser(user.id, REALM);
    expect(apple.revoked).toEqual(apple.granted);
  });

  it("signs in all the same when Apple refuses the code", async ({
    expect,
  }) => {
    const { apple, hash, nonce, send } = await boot();
    const value = await nonce();
    const answer = await send({
      ...(await apple.sheet(await hash(value))),
      authorizationCode: "expired",
      nonce: value,
    });
    expect(answer.status).toBe(200);
    expect(apple.granted).toEqual([]);
  });

  it("does not exist for an app that names no native client", async ({
    expect,
  }) => {
    const { call, send } = await boot("");
    expect((await call("/_auth/id-token/nonce")).status).toBe(404);
    expect((await send({ idToken: "a.b.c", nonce: "x" })).status).toBe(404);
  });
});
