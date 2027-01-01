import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Alepha } from "alepha";
import { $realm, TestAccountTicketCodec } from "alepha/api/users";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerProvider } from "alepha/server";
import { AlephaServerAuth, alephaServerAuthRoutes } from "alepha/server/auth";
import { afterEach, describe, expect, it } from "vitest";

import { LorePersonaSignIn } from "./LorePersonaSignIn.ts";

const KEY = "a-copy-key-of-sixty-four-characters-aaaaaaaaaaaaaaaaaaaaaaaaaaaa";

class App {
  users = $realm({ features: { testAccounts: true } });
}

/**
 * The `loginAs` fixture's half that talks to Lore (#Q4602), against a fake
 * Lore that mints with the copy's key and a real app that takes test
 * accounts: the URL it answers signs the persona in.
 */
describe("LorePersonaSignIn", () => {
  const servers: Server[] = [];
  const apps: Alepha[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) server.close();
    for (const app of apps.splice(0)) await app.stop();
  });

  const theApp = async () => {
    const alepha = Alepha.create({
      env: {
        LOG_LEVEL: "error",
        SERVER_PORT: 0,
        DATABASE_URL: ":memory:",
        APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
        TEST_ACCOUNTS_KEY: KEY,
      },
    })
      .with(AlephaOrm)
      .with(AlephaServer)
      .with(AlephaSecurity)
      .with(AlephaServerAuth)
      .with(App);
    await alepha.start();
    apps.push(alepha);
    return alepha;
  };

  /**
   * A fake Lore: the routes the fixture calls, minting real tickets.
   */
  const fakeLore = async (copy: Alepha) => {
    const seen: Array<{ path: string; body: unknown; auth?: string }> = [];
    const codec = copy.inject(TestAccountTicketCodec);
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : undefined;
      seen.push({ path: req.url ?? "", body, auth: req.headers.authorization });
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.url === "/api/projects/by-slug/acme") return json(200, { id: 7 });
      if (req.url === "/api/getPersonas/7") {
        return json(200, [
          { number: 3, name: "Léa" },
          { number: 4, name: "Paul" },
        ]);
      }
      if (req.url === "/api/getUseCase/7/9") {
        return json(200, { actors: [{ number: 4 }] });
      }
      const mint = /^\/api\/signInAsPersona\/7\/(\d+)$/.exec(req.url ?? "");
      if (mint) {
        const { token } = await codec.create(
          {
            id: `p${mint[1]}`,
            name: mint[1] === "3" ? "Léa" : "Paul",
            email: `persona-${mint[1]}.acme@personas.invalid`,
          },
          KEY,
          { redirect: body?.redirect },
        );
        const base = copy.inject(ServerProvider).hostname;
        return json(200, {
          url: `${base}${alephaServerAuthRoutes.testAccount}?ticket=${encodeURIComponent(token)}`,
          expiresAt: new Date().toISOString(),
          app: body?.app ?? "shop",
          env: body?.env ?? "staging",
        });
      }
      json(404, { message: "Not found" });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    return { url: `http://127.0.0.1:${port}`, seen };
  };

  it("mints a URL for a persona by number, name or use case, and it signs the persona in", async () => {
    const app = await theApp();
    const lore = await fakeLore(app);
    const signIn = new LorePersonaSignIn({
      url: lore.url,
      apiKey: "ak_ordinary",
      project: "acme",
      app: "shop",
      env: "staging",
    });

    const url = await signIn.signInUrl("A3", { redirect: "/orders" });
    const res = await fetch(url, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/orders");
    expect(res.headers.get("set-cookie")).toMatch(/tokens/);

    await signIn.signInUrl("léa");
    await signIn.signInUrl("@U9");
    const mints = lore.seen.filter((it) =>
      it.path.startsWith("/api/signInAsPersona/"),
    );
    expect(mints.map((it) => it.path)).toEqual([
      "/api/signInAsPersona/7/3",
      "/api/signInAsPersona/7/3",
      "/api/signInAsPersona/7/4",
    ]);
    expect(mints[0]?.body).toEqual({
      app: "shop",
      env: "staging",
      redirect: "/orders",
    });
    expect(mints[0]?.auth).toBe("Bearer ak_ordinary");
  });

  it("refuses an agent job's key, with the reason", async () => {
    const signIn = new LorePersonaSignIn({
      url: "http://localhost:1",
      apiKey: "ak_lorejob_123",
      project: "acme",
    });
    await expect(signIn.signInUrl("A3")).rejects.toThrow(/MCP only/);
  });

  it("names an unknown persona", async () => {
    const app = await theApp();
    const lore = await fakeLore(app);
    const signIn = new LorePersonaSignIn({
      url: lore.url,
      apiKey: "ak_ordinary",
      project: "acme",
    });
    await expect(signIn.signInUrl("Nobody")).rejects.toThrow(
      /No persona named 'Nobody'/,
    );
  });
});
