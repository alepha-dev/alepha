import { Alepha } from "alepha";
import { AlephaOrmTestPostgres } from "alepha/orm";
import { AlephaSecurity, CryptoProvider } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { $authApple, ServerAuthProvider } from "alepha/server/auth";
import { decodeJwt } from "jose";
import { afterEach, describe, expect, it } from "vitest";

import { $realm, RealmProvider, UserService } from "../index.ts";
import {
  type AppleAccount,
  KEY_ID,
  SERVICE_ID,
  startApple,
  TEAM_ID,
  WebBrowser,
} from "./appleHarness.ts";

const REALM = "apple-realm";
const PASSWORD = "Correct-Horse-Battery-1";

/**
 * Sign in with Apple end to end, against a provider that holds the rules
 * Apple documents and a browser that holds `SameSite` (see `appleHarness`).
 */
describe("Sign in with Apple", () => {
  const cleanups: Array<() => Promise<unknown>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup();
    }
  });

  const boot = async (env?: (privateKey: string) => Record<string, string>) => {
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
        LOG_LEVEL: "error",
        APPLE_CLIENT_ID: SERVICE_ID,
        ...(env?.(privateKey) ?? {
          APPLE_TEAM_ID: TEAM_ID,
          APPLE_KEY_ID: KEY_ID,
          // One line, as an environment file holds it.
          APPLE_PRIVATE_KEY: privateKey.trim().replaceAll("\n", "\\n"),
        }),
      },
    });
    alepha
      .with(AlephaOrmTestPostgres)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(App);
    await alepha.start();
    cleanups.push(() => alepha.stop());

    const realms = alepha.inject(RealmProvider);
    const users = realms.userRepository(REALM);
    const identities = realms.identityRepository(REALM);
    const browser = new WebBrowser(alepha);
    const tag = Math.random().toString(36).slice(2, 10);

    /** The browser is on Apple's page for this URL: Apple posts the answer. */
    const comeBack = (authorizeUrl: string) => {
      const { url, form } = apple.answer(new URL(authorizeUrl));
      return browser.fetch(url, {
        method: "POST",
        crossSite: true,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://appleid.apple.com",
        },
        body: form.toString(),
      });
    };

    const signIn = async (redirect = "/home") => {
      const login = await browser.fetch(
        `/oauth/login?provider=apple&redirect_uri=${encodeURIComponent(redirect)}`,
        { headers: { referer: `${browser.origin}/auth/login` } },
      );
      return comeBack(login.headers.get("location")!);
    };

    const me = async () => {
      const response = await browser.fetch("/_auth/userinfo");
      return ((await response.json()) as { user?: { id: string } }).user;
    };

    const as = (account: Partial<AppleAccount>) => {
      apple.account = {
        sub: `apple-${tag}`,
        email: `ada-${tag}@example.com`,
        ...account,
      };
    };
    as({});

    const post = (path: string, body: unknown) =>
      browser.fetch(path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: browser.origin,
        },
        body: JSON.stringify(body),
      });

    /** An account with a password, signed in in the browser. */
    const signedIn = async (name: string) => {
      const username = `${name}${tag}`;
      const user = await users.create({
        realm: REALM,
        email: `${username}@example.com`,
        username,
      });
      await identities.create({
        provider: "credentials",
        userId: user.id,
        password: await alepha.inject(CryptoProvider).hashPassword(PASSWORD),
      });
      const response = await post(
        `/_auth/token?provider=credentials&realm=${REALM}`,
        { username: user.email, password: PASSWORD },
      );
      expect(response.status).toBe(200);
      return user;
    };

    const link = (proof: object | undefined = { currentPassword: PASSWORD }) =>
      post("/api/users/me/identities/link", {
        provider: "apple",
        redirect: "/?account=security",
        proof,
      });

    /** Link, all the way back from Apple: where the browser lands. */
    const linkApple = async () => {
      const started = await link();
      expect(started.status).toBe(200);
      const { url } = (await started.json()) as { url: string };
      const response = await comeBack(url);
      return response.headers.get("location");
    };

    const appleIdentity = (userId: string) =>
      identities.findOne({
        where: { userId: { eq: userId }, provider: { eq: "apple" } },
      });

    return {
      alepha,
      apple,
      appleIdentity,
      as,
      browser,
      link,
      linkApple,
      me,
      signedIn,
      signIn,
      tag,
      users,
    };
  };

  it("registers a new account, then signs it in again", async () => {
    const { apple, as, browser, me, signIn, tag, users } = await boot();
    as({ name: { firstName: "Ada", lastName: "Lovelace" } });

    const first = await signIn();
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe("/home");

    const user = await users.getOne({
      where: { email: { eq: `ada-${tag}@example.com` } },
    });
    expect(user).toMatchObject({
      firstName: "Ada",
      lastName: "Lovelace",
      emailVerified: true,
    });
    expect((await me())?.id).toBe(user.id);

    browser.jar.clear();
    const second = await signIn();
    expect(second.headers.get("location")).toBe("/home");
    expect((await me())?.id).toBe(user.id);

    // A fresh secret each time, so none can expire.
    expect(new Set(apple.secrets).size).toBe(2);
    const { exp, iat } = decodeJwt(apple.secrets[0]!);
    expect(exp! - iat!).toBe(300);
  });

  it("registers an account that hides its email", async () => {
    const { as, me, signIn, tag, users } = await boot();
    const email = `${tag}@privaterelay.appleid.com`;
    as({ email, hidden: true });

    await signIn();

    const user = await users.getOne({ where: { email: { eq: email } } });
    expect((await me())?.id).toBe(user.id);
  });

  it("signs in the account that has the same verified email", async () => {
    const { me, signIn, tag, users } = await boot();
    const user = await users.create({
      realm: REALM,
      email: `ada-${tag}@example.com`,
      username: `ada${tag}`,
    });

    await signIn();

    expect((await me())?.id).toBe(user.id);
  });

  it("takes no email from the form, which the browser can edit", async () => {
    const { apple, as, me, signIn, tag, users } = await boot();
    as({ email: undefined });
    apple.formUser = {
      name: { firstName: "Eve" },
      email: `victim-${tag}@example.com`,
    };

    const response = await signIn();

    expect(response.headers.get("location")).toContain("error=");
    expect(await me()).toBeUndefined();
    expect(
      await users.findOne({
        where: { email: { eq: `victim-${tag}@example.com` } },
      }),
    ).toBeUndefined();
  });

  it("goes back to the sign-in page when the person cancels", async () => {
    const { apple, me, signIn } = await boot();
    apple.cancels = true;

    const response = await signIn();

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/auth/login");
    expect(await me()).toBeUndefined();
  });

  it("refuses an answer posted with no sign-in under way", async () => {
    const { browser, me } = await boot();
    const response = await browser.fetch("/oauth/callback", {
      method: "POST",
      crossSite: true,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "code=stolen&state=x",
    });
    expect(response.status).toBe(400);
    expect(await me()).toBeUndefined();
  });

  it("offers nothing without its variables, or with a part of them", async () => {
    for (const env of [{}, { APPLE_TEAM_ID: TEAM_ID, APPLE_KEY_ID: KEY_ID }]) {
      const { alepha } = await boot(() => env as Record<string, string>);
      expect(
        alepha
          .inject(ServerAuthProvider)
          .getAuthenticationProviders({ realmName: REALM })
          .map((it) => it.name),
      ).toEqual(["credentials"]);
    }
  });

  describe("linked to a signed-in account", () => {
    it("adds a hidden address, and signs that account in after", async () => {
      const { as, browser, linkApple, me, signedIn, signIn, tag } =
        await boot();
      const user = await signedIn("me");
      as({ email: `${tag}@privaterelay.appleid.com`, hidden: true });

      expect(await linkApple()).toBe("/?account=security");
      expect((await me())?.id).toBe(user.id);

      browser.jar.clear();
      await signIn();
      expect((await me())?.id).toBe(user.id);
    });

    it("asks for the password first", async () => {
      const { appleIdentity, link, signedIn } = await boot();
      const user = await signedIn("me");

      expect((await link({})).status).toBe(400);
      expect((await link({ currentPassword: "wrong" })).status).toBe(400);
      expect(await appleIdentity(user.id)).toBeUndefined();
    });

    it("refuses an Apple account that signs in another account", async () => {
      const { appleIdentity, browser, linkApple, me, signedIn, signIn } =
        await boot();
      await signIn();
      const owner = await me();
      browser.jar.clear();
      const user = await signedIn("other");

      expect(await linkApple()).toBe("/?account=security&link_error=taken");
      expect(await appleIdentity(user.id)).toBeUndefined();
      expect((await appleIdentity(owner!.id))?.userId).toBe(owner!.id);
      expect((await me())?.id).toBe(user.id);
    });

    it("refuses a second Apple account", async () => {
      const { link, linkApple, signedIn } = await boot();
      await signedIn("me");
      await linkApple();

      const again = await link();
      expect(again.status).toBe(400);
      expect(await again.json()).toMatchObject({ data: { reason: "held" } });
    });

    it("adds nothing when the person cancels", async () => {
      const { apple, appleIdentity, linkApple, signedIn } = await boot();
      const user = await signedIn("me");
      apple.cancels = true;

      expect(await linkApple()).toBe("/?account=security");
      expect(await appleIdentity(user.id)).toBeUndefined();
    });
  });

  describe("ended", () => {
    it("revokes Apple's token when the account is deleted", async () => {
      const { alepha, apple, appleIdentity, me, signIn } = await boot();
      await signIn();
      await signIn();
      const user = await me();

      const stored = await appleIdentity(user!.id);
      expect(JSON.stringify(stored)).not.toContain("apple-refresh");

      await alepha.inject(UserService).deleteUser(user!.id, REALM);
      expect(apple.revoked).toEqual([apple.granted.at(-1)]);
    });

    it("revokes it when Apple is removed from the account", async () => {
      const { apple, appleIdentity, browser, linkApple, signedIn } =
        await boot();
      const user = await signedIn("me");
      await linkApple();
      const identity = await appleIdentity(user.id);

      const response = await browser.fetch(
        `/api/users/me/identities/${identity!.id}`,
        { method: "DELETE", headers: { origin: browser.origin } },
      );
      expect(response.status).toBe(200);
      expect(apple.revoked).toEqual(apple.granted);
    });

    it("deletes the account when Apple does not answer", async () => {
      const { alepha, apple, me, signIn, users } = await boot();
      await signIn();
      const user = await me();
      apple.verifyKey = undefined;

      await alepha.inject(UserService).deleteUser(user!.id, REALM);
      expect(
        await users.findOne({ where: { id: { eq: user!.id } } }),
      ).toBeUndefined();
      expect(apple.revoked).toEqual([]);
    });
  });
});
