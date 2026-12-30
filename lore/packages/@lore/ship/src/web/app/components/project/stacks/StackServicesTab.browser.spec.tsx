import { DialogProvider, Toaster } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackServicesResource } from "../../../../../api/schemas/stackServicesResourceSchema.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import StackServicesTab from "./StackServicesTab.tsx";

const REQUEST = "00000000-0000-4000-8000-0000000000f1";

const SERVICES: StackServicesResource = {
  revision: 3,
  services: [
    {
      name: "web",
      kind: "app",
      app: "shop",
      routes: ["@"],
      state: "degraded",
      running: true,
      replicaCount: 3,
      variables: ["SESSION_SECRET"],
      replicas: [
        { index: 1, healthy: true, restarts: 0 },
        { index: 2, healthy: false, restarts: 4 },
        { index: 3, healthy: true, restarts: 0 },
      ],
    },
    {
      name: "db",
      kind: "service",
      image: "postgres:17-alpine",
      routes: [],
      state: "running",
      running: true,
      memoryBytes: 1024 * 1024 * 212,
      mounts: [{ volume: "pgdata", target: "/var/lib/postgresql/data" }],
    },
    {
      name: "search",
      kind: "service",
      image: "getmeili/meilisearch:v1.12",
      routes: [],
      state: "exited",
      running: false,
      mounts: [{ volume: "index", target: "/data" }],
    },
  ],
  volumes: [
    { name: "pgdata", backedUp: true },
    { name: "index", backedUp: false },
    { name: "scratch", backedUp: false },
  ],
};

const ENVIRONMENT = {
  id: "00000000-0000-4000-8000-0000000000e1",
  env: "production",
  routes: [
    { service: "web", domain: "shop.example.app" },
    { service: "gone", domain: "old.example.app" },
  ],
  addresses: [
    { service: "web", domain: "shop.example.app", pending: true },
    { service: "web", domain: "web.example.app" },
  ],
} as unknown as StackEnvironmentResource;

const world: {
  services: StackServicesResource;
  backups: unknown;
  permissions: string[];
} = {
  services: SERVICES,
  backups: { status: "reported", services: [] },
  permissions: ["*"],
};

/** Every logs request the tab sent, by its body. */
const asked: Array<Record<string, unknown>> = [];
/** Every write, by its action and what it was sent. */
const sent: Array<[string, any]> = [];

class FakeLinks extends LinkProvider {
  override client(): any {
    const write = (name: string) => (args: any) => {
      sent.push([name, args]);
      return {};
    };
    const answers: Record<string, (args: any) => unknown> = {
      listStackServices: () => world.services,
      getStackBackups: () => world.backups,
      stackServiceAction: write("stackServiceAction"),
      addStackRoute: write("addStackRoute"),
      removeStackRoute: write("removeStackRoute"),
      requestStackLogs: (args) => {
        asked.push(args.body);
        return { request: REQUEST };
      },
      readStackLogs: () => ({
        status: "done",
        lines: [{ raw: "[#2] listening" }],
      }),
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(async (args: unknown) => answers[name]?.(args), {
            can: () => true,
          }),
      },
    );
  }
}

class Routes {
  services = $page({
    name: "stackServices",
    path: "/services",
    component: () => null,
  });
}

/**
 * The Services tab of a stack environment (#Q6640): a table of services, and
 * a panel holding everything about the one picked, in the address.
 */
describe("StackServicesTab", () => {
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

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    window.history.replaceState({}, "", "/");
    await alepha?.stop();
    alepha = undefined;
    asked.length = 0;
    sent.length = 0;
    world.services = SERVICES;
    world.backups = { status: "reported", services: [] };
    world.permissions = ["*"];
  });

  const show = async (path: `/${string}` = "/services") => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
      permissions: world.permissions,
    } as never);
    await alepha.inject(ReactRouter).push(path);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <StackServicesTab
            target={{
              projectId: 1,
              stackId: "00000000-0000-4000-8000-000000000001",
              environmentId: "00000000-0000-4000-8000-0000000000e1",
            }}
            environment={ENVIRONMENT}
            variableHref={(name) => `/variables?variable=${name}`}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("stack-service-web");
  };

  const open = async (name: string) => {
    fireEvent.click(screen.getByTestId(`stack-service-${name}`));
    return await screen.findByTestId("stack-service-panel");
  };

  it("opens a service's panel from its row, in the address, and closes it from there", async ({
    expect,
  }) => {
    await show();
    expect(screen.queryByTestId("stack-service-panel")).toBeNull();

    const panel = await open("web");
    expect(within(panel).getByRole("heading", { level: 2 }).textContent).toBe(
      "web",
    );
    await waitFor(() =>
      expect(window.location.search).toContain("service=web"),
    );

    fireEvent.click(screen.getByTestId("stack-panel-close"));
    await waitFor(() =>
      expect(screen.queryByTestId("stack-service-panel")).toBeNull(),
    );
    expect(window.location.search).not.toContain("service=");
  });

  it("shows one chip per replica, and none for a service running one", async ({
    expect,
  }) => {
    await show("/services?service=web");
    const panel = await screen.findByTestId("stack-service-panel");
    for (const i of [1, 2, 3]) {
      expect(within(panel).getByTestId(`replica-${i}`).textContent).toBe(
        `#${i}`,
      );
    }
    expect(within(panel).getByTestId("replica-2").getAttribute("title")).toBe(
      "Replica #2, restarted 4 times",
    );

    await open("db");
    await waitFor(() =>
      expect(screen.queryByTestId("replica-badges")).toBeNull(),
    );
  });

  it("has a column only for the figures a service reports", async ({
    expect,
  }) => {
    await show();
    const head = screen.getByTestId("stack-services").querySelector("thead");
    expect(head?.textContent).toContain("Memory");
    expect(head?.textContent).not.toContain("Restarts");
    expect(head?.textContent).not.toContain("Uptime");
  });

  it("flags the volume no backup covers, on its row and in its panel", async ({
    expect,
  }) => {
    await show();
    const row = (name: string) =>
      screen.getByTestId(`stack-service-${name}`).closest("tr");
    expect(row("search")?.textContent).toContain("No backup");
    expect(row("db")?.textContent).not.toContain("No backup");

    const panel = await open("search");
    const data = within(panel).getByTestId("stack-service-data");
    expect(data.textContent).toContain("index");
    expect(data.textContent).toContain("/data");
    expect(data.textContent).toContain("No backup");
  });

  it("restarts from the row, starts what is stopped, and asks before stopping", async ({
    expect,
  }) => {
    await show();
    const db = screen.getByTestId("stack-service-db").closest("tr")!;
    fireEvent.click(within(db).getByRole("button", { name: "Restart" }));
    await waitFor(() =>
      expect(sent.at(-1)?.[1].params).toMatchObject({
        service: "db",
        verb: "restart",
      }),
    );
    expect(screen.queryByTestId("stack-service-panel")).toBeNull();

    await open("search");
    expect(screen.queryByTestId("stack-service-stop")).toBeNull();
    fireEvent.click(screen.getByTestId("stack-service-start"));
    await waitFor(() =>
      expect(sent.at(-1)?.[1].params).toMatchObject({
        service: "search",
        verb: "start",
      }),
    );

    await open("db");
    const before = sent.length;
    fireEvent.click(await screen.findByTestId("stack-service-stop"));
    const dialog = await screen.findByRole("alertdialog");
    expect(sent).toHaveLength(before);
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
    await waitFor(() =>
      expect(sent.at(-1)?.[1].params).toMatchObject({
        service: "db",
        verb: "stop",
      }),
    );
  });

  it("removes a domain added by hand, not one the compose file gives, and adds one", async ({
    expect,
  }) => {
    await show("/services?service=web");
    const block = await screen.findByTestId("stack-service-addresses");
    const added = within(block).getByTestId("stack-route-row");
    expect(added.textContent).toContain("shop.example.app");
    expect(added.textContent).toContain("Pending");
    expect(block.textContent).toContain("web.example.app");
    expect(
      within(block).getAllByRole("button", { name: /^Remove/ }),
    ).toHaveLength(1);

    fireEvent.click(
      within(added).getByRole("button", { name: "Remove shop.example.app" }),
    );
    await waitFor(() =>
      expect(sent.at(-1)).toMatchObject([
        "removeStackRoute",
        { query: { domain: "shop.example.app" } },
      ]),
    );

    fireEvent.change(
      within(block).getByRole("textbox", { name: "Add a domain" }),
      { target: { value: "new.example.app" } },
    );
    fireEvent.click(within(block).getByTestId("stack-route-save"));
    await waitFor(() =>
      expect(sent.at(-1)).toMatchObject([
        "addStackRoute",
        { body: { service: "web", domain: "new.example.app" } },
      ]),
    );
  });

  it("leads from a variable to the Variables tab, on it", async ({
    expect,
  }) => {
    await show("/services?service=web");
    const panel = await screen.findByTestId("stack-service-panel");
    expect(
      within(panel)
        .getByRole("link", { name: "SESSION_SECRET" })
        .getAttribute("href"),
    ).toBe("/variables?variable=SESSION_SECRET");
  });

  it("lists what no service carries: a domain whose service is gone, a volume nothing mounts", async ({
    expect,
  }) => {
    await show();
    const loose = screen.getByTestId("stack-unattached");
    expect(loose.textContent).toContain("old.example.app");
    expect(loose.textContent).toContain("scratch");
    expect(loose.textContent).not.toContain("pgdata");
    fireEvent.click(
      within(loose).getByRole("button", { name: "Remove old.example.app" }),
    );
    await waitFor(() =>
      expect(sent.at(-1)).toMatchObject([
        "removeStackRoute",
        { query: { domain: "old.example.app" } },
      ]),
    );
  });

  it("shows a stack nothing deployed as such, its verbs and logs disabled", async ({
    expect,
  }) => {
    world.services = {
      ...SERVICES,
      deployed: false,
      services: SERVICES.services.map(({ name, kind, image, app, routes }) => ({
        name,
        kind,
        image,
        app,
        routes,
      })),
    };
    await show("/services?service=web");
    const panel = await screen.findByTestId("stack-service-panel");
    expect(panel.textContent).toContain("Not deployed");
    expect(within(panel).getByTestId("stack-service-restart")).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(panel).getByRole("radio", { name: "Logs" })).toHaveProperty(
      "disabled",
      true,
    );
    // A domain can be set before the first deploy.
    expect(within(panel).getByTestId("stack-route-save")).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("lists a service only the machine's backups know, and opens on them", async ({
    expect,
  }) => {
    world.backups = {
      status: "reported",
      host: { id: "h1", slug: "vps", online: true, deployAllowed: true },
      services: [{ service: "olddb", machineApp: "shop.olddb", events: [] }],
    };
    await show("/services?service=olddb&section=backups");
    await screen.findByTestId("stack-service-olddb");
    await screen.findByTestId("backup-panel");
  });

  it("offers no verb, no logs and no domain to who only reads", async ({
    expect,
  }) => {
    world.permissions = ["app:read"];
    await show("/services?service=web&section=logs");
    const panel = await screen.findByTestId("stack-service-panel");
    expect(within(panel).queryByTestId("stack-service-restart")).toBeNull();
    expect(within(panel).queryByRole("radio", { name: "Logs" })).toBeNull();
    expect(screen.queryByTestId("stack-route-save")).toBeNull();
    expect(asked).toEqual([]);
  });

  it("asks for logs only once they are opened: every replica's, then the one picked", async ({
    expect,
  }) => {
    await show();
    await open("web");
    expect(asked).toEqual([]);

    const web = screen.getByTestId("stack-service-web").closest("tr")!;
    fireEvent.click(within(web).getByRole("button", { name: "Logs" }));
    await screen.findByTestId("stack-logs-replicas");
    await waitFor(() =>
      expect(asked).toEqual([{ service: "web", lines: 200 }]),
    );
    expect(
      screen.getByTestId("stack-logs-replica-all").getAttribute("aria-pressed"),
    ).toBe("true");
    await screen.findByText("[#2] listening");

    fireEvent.click(screen.getByTestId("stack-logs-replica-2"));
    await waitFor(() =>
      expect(asked).toEqual([
        { service: "web", lines: 200 },
        { service: "web", lines: 200, replica: 2 },
      ]),
    );
  });

  it("offers no replica filter for a service running one", async ({
    expect,
  }) => {
    await show("/services?service=db&section=logs");
    await screen.findByTestId("stack-service-logs");
    expect(screen.queryByTestId("stack-logs-replicas")).toBeNull();
  });
});
