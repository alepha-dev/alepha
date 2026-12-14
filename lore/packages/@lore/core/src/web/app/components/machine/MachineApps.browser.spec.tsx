import { DialogProvider, Toaster } from "@alepha/ui";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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
import MachineApps from "./MachineApps.tsx";

const COMMAND = "00000000-0000-4000-8000-0000000000c1";

const world = {
  canUpdate: true,
  outcome: { status: "failed", error: "" } as { status: string; error: string },
  scaled: [] as unknown[],
};

/**
 * The machine's Apps tab, as `MachineLayout` mounts it.
 */
class Routes {
  machineApps = $page({
    name: "machineApps",
    path: "/:projectSlug/machines/:machineSlug/apps",
    component: () => null,
  });
}

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getMachine: async () => ({
        id: "00000000-0000-4000-8000-0000000000a1",
        slug: "ovh-3",
        can: { update: world.canUpdate, delete: false, lend: false },
        inventory: {
          apps: {
            list: [
              {
                key: "shop.web/next",
                name: "shop.web",
                env: "next",
                state: "running",
                replicaCount: 3,
                replicas: [
                  { index: 1, healthy: true, restarts: 0 },
                  { index: 2, healthy: true, restarts: 0 },
                  { index: 3, healthy: true, restarts: 0 },
                ],
              },
              {
                key: "shop.db/next",
                name: "shop.db",
                env: "next",
                state: "running",
              },
            ],
          },
        },
      }),
      scaleMachineApp: async (request: unknown) => {
        world.scaled.push(request);
        return { commandId: COMMAND };
      },
      listMachineCommands: async () => ({
        items: [
          {
            id: COMMAND,
            kind: "scale",
            status: world.outcome.status,
            createdAt: "2026-12-14T00:00:00.000Z",
            ...(world.outcome.error ? { error: world.outcome.error } : {}),
          },
        ],
      }),
    });
  }
}

/**
 * The Scale control of a machine's Apps tab (#Q4984): on what has replicas
 * only, for a member who may change the machine; it sends the count, then
 * says what the machine answered, a refusal in the machine's own words.
 */
describe("MachineApps, scaling", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    world.canUpdate = true;
    world.outcome = { status: "failed", error: "" };
    world.scaled = [];
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async () => {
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
    await alepha.inject(ReactRouter).push("/acme/machines/ovh-3/apps");
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <MachineApps />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByText("3/3 healthy");
  };

  const scaleTo = async (count: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Scale replicas" }));
    const input = await screen.findByLabelText("Replicas, 1 to 32");
    fireEvent.change(input, { target: { value: count } });
    fireEvent.click(screen.getByRole("button", { name: "Scale" }));
  };

  it("offers Scale on an app with replicas only, and sends the count", async ({
    expect,
  }) => {
    world.outcome = { status: "done", error: "" };
    await show();
    // One Scale, on the app service: the Compose service has none.
    expect(
      screen.getAllByRole("button", { name: "Scale replicas" }),
    ).toHaveLength(1);

    await scaleTo("5");
    await waitFor(() =>
      expect(world.scaled).toEqual([
        {
          params: { projectId: 7, machine: "ovh-3" },
          body: { app: "shop.web", environment: "next", replicas: 5 },
        },
      ]),
    );
    expect(
      await screen.findByText("shop.web/next runs 5 replicas"),
    ).toBeTruthy();
  });

  it("says what the machine refused, in its own words", async ({ expect }) => {
    world.outcome = {
      status: "failed",
      error: "shop.web/next keeps its SQLite database in Bay: one replica",
    };
    await show();
    await scaleTo("2");
    expect(
      await screen.findByText(
        "shop.web/next keeps its SQLite database in Bay: one replica",
      ),
    ).toBeTruthy();
  });

  it("offers nothing to a member who may not change the machine", async ({
    expect,
  }) => {
    world.canUpdate = false;
    await show();
    expect(
      screen.queryAllByRole("button", { name: "Scale replicas" }),
    ).toHaveLength(0);
  });
});
