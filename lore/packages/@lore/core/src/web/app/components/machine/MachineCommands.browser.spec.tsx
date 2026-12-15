import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { I18n } from "../../services/I18n.ts";
import MachineCommands from "./MachineCommands.tsx";

const world = {
  asked: [] as Array<Record<string, unknown>>,
};

/**
 * The machine's Commands tab, as `MachineLayout` mounts it.
 */
class Routes {
  machineCommands = $page({
    name: "machineCommands",
    path: "/:projectSlug/machines/:machineSlug/commands",
    component: () => null,
  });
}

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listMachineCommands: async (request: {
        query: Record<string, unknown>;
      }) => {
        world.asked.push(request.query);
        return {
          items: [
            {
              id: "00000000-0000-4000-8000-0000000000c1",
              kind: "deploy",
              status: "failed",
              createdAt: "2026-12-14T00:00:00.000Z",
              error: "image pull refused",
            },
          ],
          total: 120,
        };
      },
    });
  }
}

/**
 * A machine's Commands tab (#Q5214): filters by kind, status, day and the
 * reason's words, sent to the server, read from a link on arrival, and a
 * page at a time past the last 200.
 */
describe("MachineCommands", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.asked = [];
    window.history.replaceState(null, "", "/");
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (url: `/${string}`) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n);
    alepha.inject(Routes);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, title: "Acme", slug: "acme" }),
    );
    window.history.replaceState(null, "", url);
    await alepha.inject(ReactRouter).push(url);
    render(
      <AlephaContext.Provider value={alepha}>
        <MachineCommands />
      </AlephaContext.Provider>,
    );
  };

  it("asks the server for one page, with no filter by default", async ({
    expect,
  }) => {
    await show("/acme/machines/ovh-3/commands");
    await screen.findByText("image pull refused");
    expect(world.asked[0]).toMatchObject({ offset: 0 });
    expect(world.asked[0].kind).toBeUndefined();
    expect(world.asked[0].status).toBeUndefined();
    expect(world.asked[0].limit).toBeLessThanOrEqual(200);
  });

  it("opens a link's filters and sends them to the server, comma-joined", async ({
    expect,
  }) => {
    await show(
      "/acme/machines/ovh-3/commands?kind=deploy,upgrade&status=failed&search=pull",
    );
    await screen.findByText("image pull refused");
    await waitFor(() =>
      expect(world.asked.at(-1)).toMatchObject({
        kind: "deploy,upgrade",
        status: "failed",
        search: "pull",
      }),
    );
  });
});
