import { DialogProvider, Toaster } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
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
      listStackRevisions: async () => ({ items: [] }),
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
            label="shop-production"
            applied={3}
            hasMachine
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

const compose = (tag: string) =>
  ["services:", "  web:", `    image: acme/web:${tag}`, ""].join("\n");

/**
 * The server of a stack at revision 2: 3 failed, 4 was never deployed.
 */
class FakeStack extends LinkProvider {
  sent: Array<[string, any]> = [];

  override client(): any {
    const write = (name: string) => async (args: any) => {
      this.sent.push([name, args.body]);
      return {};
    };
    return virtualClientFake({
      listStackDeployments: async () => ({
        live: "d2",
        deployedRevisions: [3, 2, 1],
        items: [
          {
            id: "d3",
            revision: 3,
            status: "failed",
            error: "web: pull access denied",
            createdAt: "2026-12-03T10:00:00.000Z",
          },
          {
            id: "d2",
            revision: 2,
            status: "succeeded",
            plan: JSON.stringify({ created: [], changed: ["web"] }),
            createdAt: "2026-12-02T10:00:00.000Z",
          },
          {
            id: "d1",
            revision: 1,
            status: "succeeded",
            createdAt: "2026-12-01T10:00:00.000Z",
          },
        ],
      }),
      listStackRevisions: async () => ({
        items: [4, 3, 2, 1].map((number) => ({
          id: `r${number}`,
          number,
          sha256: "",
          createdAt: `2026-12-0${number}T09:00:00.000Z`,
          compose: compose(String(number)),
        })),
      }),
      deployStackEnvironment: write("deploy"),
      rollbackStackEnvironment: write("rollback"),
    });
  }
}

class Routes {
  deploys = $page({
    name: "stackDeploys",
    path: "/deploys",
    component: () => null,
  });
}

/**
 * The Deploys tab's table and panel (#Q6641): the deploys, the revisions
 * never deployed, and for each its compose file and its one verb.
 */
describe("StackDeploysTab, its table and panel", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
    // The wide page: the panel beside the table.
    window.matchMedia = ((query: string) => ({
      matches: query.includes("min-width: 1024px"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    })) as never;
  });

  afterEach(async () => {
    cleanup();
    window.history.replaceState({}, "", "/");
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (
    path: `/${string}` = "/deploys",
    permissions: string[] = ["*"],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeStack })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
      permissions,
    } as never);
    await alepha.inject(ReactRouter).push(path);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <StackDeploysTab
            target={{ projectId: 1, stackId: "s1", environmentId: "e1" }}
            label="shop-production"
            applied={2}
            hasMachine
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findAllByTestId("stack-deploy-row");
    return alepha.inject(LinkProvider) as FakeStack;
  };

  const panel = () => screen.findByTestId("stack-deploy-panel");
  const option = async (name: string) =>
    fireEvent.click(await screen.findByRole("option", { name }));

  it("lists the deploys and the revision never deployed, one of them live", async ({
    expect,
  }) => {
    await show();
    const rows = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.textContent);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain("Revision 4Not deployed");
    expect(rows[1]).toContain("Revision 3Failedweb: pull access denied");
    expect(rows[2]).toContain("Revision 2Liveweb changed");
    expect(screen.getAllByTestId("stack-deploy-live")).toHaveLength(1);
  });

  it("opens a failed deploy on its error, and its file against the revision before, then any other", async ({
    expect,
  }) => {
    await show();
    fireEvent.click(screen.getByText("Revision 3"));
    const open = await panel();
    await waitFor(() => expect(window.location.search).toContain("deploy=d3"));
    expect(within(open).getByTestId("stack-deploy-error").textContent).toBe(
      "web: pull access denied",
    );
    const diff = () =>
      within(open).getByTestId("stack-revision-diff").textContent;
    expect(diff()).toContain("-    image: acme/web:2");
    expect(diff()).toContain("+    image: acme/web:3");

    fireEvent.click(
      within(within(open).getByTestId("stack-revision-with")).getByRole(
        "combobox",
      ),
    );
    await option("Compared with 1");
    await waitFor(() => expect(diff()).toContain("-    image: acme/web:1"));
  });

  it("deploys a newer revision at once", async ({ expect }) => {
    const server = await show("/deploys?revision=4");
    const button = within(await panel()).getByTestId("stack-panel-deploy");
    expect(button.textContent).toBe("Deploy");
    fireEvent.click(button);
    await waitFor(() =>
      expect(server.sent).toEqual([["deploy", { revision: 4 }]]),
    );
  });

  it("sends the running revision again as a redeploy", async ({ expect }) => {
    const server = await show("/deploys?deploy=d2");
    const button = within(await panel()).getByTestId("stack-panel-deploy");
    expect(button.textContent).toBe("Redeploy");
    fireEvent.click(button);
    await waitFor(() =>
      expect(server.sent).toEqual([["deploy", { revision: 2 }]]),
    );
  });

  it("asks before it rolls back to an older one", async ({ expect }) => {
    const server = await show("/deploys?deploy=d1");
    const button = within(await panel()).getByTestId("stack-panel-deploy");
    expect(button.textContent).toBe("Roll back");
    fireEvent.click(button);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "Roll shop-production back to revision 1?",
    );
    expect(server.sent).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Roll back" }));
    await waitFor(() =>
      expect(server.sent).toEqual([["rollback", { revision: 1 }]]),
    );
  });

  it("shows the first revision's file whole", async ({ expect }) => {
    await show("/deploys?deploy=d1");
    const diff = within(await panel()).getByTestId("stack-revision-diff");
    expect(diff.textContent).toContain("image: acme/web:1");
    expect(diff.textContent).toContain("services:");
  });

  it("offers no verb to who only reads", async ({ expect }) => {
    await show("/deploys?deploy=d1", ["app:read"]);
    expect(
      within(await panel()).queryByTestId("stack-panel-deploy"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Roll back" })).toBeNull();
  });
});
