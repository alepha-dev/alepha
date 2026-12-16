import { Alepha } from "alepha";
import { $realm } from "alepha/api/users";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer, ServerHelmetProvider } from "alepha/server";
import { AlephaServerAuth } from "alepha/server/auth";
import { describe, expect, it } from "vitest";

import {
  AlephaLorePersonaCards,
  lorePersonaCardsAtom,
} from "../cards/index.ts";

class App {
  users = $realm();
}

/**
 * Exposes the sources the page's CSP will carry.
 */
class TestHelmet extends ServerHelmetProvider {
  public sourcesOf(directive: string) {
    return this.cspSources.get(directive) ?? [];
  }
}

const snapshot = JSON.stringify({
  v: 1,
  personas: [
    {
      id: "41",
      number: 3,
      name: "Léa Martin",
      email: "persona-3.acme@personas.invalid",
      avatar:
        "https://lore.example.app/public/persona-avatars/0123456789abcdef",
    },
  ],
});

const boot = async (mode: string) => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      SERVER_PORT: 0,
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
      LORE_PERSONA_KEY: "k".repeat(64),
      LORE_PERSONA_MODE: mode,
      LORE_PERSONAS: snapshot,
      SERVER_HOST: "127.0.0.1",
    },
  })
    .with({ provide: ServerHelmetProvider, use: TestHelmet })
    .with(AlephaOrm)
    .with(AlephaServer)
    .with(AlephaSecurity)
    .with(AlephaServerAuth)
    .with(App)
    .with(AlephaLorePersonaCards);
  await alepha.start();
  return alepha;
};

const render = (alepha: Alepha, headers?: Record<string, string>) =>
  alepha.events.emit(
    "react:server:render:begin",
    (headers ? { request: { headers } } : {}) as never,
  );

/**
 * The server half of the login page cards (#Q4600): the snapshot reaches
 * the page at render, and Lore's origin joins `img-src` so the pictures
 * load; nothing of either outside `local` mode.
 */
describe("PersonaCardsPublisher", () => {
  it("publishes the snapshot at render and lets Lore's pictures load", async () => {
    const alepha = await boot("local");
    expect(
      (alepha.inject(ServerHelmetProvider) as TestHelmet).sourcesOf("img-src"),
    ).toContain("https://lore.example.app");

    await render(alepha, { host: "127.0.0.1:3000" });
    const published = alepha.store.get(lorePersonaCardsAtom)?.personas;
    expect(published).toHaveLength(1);
    // Card fields only: the e-mail and attributes stay on the server.
    expect(published?.[0]).not.toHaveProperty("email");
    await alepha.stop();
  });

  it("publishes nothing to a request a proxy forwarded, one for another host, or a render with no request (#Q5278)", async () => {
    const alepha = await boot("local");
    const renders: Array<Record<string, string> | undefined> = [
      { host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.7" },
      { host: "app.example.com" },
      undefined,
    ];
    for (const headers of renders) {
      await render(alepha, { host: "127.0.0.1:3000" });
      expect(alepha.store.get(lorePersonaCardsAtom)?.personas).toHaveLength(1);
      await render(alepha, headers);
      expect(alepha.store.get(lorePersonaCardsAtom)?.personas).toEqual([]);
    }
    await alepha.stop();
  });

  it("publishes nothing in agents mode", async () => {
    const alepha = await boot("agents");
    expect(
      (alepha.inject(ServerHelmetProvider) as TestHelmet).sourcesOf("img-src"),
    ).not.toContain("https://lore.example.app");
    await render(alepha, { host: "127.0.0.1:3000" });
    expect(alepha.store.get(lorePersonaCardsAtom)?.personas).toEqual([]);
    await alepha.stop();
  });
});
