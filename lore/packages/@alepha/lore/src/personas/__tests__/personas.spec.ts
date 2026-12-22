import { $hook, $inject, Alepha } from "alepha";
import { $realm, RealmProvider } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { AlephaServerAuth, alephaServerAuthRoutes } from "alepha/server/auth";
import { describe, expect, it } from "vitest";

import {
  AlephaLorePersonas,
  type LorePersona,
  PersonaSignInService,
  PersonaTicketCodec,
  type PersonaTicket,
} from "../index.ts";

const KEY = "a-copy-key-of-sixty-four-characters-aaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const lea: LorePersona = {
  id: "41",
  number: 3,
  name: "Léa Martin",
  title: "Shop manager",
  email: "persona-3.acme@personas.invalid",
  role: "manager",
  attributes: { team: "north" },
};

/**
 * What the app's hook saw, per sign-in.
 */
const seen: Array<{ email?: string; persona: string; team?: string }> = [];

class App {
  realms = $inject(RealmProvider);

  users = $realm({
    issuer: {
      roles: [
        { name: "manager", permissions: [] },
        { name: "coach", permissions: [] },
        { name: "user", default: true, permissions: [] },
      ],
    },
  });

  onPersona = $hook({
    on: "lore:persona:signIn:before",
    handler: async ({ user, persona, realm }) => {
      seen.push({
        email: user.email,
        persona: persona.id,
        team: persona.attributes?.team,
      });
      // An app where a persona plays a second role besides its own.
      if (persona.attributes?.also) {
        await this.realms.userRepository(realm).updateById(user.id, {
          roles: [...user.roles, persona.attributes.also],
        });
      }
    },
  });
}

const boot = async (env: Record<string, string> = {}, app = true) => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
      LORE_PERSONA_KEY: KEY,
      LORE_PERSONA_MODE: "agents",
      ...env,
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaServerAuth);
  if (app) alepha.with(App);
  alepha.with(AlephaLorePersonas);
  await alepha.start();
  const host = alepha.inject(ServerProvider).hostname;
  return { alepha, host };
};

const ticket = async (
  alepha: Alepha,
  overrides: Partial<PersonaTicket> = {},
  key = KEY,
) => {
  const codec = new PersonaTicketCodec();
  const now = Math.floor(alepha.inject(DateTimeProvider).nowMillis() / 1000);
  return await codec.sign(
    {
      v: 1,
      aud: await codec.audienceOf(key),
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + 60,
      redirect: "/orders?from=lore",
      persona: lea,
      ...overrides,
    },
    key,
  );
};

const open = (
  host: string,
  token: string,
  headers: Record<string, string> = {},
) =>
  fetch(`${host}/_lore/persona?ticket=${encodeURIComponent(token)}`, {
    redirect: "manual",
    headers,
  });

const accounts = async (alepha: Alepha) => {
  const realms = alepha.inject(RealmProvider);
  return {
    users: await realms.userRepository().findMany({}),
    identities: await realms.identityRepository().findMany({}),
  };
};

describe("@alepha/lore/personas", () => {
  it("answers 404 while the copy's mode is off", async () => {
    const { alepha, host } = await boot({ LORE_PERSONA_MODE: "" });
    const res = await open(host, await ticket(alepha));
    expect(res.status).toBe(404);
    await alepha.stop();
  });

  it("refuses to boot without an alepha/api/users realm, saying why", async () => {
    await expect(boot({}, false)).rejects.toThrow(/declares none/);
  });

  it("signs a persona in: a passwordless account, its identity, the hook, a session and a safe redirect", async () => {
    seen.length = 0;
    const { alepha, host } = await boot();
    const res = await open(host, await ticket(alepha));

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/orders?from=lore");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("set-cookie")).toMatch(/tokens/);

    const { users, identities } = await accounts(alepha);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      email: lea.email,
      firstName: "Léa",
      lastName: "Martin",
      roles: ["manager"],
      enabled: true,
    });
    expect(identities).toEqual([
      expect.objectContaining({
        provider: "lore-persona",
        providerUserId: "users:41",
      }),
    ]);
    // No password, so no credentials identity to guess.
    expect(identities.some((it) => it.password)).toBe(false);
    expect(seen).toEqual([{ email: lea.email, persona: "41", team: "north" }]);
    // A session-backed realm got its session row.
    const sessions = await alepha
      .inject(RealmProvider)
      .sessionRepository()
      .findMany({});
    expect(sessions.map((it) => it.userId)).toEqual([users[0]!.id]);
    await alepha.stop();
  });

  it("refuses a forged, an expired, another copy's and a replayed ticket", async () => {
    const { alepha, host } = await boot();

    const forged = (await ticket(alepha)).replace(/.$/, "x");
    expect((await open(host, forged)).status).toBe(404);

    const otherCopy = await ticket(alepha, {}, `${KEY}-other`);
    expect((await open(host, otherCopy)).status).toBe(404);

    const now = Math.floor(alepha.inject(DateTimeProvider).nowMillis() / 1000);
    const expired = await ticket(alepha, { iat: now - 200, exp: now - 100 });
    expect((await open(host, expired)).status).toBe(404);

    const once = await ticket(alepha);
    expect((await open(host, once)).status).toBe(302);
    expect((await open(host, once)).status).toBe(404);

    expect((await accounts(alepha)).users).toHaveLength(1);
    await alepha.stop();
  });

  it("repairs the account when the persona's e-mail changes, rather than making a second", async () => {
    const { alepha, host } = await boot();
    await open(host, await ticket(alepha));
    const realms = alepha.inject(RealmProvider);
    const [first] = await realms.userRepository().findMany({});
    await realms.userRepository().updateById(first!.id, { enabled: false });

    await open(
      host,
      await ticket(alepha, {
        persona: { ...lea, email: "lea@acme.test", name: "Léa Dubois" },
      }),
    );
    const { users } = await accounts(alepha);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id: first!.id,
      email: "lea@acme.test",
      lastName: "Dubois",
      enabled: true,
    });
    await alepha.stop();
  });

  it("never adopts an account it did not create: a taken e-mail refuses, on first use and on repair", async () => {
    const { alepha, host } = await boot();
    const realms = alepha.inject(RealmProvider);
    const someone = await realms
      .userRepository()
      .create({ email: "boss@acme.test", roles: ["admin"], realm: "users" });

    const first = await open(
      host,
      await ticket(alepha, { persona: { ...lea, email: "boss@acme.test" } }),
    );
    expect(first.status).toBe(409);
    expect(await first.text()).toMatch(/belongs to an existing account/);

    expect((await open(host, await ticket(alepha))).status).toBe(302);
    const repair = await open(
      host,
      await ticket(alepha, { persona: { ...lea, email: "boss@acme.test" } }),
    );
    expect(repair.status).toBe(409);

    const boss = await realms.userRepository().findById(someone.id);
    expect(boss?.roles).toEqual(["admin"]);
    expect((await accounts(alepha)).identities).toHaveLength(1);
    await alepha.stop();
  });

  it("sends an off-site redirect home", async () => {
    const { alepha, host } = await boot();
    const res = await open(
      host,
      await ticket(alepha, { redirect: "//evil.example/steal" }),
    );
    expect(res.headers.get("location")).toBe("/");
    await alepha.stop();
  });

  it("refuses to boot in public mode, naming agents (#Q5259)", async () => {
    await expect(boot({ LORE_PERSONA_MODE: "public" })).rejects.toThrow(
      /no longer supported.*Use agents/,
    );
  });

  it("refuses to boot in local mode unless the server binds a loopback address (#Q5259)", async () => {
    await expect(boot({ LORE_PERSONA_MODE: "local" })).rejects.toThrow(
      /loopback/,
    );
    await expect(
      boot({ LORE_PERSONA_MODE: "local", SERVER_HOST: "0.0.0.0" }),
    ).rejects.toThrow(/not '0.0.0.0'/);
  });

  describe("local build cards", () => {
    const snapshot = JSON.stringify({ v: 1, personas: [lea] });
    const post = (
      host: string,
      persona: string,
      headers: Record<string, string> = { origin: host },
    ) =>
      fetch(`${host}/_lore/persona`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ persona, redirect: "/" }),
      });

    it("sign in a persona of the snapshot, by POST, in local mode", async () => {
      const { alepha, host } = await boot({
        LORE_PERSONA_MODE: "local",
        SERVER_HOST: "127.0.0.1",
        LORE_PERSONAS: snapshot,
      });
      const res = await post(host, "41");
      expect(res.status).toBe(303);
      expect(res.headers.get("set-cookie")).toMatch(/tokens/);
      expect((await post(host, "99")).status).toBe(404);
      await alepha.stop();
    });

    it("boot with a snapshot past 1024 characters", async () => {
      // A run of sixteen personas is past 1024, the size the variable was
      // first declared with.
      const many = Array.from({ length: 20 }, (_, i) => ({
        ...lea,
        id: String(100 + i),
        number: 100 + i,
        name: `Persona ${i}`,
        email: `persona-${100 + i}.acme@personas.invalid`,
      }));
      const long = JSON.stringify({ v: 1, personas: many });
      expect(long.length).toBeGreaterThan(1024);
      expect(long.length).toBeLessThanOrEqual(5000);
      const { alepha, host } = await boot({
        LORE_PERSONA_MODE: "local",
        SERVER_HOST: "127.0.0.1",
        LORE_PERSONAS: long,
      });
      expect((await post(host, "119")).status).toBe(303);
      await alepha.stop();
    });

    it("are refused from another site, and on a protected copy without the gate", async () => {
      const { alepha, host } = await boot({
        LORE_PERSONA_MODE: "local",
        SERVER_HOST: "127.0.0.1",
        LORE_PERSONAS: snapshot,
      });
      expect(
        (await post(host, "41", { origin: "https://evil.example" })).status,
      ).toBe(403);
      expect((await post(host, "41", {})).status).toBe(403);
      await alepha.stop();

      const gated = await boot({
        LORE_PERSONA_MODE: "local",
        SERVER_HOST: "127.0.0.1",
        LORE_PERSONAS: snapshot,
        SITE_GATE_USERNAME: "acme",
        SITE_GATE_PASSWORD: "correct-horse-battery",
      });
      // The route is open for tickets, not for a card without the gate.
      expect((await post(gated.host, "41")).status).toBe(404);
      const passed = await fetch(`${gated.host}/version`, {
        headers: {
          authorization: `Basic ${btoa("acme:correct-horse-battery")}`,
        },
      });
      const cookie =
        (passed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      expect(
        (await post(gated.host, "41", { origin: gated.host, cookie })).status,
      ).toBe(303);
      await gated.alepha.stop();
    });

    it("are refused to a request a proxy forwarded, or not addressed to a loopback name (#Q5278)", async () => {
      const { alepha, host } = await boot({
        LORE_PERSONA_MODE: "local",
        SERVER_HOST: "127.0.0.1",
        LORE_PERSONAS: snapshot,
      });
      // What Bay's proxy sends a copy it serves on a public domain.
      const proxies: Array<Record<string, string>> = [
        { "x-forwarded-for": "203.0.113.7" },
        { "x-forwarded-host": "app.example.com" },
        { forwarded: "for=203.0.113.7;host=app.example.com" },
        { "x-real-ip": "203.0.113.7" },
        { via: "1.1 caddy" },
      ];
      for (const proxy of proxies) {
        expect(
          (await post(host, "41", { origin: host, ...proxy })).status,
        ).toBe(404);
      }
      const personas = alepha.inject(PersonaSignInService);
      expect(personas.direct({ host: "app.example.com" })).toBe(false);
      expect(personas.direct({ host: "127.0.0.1:3000" })).toBe(true);
      expect(personas.direct({ host: "localhost" })).toBe(true);
      expect(personas.direct({ host: "[::1]:3000" })).toBe(true);
      expect(personas.direct({})).toBe(false);
      expect(
        personas.direct({ host: "127.0.0.1", "x-forwarded-proto": "https" }),
      ).toBe(false);
      // Straight to the loopback address, it still signs in.
      expect((await post(host, "41")).status).toBe(303);
      await alepha.stop();
    });

    it("are refused outside local mode", async () => {
      const { alepha, host } = await boot({
        LORE_PERSONA_MODE: "agents",
        LORE_PERSONAS: snapshot,
      });
      expect((await post(host, "41")).status).toBe(404);
      await alepha.stop();
    });
  });

  it("is open on a protected copy, and a valid ticket passes the site gate", async () => {
    const { alepha, host } = await boot({
      SITE_GATE_USERNAME: "acme",
      SITE_GATE_PASSWORD: "correct-horse-battery",
    });
    expect((await fetch(`${host}/version`)).status).toBe(401);

    const res = await open(host, await ticket(alepha));
    expect(res.status).toBe(302);
    const gate = (res.headers.getSetCookie?.() ?? [])
      .find((it) => it.startsWith("alepha_site_gate="))
      ?.split(";")[0];
    expect(gate).toBeTruthy();
    // The browser that followed it reaches the rest of the copy.
    expect(
      (await fetch(`${host}/version`, { headers: { cookie: gate ?? "" } }))
        .status,
    ).toBe(200);
    // A forged ticket passes nothing.
    expect((await open(host, "x.y")).status).toBe(404);
    await alepha.stop();
  });

  it("mints session tokens via tokensFor() using the same account and hook path (#Q5643)", async () => {
    seen.length = 0;
    const { alepha } = await boot();
    const personas = alepha.inject(PersonaSignInService);

    const spent = await personas.spend(await ticket(alepha));
    const result = await personas.tokensFor(spent.persona, "app");

    expect(result.access_token).toBeTruthy();
    expect(result.user).toMatchObject({
      email: lea.email,
      firstName: "Léa",
      lastName: "Martin",
      roles: ["manager"],
      enabled: true,
    });
    expect(seen).toEqual([{ email: lea.email, persona: "41", team: "north" }]);

    const { users, identities } = await accounts(alepha);
    expect(users).toHaveLength(1);
    expect(identities).toEqual([
      expect.objectContaining({
        provider: "lore-persona",
        providerUserId: "users:41",
      }),
    ]);
    await alepha.stop();
  });

  it("opens the session with the roles the app's hook assigned (#Q6088)", async () => {
    const { alepha, host } = await boot();
    const persona = { ...lea, attributes: { also: "coach" } };
    const rolesOf = async (headers: Record<string, string>) => {
      const res = await fetch(`${host}${alephaServerAuthRoutes.userinfo}`, {
        headers,
      });
      return ((await res.json()) as { user?: { roles?: string[] } }).user
        ?.roles;
    };

    const res = await open(host, await ticket(alepha, { persona }));
    const cookie = res.headers
      .getSetCookie()
      .map((it) => it.split(";")[0])
      .join("; ");
    // The realm's default role comes with every account.
    expect(await rolesOf({ cookie })).toEqual(["manager", "coach", "user"]);

    const { access_token, user } = await alepha
      .inject(PersonaSignInService)
      .tokensFor(persona);
    expect(user.roles).toEqual(["manager", "coach"]);
    expect(await rolesOf({ authorization: `Bearer ${access_token}` })).toEqual([
      "manager",
      "coach",
      "user",
    ]);
    await alepha.stop();
  });
});
