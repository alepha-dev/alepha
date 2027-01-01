import "../../../../../alepha/src/server/core/__tests__/browser-fetch.ts";
import { $hook, Alepha } from "alepha";
import { oauthOptions } from "alepha/api/oauth";
import { $realm, AlephaApiUsers, UserService } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaOrm } from "alepha/orm";
import { ReactAuth, ReactAuthTransport } from "alepha/react/auth";
import { ReactBrowserProvider } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { alephaServerAuthRoutes } from "alepha/server/auth";
import { afterEach, describe, it } from "vitest";

import {
  CapacitorConfigProvider,
  DeepLinkProvider,
  MemoryCapacitorConfigProvider,
  MemoryDeepLinkProvider,
  MemorySystemBrowserProvider,
  MemoryTokenStorageProvider,
  NativeAuthTransport,
  NativeBrowserSignIn,
  NativeSession,
  SystemBrowserProvider,
  TokenStorageProvider,
} from "../index.ts";

const PASSWORD = "Native-test-1";

class Api {
  realm = $realm({
    identities: { credentials: true },
    settings: { registrationAllowed: false },
    features: { oauth: true },
  });
}

/**
 * Counts the refreshes the API actually received.
 */
class RefreshCounter {
  public count = 0;

  protected readonly onRequest = $hook({
    on: "server:request:before",
    handler: ({ request }) => {
      if (request.url.pathname === alephaServerAuthRoutes.refresh) {
        this.count++;
      }
    },
  });
}

class ReturnProbe {
  public outcomes: string[] = [];

  protected readonly onReturn = $hook({
    on: "capacitor:auth:browserReturned",
    handler: ({ outcome }) => {
      this.outcomes.push(outcome);
    },
  });
}

/**
 * The router without a document: only where it was asked to go.
 */
class RouterProbe {
  public pushed: string[] = [];
  public forced: boolean[] = [];

  public async push(path: string, options: { force?: boolean }): Promise<void> {
    this.pushed.push(path);
    this.forced.push(!!options.force);
  }
}

const containers: Alepha[] = [];

afterEach(async () => {
  await Promise.all(containers.splice(0).map((it) => it.stop()));
});

const startApi = async () => {
  const api = Alepha.create({
    env: {
      DATABASE_URL: ":memory:",
      APP_SECRET: "native-auth-spec-secret-0123456789abcdef",
      LOG_LEVEL: "silent",
    },
  });
  api.set(oauthOptions, {
    realm: "users",
    resource: "/mcp",
    loginPath: "/auth/login",
    firstPartyClients: [
      {
        clientId: "notes-mobile",
        clientName: "Notes on your phone",
        redirectUris: ["dev.alepha.notes://auth/callback"],
      },
    ],
  });
  api
    .with(AlephaServer)
    .with(AlephaOrm)
    .with(AlephaApiUsers)
    .with(Api)
    .with(RefreshCounter);
  containers.push(api);
  await api.start();
  const user = await api
    .inject(UserService)
    .createUser({ email: "native@test.dev", username: "native" }, undefined, {
      password: PASSWORD,
    });
  return {
    hostname: api.inject(ServerProvider).hostname,
    userId: user.id,
    refreshes: api.inject(RefreshCounter),
  };
};

const startApp = async (apiUrl: string, items?: Map<string, string>) => {
  const app = Alepha.create({ env: { LOG_LEVEL: "silent" } })
    .with({
      provide: CapacitorConfigProvider,
      use: MemoryCapacitorConfigProvider,
    })
    .with({ provide: TokenStorageProvider, use: MemoryTokenStorageProvider })
    .with({ provide: DeepLinkProvider, use: MemoryDeepLinkProvider })
    .with({ provide: SystemBrowserProvider, use: MemorySystemBrowserProvider })
    .with({ provide: ReactBrowserProvider, use: RouterProbe as any })
    .with({ provide: ReactAuthTransport, use: NativeAuthTransport })
    .with(NativeBrowserSignIn)
    .with(ReturnProbe);
  containers.push(app);
  app.inject(MemoryCapacitorConfigProvider).config = {
    appId: "dev.alepha.notes",
    variant: "production",
    scheme: "dev.alepha.notes",
    mode: "bundled",
    apiUrl,
    env: {},
  };
  const storage = app.inject(MemoryTokenStorageProvider);
  if (items) {
    storage.items = items;
  }
  app.inject(ReactAuth);
  const router = app.inject(RouterProbe);
  await app.start();
  return {
    app,
    storage,
    pushed: router.pushed,
    forced: router.forced,
    browser: app.inject(MemorySystemBrowserProvider),
    links: app.inject(MemoryDeepLinkProvider),
    session: app.inject(NativeSession),
    outcomes: app.inject(ReturnProbe).outcomes,
    user: () => app.store.get(currentUserAtom),
    signIn: () =>
      app
        .inject(NativeBrowserSignIn)
        .signIn({ clientId: "notes-mobile", redirect: "/notes" }),
  };
};

/**
 * What the person does in the browser: they are signed in there, and answer
 * the consent screen. Gives back where the browser is sent.
 */
const answer = async (
  hostname: string,
  opened: string,
  decision: "allow" | "deny" = "allow",
) => {
  const signedIn = await fetch(
    `${hostname}${alephaServerAuthRoutes.token}?provider=credentials`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "native@test.dev", password: PASSWORD }),
    },
  );
  const { access_token } = (await signedIn.json()) as { access_token: string };
  const authorization = `Bearer ${access_token}`;
  const page = await fetch(opened, {
    headers: { authorization },
    redirect: "manual",
  });
  const html = await page.text();
  const fields = new URLSearchParams();
  for (const [, name, value] of html.matchAll(
    /<input type="hidden" name="([^"]+)" value="([^"]*)"/g,
  )) {
    fields.set(name, value.replaceAll("&amp;", "&"));
  }
  fields.set("decision", decision);
  const decided = await fetch(`${hostname}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization,
      origin: hostname,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: fields.toString(),
  });
  return { html, callback: decided.headers.get("location") ?? "" };
};

describe("signing in through the system browser", () => {
  it("opens the browser with a PKCE challenge, and comes back to an ordinary session", async ({
    expect,
  }) => {
    const { hostname, userId } = await startApi();
    const {
      browser,
      links,
      session,
      outcomes,
      user,
      signIn,
      storage,
      pushed,
      forced,
    } = await startApp(hostname);

    await signIn();
    const opened = new URL(browser.opened[0]);
    expect(`${opened.origin}${opened.pathname}`).toBe(
      `${hostname}/oauth/authorize`,
    );
    expect(opened.searchParams.get("code_challenge_method")).toBe("S256");
    expect(opened.searchParams.get("code_challenge")).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
    // The verifier never leaves the app.
    const pending = [...storage.items.values()][0];
    expect(opened.toString()).not.toContain(JSON.parse(pending).verifier);

    const { html, callback } = await answer(hostname, browser.opened[0]);
    expect(html).toContain("Notes on your phone");
    expect(html).toContain("dev.alepha.notes<");
    await links.open(callback);

    expect(user()?.id).toBe(userId);
    expect(user()?.sessionId).toBeTruthy();
    // A session, not a connected app's grant: nothing narrows it.
    expect(user()?.credential).toBeUndefined();
    expect(session.hasSession()).toBe(true);
    expect(browser.closed).toBe(1);
    expect(outcomes).toEqual(["signedIn"]);
    expect(pushed).toEqual(["/notes"]);
    // The loaders ran for nobody: they run again for who signed in.
    expect(forced).toEqual([true]);
  });

  it("refreshes and signs out as a password session does", async ({
    expect,
  }) => {
    const { hostname, refreshes } = await startApi();
    const { app, browser, links, session, signIn, user } =
      await startApp(hostname);
    await signIn();
    await links.open((await answer(hostname, browser.opened[0])).callback);

    await app.inject(DateTimeProvider).travel([20, "minutes"]);
    expect(await session.accessToken()).toBeTruthy();
    expect(refreshes.count).toBe(1);

    const revoked: boolean[] = [];
    app.events.on("capacitor:auth:signedOut", (it) => {
      revoked.push(it.revoked);
    });
    await app.inject(ReactAuth).logout();
    expect(revoked).toEqual([true]);
    expect(user()).toBeUndefined();
    expect(session.hasSession()).toBe(false);
  });

  it("finishes in an app Android ended while the browser was in front", async ({
    expect,
  }) => {
    const { hostname, userId } = await startApi();
    const first = await startApp(hostname);
    await first.signIn();
    const { callback } = await answer(hostname, first.browser.opened[0]);
    await first.app.stop();

    const second = await startApp(hostname, first.storage.items);
    second.links.launch = callback;

    expect(await second.links.resolveLaunch()).toBe("/notes");
    expect(second.user()?.id).toBe(userId);
  });

  it("refuses a callback nobody asked for, and one with another state", async ({
    expect,
  }) => {
    const { hostname } = await startApi();
    const { browser, links, session, signIn, user, outcomes } =
      await startApp(hostname);

    await expect(
      links.open("dev.alepha.notes://auth/callback?code=x&state=y"),
    ).rejects.toThrow(/did not start/);

    await signIn();
    await expect(
      links.open("dev.alepha.notes://auth/callback?code=x&state=z"),
    ).rejects.toThrow(/another state/);
    expect(session.hasSession()).toBe(false);
    expect(outcomes).toEqual([]);

    // The forged one cancelled nothing: the real answer still signs in, once.
    const { callback } = await answer(hostname, browser.opened[0]);
    await links.open(callback);
    expect(user()).toBeDefined();
    await expect(links.open(`${callback}&again=1`)).rejects.toThrow(
      /did not start/,
    );
  });

  it("refuses a callback that comes too late", async ({ expect }) => {
    const { hostname } = await startApi();
    const { app, browser, links, signIn, user } = await startApp(hostname);
    await signIn();
    const { callback } = await answer(hostname, browser.opened[0]);
    await app.inject(DateTimeProvider).travel([31, "minutes"]);

    await expect(links.open(callback)).rejects.toThrow(/did not start/);
    expect(user()).toBeUndefined();
  });

  it("stays signed out when the user refuses, or the code is not good", async ({
    expect,
  }) => {
    const { hostname } = await startApi();
    const { browser, links, signIn, user, outcomes } = await startApp(hostname);

    await signIn();
    await links.open(
      (await answer(hostname, browser.opened[0], "deny")).callback,
    );
    await signIn();
    const callback = new URL(
      (await answer(hostname, browser.opened[1])).callback,
    );
    callback.searchParams.set("code", "forged");
    await expect(links.open(callback.toString())).rejects.toThrow();

    expect(user()).toBeUndefined();
    expect(outcomes).toEqual(["cancelled", "failed"]);
  });
});
