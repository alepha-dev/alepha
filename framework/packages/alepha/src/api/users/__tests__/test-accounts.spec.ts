import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { AlephaServerAuth, alephaServerAuthRoutes } from "alepha/server/auth";
import { afterEach, describe, expect, it } from "vitest";

import {
  $realm,
  RealmProvider,
  type TestAccount,
  TestAccountService,
  TestAccountTicketCodec,
} from "../index.ts";

const KEY = "a-key-of-one-copy-and-of-no-other-copy-at-all";

const lea: TestAccount = {
  id: "41",
  name: "Léa Martin",
  title: "Shop manager",
  email: "Lea@acme.test",
  role: "manager",
  attributes: { team: "north" },
};

/**
 * What the app's hook saw, per sign-in.
 */
const seen: Array<{ email?: string; account: string; team?: string }> = [];

const roles = [
  { name: "manager", permissions: [] },
  { name: "coach", permissions: [] },
  { name: "user", default: true, permissions: [] },
];

class App {
  realms = $inject(RealmProvider);

  users = $realm({ features: { testAccounts: true }, issuer: { roles } });

  onTestAccount = $hook({
    on: "testAccount:signIn:before",
    handler: async ({ user, account, realm }) => {
      seen.push({
        email: user.email,
        account: account.id,
        team: account.attributes?.team,
      });
      // An app where an account plays a second role besides its own.
      if (account.attributes?.also) {
        await this.realms.userRepository(realm).updateById(user.id, {
          roles: [...user.roles, account.attributes.also],
        });
      }
    },
  });
}

class ClosedApp {
  users = $realm({ issuer: { roles } });
}

class TwoRealms {
  users = $realm({
    features: { testAccounts: true },
    issuer: { roles, default: true },
  });
  staff = $realm({ issuer: { name: "staff", roles } });
}

describe("$realm({ features: { testAccounts: true } })", () => {
  let running: Alepha | undefined;

  afterEach(async () => {
    await running?.stop();
    running = undefined;
    seen.length = 0;
  });

  const boot = async (
    env: Record<string, string>,
    app: new () => object = App,
  ) => {
    await running?.stop();
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
        ...env,
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaServerAuth);
    alepha.with(app);
    await alepha.start();
    running = alepha;
    return { alepha, host: alepha.inject(ServerProvider).hostname };
  };

  const local = (accounts: TestAccount[] = [lea]) => ({
    SERVER_HOST: "127.0.0.1",
    TEST_ACCOUNTS: JSON.stringify(accounts),
  });

  const link = async (
    alepha: Alepha,
    overrides: Partial<TestAccount> = {},
    options: { redirect?: string; key?: string } = {},
  ) =>
    (
      await alepha
        .inject(TestAccountTicketCodec)
        .create({ ...lea, ...overrides }, options.key ?? KEY, {
          redirect: options.redirect ?? "/orders?from=link",
        })
    ).token;

  const open = (host: string, token: string) =>
    fetch(
      `${host}${alephaServerAuthRoutes.testAccount}?ticket=${encodeURIComponent(token)}`,
      { redirect: "manual" },
    );

  const pick = (
    host: string,
    account: string,
    headers: Record<string, string> = { origin: host },
  ) =>
    fetch(`${host}${alephaServerAuthRoutes.testAccount}`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ account, redirect: "/" }),
    });

  const offered = async (
    host: string,
    headers: Record<string, string> = {},
  ) => {
    const res = await fetch(`${host}/api/realms/config`, { headers });
    const config = (await res.json()) as {
      realmName?: string;
      testAccounts?: unknown[];
    };
    expect(config.realmName, JSON.stringify(config)).toBe("users");
    return config.testAccounts;
  };

  const stored = async (alepha: Alepha) => {
    const realms = alepha.inject(RealmProvider);
    return {
      users: await realms.userRepository().findMany({}),
      identities: await realms.identityRepository().findMany({}),
    };
  };

  const rolesOf = async (host: string, headers: Record<string, string>) => {
    const res = await fetch(`${host}${alephaServerAuthRoutes.userinfo}`, {
      headers,
    });
    return ((await res.json()) as { user?: { roles?: string[] } }).user?.roles;
  };

  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((it) => it.split(";")[0])
      .join("; ");

  describe("off", () => {
    it("has no route in an app that did not set the flag, whatever its environment says", async () => {
      const { alepha, host } = await boot(
        { ...local(), TEST_ACCOUNTS_KEY: KEY },
        ClosedApp,
      );
      expect(alepha.has(TestAccountService)).toBe(false);
      expect((await pick(host, "41")).status).toBe(404);
      expect((await open(host, "a.b")).status).toBe(404);
      expect(await offered(host)).toBeUndefined();
    });

    it("signs nobody in with the flag alone", async () => {
      const { alepha, host } = await boot({});
      expect((await open(host, await link(alepha))).status).toBe(404);
      expect((await pick(host, "41")).status).toBe(404);
      expect(await offered(host)).toBeUndefined();
      expect(alepha.inject(TestAccountService).enabled).toBe(false);
    });

    it("says it is on for either variable, for an app that refuses it", async () => {
      for (const env of [{ TEST_ACCOUNTS_KEY: KEY }, local()]) {
        const { alepha } = await boot(env);
        expect(alepha.inject(TestAccountService).enabled).toBe(true);
      }
    });
  });

  describe("a signed link", () => {
    it("signs in: a passwordless user, its identity, the hook, a session and a safe redirect", async () => {
      const { alepha, host } = await boot({ TEST_ACCOUNTS_KEY: KEY });
      const res = await open(host, await link(alepha));

      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/orders?from=link");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(await rolesOf(host, { cookie: cookieOf(res) })).toEqual([
        "manager",
        "user",
      ]);

      const { users, identities } = await stored(alepha);
      expect(users).toHaveLength(1);
      expect(users[0]).toMatchObject({
        email: "lea@acme.test",
        firstName: "Léa",
        lastName: "Martin",
        roles: ["manager"],
        enabled: true,
      });
      // One identity, with no password to guess.
      expect(identities).toEqual([
        expect.objectContaining({
          provider: "test-account",
          providerUserId: "users:41",
        }),
      ]);
      expect(identities.some((it) => it.password)).toBe(false);
      expect(seen).toEqual([
        { email: "lea@acme.test", account: "41", team: "north" },
      ]);
      const sessions = await alepha
        .inject(RealmProvider)
        .sessionRepository()
        .findMany({});
      expect(sessions.map((it) => it.userId)).toEqual([users[0]!.id]);
    });

    it("is refused forged, signed for another copy, expired and replayed", async () => {
      const { alepha, host } = await boot({ TEST_ACCOUNTS_KEY: KEY });
      const codec = alepha.inject(TestAccountTicketCodec);

      const token = await link(alepha);
      const [, signature] = token.split(".");
      const { ticket } = await codec.create(
        { id: "boss", role: "manager" },
        KEY,
      );
      const swapped = `${Buffer.from(JSON.stringify(ticket)).toString("base64url")}.${signature}`;
      expect((await open(host, swapped)).status).toBe(404);

      const other = await link(alepha, {}, { key: `${KEY}-other` });
      expect((await open(host, other)).status).toBe(404);

      const now = Math.floor(
        alepha.inject(DateTimeProvider).nowMillis() / 1000,
      );
      const late = await codec.sign({ ...ticket, exp: now - 10 }, KEY);
      expect((await open(host, late)).status).toBe(404);

      expect((await open(host, token)).status).toBe(302);
      expect((await open(host, token)).status).toBe(404);
      expect((await stored(alepha)).users).toHaveLength(1);
    });

    it("sends an off-site redirect home", async () => {
      const { alepha, host } = await boot({ TEST_ACCOUNTS_KEY: KEY });
      const res = await open(
        host,
        await link(alepha, {}, { redirect: "//evil.example/steal" }),
      );
      expect(res.headers.get("location")).toBe("/");
    });

    it("passes the site gate, which a forged one does not", async () => {
      const { alepha, host } = await boot({
        TEST_ACCOUNTS_KEY: KEY,
        SITE_GATE_USERNAME: "acme",
        SITE_GATE_PASSWORD: "correct-horse-battery",
      });
      expect((await fetch(`${host}/version`)).status).toBe(401);
      const res = await open(host, await link(alepha));
      expect(res.status).toBe(302);
      expect(
        (
          await fetch(`${host}/version`, {
            headers: { cookie: cookieOf(res) },
          })
        ).status,
      ).toBe(200);
      const forged = await open(host, "x.y");
      expect(forged.status).toBe(404);
      expect(cookieOf(forged)).not.toContain("alepha_site_gate");
    });

    it("leaves the sign-in page with no picker", async () => {
      const { host } = await boot({ TEST_ACCOUNTS_KEY: KEY });
      expect(await offered(host)).toBeUndefined();
      expect((await pick(host, "41")).status).toBe(404);
    });

    it("needs a key nobody guesses", async () => {
      await expect(boot({ TEST_ACCOUNTS_KEY: "e2e" })).rejects.toThrow(
        /at least 32 characters/,
      );
    });
  });

  describe("the user of a test account", () => {
    it("is brought back in line when the account changes, rather than doubled", async () => {
      const { alepha, host } = await boot({ TEST_ACCOUNTS_KEY: KEY });
      await open(host, await link(alepha));
      const users = alepha.inject(RealmProvider).userRepository();
      const [first] = await users.findMany({});
      await users.updateById(first!.id, { enabled: false });

      await open(
        host,
        await link(alepha, {
          email: "lea.dubois@acme.test",
          name: "Léa Dubois",
        }),
      );
      const after = await stored(alepha);
      expect(after.users).toHaveLength(1);
      expect(after.users[0]).toMatchObject({
        id: first!.id,
        email: "lea.dubois@acme.test",
        lastName: "Dubois",
        enabled: true,
      });
    });

    it("is never an existing user: a taken e-mail is refused, at first and on a later change", async () => {
      const { alepha, host } = await boot({ TEST_ACCOUNTS_KEY: KEY });
      const users = alepha.inject(RealmProvider).userRepository();
      const boss = await users.create({
        email: "boss@acme.test",
        roles: ["admin"],
        realm: "users",
      });
      const email = "boss@acme.test";

      const first = await open(host, await link(alepha, { email }));
      expect(first.status).toBe(409);
      expect(await first.text()).toMatch(/belongs to another user/);

      expect((await open(host, await link(alepha))).status).toBe(302);
      const later = await open(host, await link(alepha, { email }));
      expect(later.status).toBe(409);

      expect((await users.findById(boss.id))?.roles).toEqual(["admin"]);
      expect((await stored(alepha)).identities).toHaveLength(1);
    });

    it("needs an id alone", async () => {
      const { alepha, host } = await boot(local([{ id: "ada" }]));
      expect((await pick(host, "ada")).status).toBe(303);
      expect((await stored(alepha)).users[0]).toMatchObject({
        firstName: "ada",
        email: "ada@test-accounts.invalid",
        roles: ["user"],
      });
    });

    it("has the roles the app's hook gave it, in a cookie session and in tokens", async () => {
      const { alepha, host } = await boot({ TEST_ACCOUNTS_KEY: KEY });
      const attributes = { also: "coach" };
      const res = await open(host, await link(alepha, { attributes }));
      const expected = ["manager", "coach", "user"];
      expect(await rolesOf(host, { cookie: cookieOf(res) })).toEqual(expected);

      const { access_token, user } = await alepha
        .inject(TestAccountService)
        .tokensFor({ ...lea, attributes });
      expect(user.roles).toEqual(["manager", "coach"]);
      expect(
        await rolesOf(host, { authorization: `Bearer ${access_token}` }),
      ).toEqual(expected);
      expect((await stored(alepha)).users).toHaveLength(1);
    });
  });

  describe("the picker of the sign-in page", () => {
    it("offers the list and signs in the one picked", async () => {
      const { host } = await boot(local([lea, { id: "ada" }]));
      // What a page shows: never the e-mail, the role or the attributes.
      expect(await offered(host)).toEqual([
        { id: "41", name: "Léa Martin", title: "Shop manager" },
        { id: "ada", name: "ada" },
      ]);
      const res = await pick(host, "41");
      expect(res.status).toBe(303);
      expect(await rolesOf(host, { cookie: cookieOf(res) })).toContain(
        "manager",
      );
      expect((await pick(host, "99")).status).toBe(404);
    });

    it("refuses to boot unless the server binds a loopback address", async () => {
      const { TEST_ACCOUNTS } = local();
      await expect(boot({ TEST_ACCOUNTS })).rejects.toThrow(/loopback/);
      await expect(
        boot({ TEST_ACCOUNTS, SERVER_HOST: "0.0.0.0" }),
      ).rejects.toThrow(/SERVER_HOST is "0.0.0.0"/);
    });

    it("refuses to boot on a list it cannot read", async () => {
      for (const TEST_ACCOUNTS of ["ada", '{"id":"ada"}', '[{"name":"Ada"}]']) {
        await expect(
          boot({ SERVER_HOST: "127.0.0.1", TEST_ACCOUNTS }),
        ).rejects.toThrow(/not a JSON list/);
      }
    });

    it("is closed to another site", async () => {
      const { host } = await boot(local());
      const evil = { origin: "https://evil.example" };
      expect((await pick(host, "41", evil)).status).toBe(403);
      expect((await pick(host, "41", {})).status).toBe(403);
    });

    it("is closed to what a proxy forwards, and to a name that is not loopback", async () => {
      const { alepha, host } = await boot(local());
      const proxies: Array<Record<string, string>> = [
        { "x-forwarded-for": "203.0.113.7" },
        { "x-forwarded-host": "app.example.com" },
        { forwarded: "for=203.0.113.7;host=app.example.com" },
        { "x-real-ip": "203.0.113.7" },
        { via: "1.1 caddy" },
      ];
      for (const proxy of proxies) {
        expect(
          (await pick(host, "41", { origin: host, ...proxy })).status,
        ).toBe(404);
        expect(await offered(host, proxy)).toBeUndefined();
      }
      const accounts = alepha.inject(TestAccountService);
      for (const name of ["127.0.0.1:3000", "localhost", "[::1]:3000"]) {
        expect(accounts.direct({ host: name })).toBe(true);
      }
      expect(accounts.direct({ host: "app.example.com" })).toBe(false);
      expect(accounts.direct({})).toBe(false);
    });

    it("is behind the site gate, with or without a key", async () => {
      const keys: Array<Record<string, string>> = [
        {},
        { TEST_ACCOUNTS_KEY: KEY },
      ];
      for (const key of keys) {
        const { host } = await boot({
          ...local(),
          ...key,
          SITE_GATE_USERNAME: "acme",
          SITE_GATE_PASSWORD: "correct-horse-battery",
        });
        expect([401, 404]).toContain((await pick(host, "41")).status);
        const passed = await fetch(`${host}/version`, {
          headers: {
            authorization: `Basic ${btoa("acme:correct-horse-battery")}`,
          },
        });
        const headers = { origin: host, cookie: cookieOf(passed) };
        expect((await pick(host, "41", headers)).status).toBe(303);
      }
    });
  });

  it("signs into the realms that have the flag only", async () => {
    const { host } = await boot(
      local([{ id: "ada" }, { id: "eve", realm: "staff" }]),
      TwoRealms,
    );
    expect((await pick(host, "ada")).status).toBe(303);
    const refused = await pick(host, "eve");
    expect(refused.status).toBe(400);
    expect(await refused.text()).toMatch(/staff/);
  });
});
