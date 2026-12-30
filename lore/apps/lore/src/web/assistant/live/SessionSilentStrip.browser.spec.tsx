import { DialogProvider } from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";
import { virtualClientFake } from "@lore/core/testing";
import { I18n } from "@lore/core/web";
import { PromptsI18n } from "@lore/prompts/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import SessionSilentStrip from "./SessionSilentStrip.tsx";

const poked: unknown[] = [];

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      pokeJob: async (args: { params: unknown }) => {
        poked.push(args.params);
        return {};
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

/**
 * What the page says of a job that writes nothing (#Q6544).
 */
describe("SessionSilentStrip (#Q6544)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
    poked.length = 0;
  });

  const show = async (silentFor: number, pokedAgo?: number) => {
    const alepha = Alepha.create()
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(StubRoutes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const now = alepha.inject(DateTimeProvider).pause().valueOf();
    const ago = (minutes: number) =>
      new Date(now - minutes * 60_000).toISOString();
    const job = {
      id: "00000000-0000-4000-8000-000000000001",
      kind: "agent",
      status: "running",
      input: { agent: "claude" },
      pokeable: true,
      startedAt: ago(90),
      lastEventAt: ago(silentFor),
      idle: {
        seconds: 1200,
        windowSeconds: 600,
        ...(pokedAgo === undefined ? {} : { pokedAt: ago(pokedAgo) }),
      },
    } as unknown as HostJobResource;
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <SessionSilentStrip job={job} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("says for how long, when its machine pokes it, and pokes it now", async ({
    expect,
  }) => {
    await show(14);
    const strip = screen.getByTestId("session-silent-strip");
    expect(strip.textContent).toContain("No output for 14m");
    expect(strip.textContent).toContain("poked in 6m");
    expect(screen.getByTestId("job-silent-stop").textContent).toBe("Stop");
    fireEvent.click(screen.getByTestId("job-silent-poke"));
    await waitFor(() =>
      expect(poked).toEqual([
        { jobId: "00000000-0000-4000-8000-000000000001" },
      ]),
    );
  });

  it("says when its machine stops it, once poked", async ({ expect }) => {
    await show(23, 3);
    const strip = screen.getByTestId("session-silent-strip");
    expect(strip.textContent).toContain("Poked, no answer yet");
    expect(strip.textContent).toContain("stops in 7m");
  });

  it("shows nothing for a job that writes", async ({ expect }) => {
    await show(2);
    expect(screen.queryByTestId("session-silent-strip")).toBeNull();
  });
});
