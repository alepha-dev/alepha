import { DialogProvider } from "@alepha/ui";
import { virtualClientFake } from "@lore/core/testing";
import { BotConsent } from "@lore/core/web";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { NativeBotConsent } from "./NativeBotConsent.ts";

/**
 * The account's preferences, as the server keeps them.
 */
const boot = async (saved: Record<string, unknown> | null = null) => {
  const server = { value: saved, reads: 0, offline: false };
  class FakeLinkProvider extends LinkProvider {
    // matches the real client's own loose virtual-action shape
    override client(): any {
      return virtualClientFake({
        getMyPreference: async () => {
          server.reads++;
          if (server.offline) throw new Error("offline");
          return { key: "bot-consent", value: server.value };
        },
        changeMyPreference: async (request: any) => {
          server.value = { ...server.value, ...request.body.set };
          return { key: "bot-consent", value: server.value };
        },
      });
    }
  }
  const alepha = Alepha.create({ env: { LOG_LEVEL: "silent" } })
    .with({ provide: LinkProvider, use: FakeLinkProvider })
    .with({ provide: BotConsent, use: NativeBotConsent })
    .with(AlephaReact)
    .with(AlephaReactI18n);
  const consent = alepha.inject(BotConsent);
  await alepha.start();
  alepha.store.set(currentUserAtom, { id: "ada" } as any);
  render(
    <AlephaContext.Provider value={alepha}>
      <DialogProvider>
        <i />
      </DialogProvider>
    </AlephaContext.Provider>,
  );
  return { alepha, consent, server };
};

const press = async (index: number) => {
  const dialog = await screen.findByTestId("bot-consent");
  fireEvent.click(dialog.querySelectorAll("button")[index]!);
};

describe("the app's question before a message goes to a bot", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => setupJsdomMocks());

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
  });

  it("asks once a person, and keeps the answer with the account", async () => {
    const app = await boot();
    alepha = app.alepha;
    // Two sends at once are one question.
    const answers = Promise.all([app.consent.ask(), app.consent.ask()]);
    await press(1);
    expect(await answers).toEqual([true, true]);
    expect(app.server.value).toEqual({ agreedAt: expect.any(String) });
    expect(await app.consent.ask()).toBe(true);
    expect(app.server.reads).toBe(1);

    // Somebody else signs in on the same phone.
    app.server.value = null;
    app.alepha.store.set(currentUserAtom, { id: "bob" } as any);
    const other = app.consent.ask();
    await press(1);
    expect(await other).toBe(true);
  });

  it("asks nobody who agreed on another phone", async () => {
    const app = await boot({ agreedAt: "2026-12-28T00:00:00.000Z" });
    alepha = app.alepha;
    expect(await app.consent.ask()).toBe(true);
    expect(screen.queryByTestId("bot-consent")).toBeNull();
  });

  it("sends nothing after a refusal, and asks again the next time", async () => {
    const app = await boot();
    alepha = app.alepha;
    const refused = app.consent.ask();
    await press(0);
    expect(await refused).toBe(false);
    expect(app.server.value).toBeNull();
    await waitFor(() => expect(screen.queryByTestId("bot-consent")).toBeNull());

    app.server.offline = true;
    const again = app.consent.ask();
    await press(1);
    expect(await again).toBe(true);
  });
});
