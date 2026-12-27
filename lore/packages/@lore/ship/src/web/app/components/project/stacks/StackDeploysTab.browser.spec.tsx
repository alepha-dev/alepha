import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { ShipI18n } from "../../../services/ShipI18n.ts";
import StackDeploysTab from "./StackDeploysTab.tsx";

let hidden = false;
Object.defineProperty(document, "hidden", {
  configurable: true,
  get: () => hidden,
});

/**
 * The server: the one deploy it lists, whose status a spec moves, and how
 * many times the list was read.
 */
class FakeLinkProvider extends LinkProvider {
  status = "running";
  reads = 0;
  failing = false;

  list() {
    return {
      items: [
        {
          id: "d1",
          status: this.status,
          revision: 3,
          createdAt: "2026-12-01T10:00:00.000Z",
        },
      ],
    };
  }

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      listStackDeployments: async () => {
        this.reads += 1;
        if (this.failing) throw new AlephaError("No answer (spec)");
        return this.list();
      },
    });
  }
}

/**
 * The Deploys tab follows a deploy in flight by reading its list again, and
 * asks for nothing once every deploy has finished, or while nobody looks.
 */
describe("StackDeploysTab, its poll", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    hidden = false;
  });

  const mount = async (
    status: string,
    before?: (app: Alepha, server: FakeLinkProvider) => void,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
      permissions: ["*"],
    } as never);
    const app = alepha;
    const server = app.inject(FakeLinkProvider);
    server.status = status;
    before?.(app, server);
    const dateTime = app.inject(DateTimeProvider);
    dateTime.pause();
    // Long enough for a read that was sent to be answered, and for the poll
    // to start or stop on its answer.
    const settle = () =>
      act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    const travel = async (seconds: number) => {
      await act(() => dateTime.travel([seconds, "seconds"]));
      await settle();
    };
    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <StackDeploysTab
            target={{ projectId: 1, stackId: "s1", environmentId: "e1" }}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("stack-deploy-row");
    await settle();
    return { server, travel };
  };

  it("reads the list again every 3 seconds while one is in flight, and stops with it", async ({
    expect,
  }) => {
    const { server, travel } = await mount("running");
    expect(server.reads).toBe(1);

    await travel(3);
    expect(server.reads).toBe(2);

    server.status = "succeeded";
    await travel(3);
    expect(server.reads).toBe(3);

    await travel(30);
    expect(server.reads).toBe(3);
  });

  it("never polls a list where everything has finished", async ({ expect }) => {
    const { server, travel } = await mount("succeeded");
    await travel(30);
    expect(server.reads).toBe(1);
  });

  it("follows a cached list in flight although its first read failed", async ({
    expect,
  }) => {
    const { server, travel } = await mount("running", (app, server) => {
      app.inject(QueryCache).set(["stack-deployments", 1, "e1"], server.list());
      server.failing = true;
    });
    expect(server.reads).toBe(1);

    server.failing = false;
    await travel(3);
    expect(server.reads).toBe(2);
  });

  it("skips its ticks in a hidden tab, and resumes once it is visible", async ({
    expect,
  }) => {
    const { server, travel } = await mount("queued");

    hidden = true;
    await travel(3);
    await travel(3);
    expect(server.reads).toBe(1);

    hidden = false;
    await travel(3);
    expect(server.reads).toBe(2);
  });
});
