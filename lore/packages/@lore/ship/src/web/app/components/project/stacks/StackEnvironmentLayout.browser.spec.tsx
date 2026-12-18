import { DialogProvider, Toaster } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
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

import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import type { StackServicesResource } from "../../../../../api/schemas/stackServicesResourceSchema.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import StackEnvironmentLayout from "./StackEnvironmentLayout.tsx";

const MACHINE = "00000000-0000-4000-8000-0000000000aa";
const OTHER_MACHINE = "00000000-0000-4000-8000-0000000000bb";

const STACK = {
  id: "00000000-0000-4000-8000-000000000001",
  projectId: 1,
  name: "shop",
  machineId: MACHINE,
  latestRevision: 3,
  environments: [
    {
      id: "00000000-0000-4000-8000-0000000000e1",
      env: "production",
      revision: 2,
      routes: [],
      members: [],
    },
  ],
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
} as unknown as StackResource;

/**
 * What the API answers, set by each case.
 */
const world: { services: StackServicesResource } = {
  services: { services: [], volumes: [] },
};

class FakeLinks extends LinkProvider {
  override client(): any {
    const answers: Record<string, () => unknown> = {
      listStacks: () => ({ items: [STACK] }),
      listMachines: () => ({
        items: [
          { id: MACHINE, slug: "desktop" },
          { id: OTHER_MACHINE, slug: "staging-box" },
        ],
      }),
      listStackServices: () => world.services,
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(async () => answers[name]?.(), { can: () => true }),
      },
    );
  }
}

/**
 * The routes the layout links its tabs to, as `DeployRouter` declares them:
 * the page, then one child per tab. The bodies are not under test here.
 */
class Routes {
  stack = $page({
    name: "projectStackEnvironment",
    path: "/:projectSlug/stacks/:stack/:env",
    children: () => [
      this.services,
      this.deploys,
      this.revisions,
      this.routes,
      this.variables,
      this.volumes,
      this.backups,
      this.settings,
    ],
    component: () => null,
  });
  services = $page({
    name: "stackServices",
    path: "/services",
    component: () => null,
  });
  deploys = $page({
    name: "stackDeploys",
    path: "/deploys",
    component: () => null,
  });
  revisions = $page({
    name: "stackRevisions",
    path: "/revisions",
    component: () => null,
  });
  routes = $page({
    name: "stackRoutes",
    path: "/routes",
    component: () => null,
  });
  variables = $page({
    name: "stackVariables",
    path: "/variables",
    component: () => null,
  });
  volumes = $page({
    name: "stackVolumes",
    path: "/volumes",
    component: () => null,
  });
  backups = $page({
    name: "stackBackups",
    path: "/backups",
    component: () => null,
  });
  settings = $page({
    name: "stackSettings",
    path: "/settings",
    component: () => null,
  });
}

/**
 * A stack environment's page (#Q4808): the plate an app's page has, naming
 * the pair, its revision, its machine and its services' state, with Deploy,
 * over a tab bar of links, one route per tab, Settings last.
 */
describe("StackEnvironmentLayout", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    window.history.replaceState({}, "", "/");
    await alepha?.stop();
    alepha = undefined;
    world.services = { services: [], volumes: [] };
  });

  const show = async (path: `/${string}`) => {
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
    } as never);
    await alepha.inject(ReactRouter).push(path);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <StackEnvironmentLayout />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("stack-environment-page");
  };

  it("names the pair, the revision it runs, its machine and Deploy in the plate", async ({
    expect,
  }) => {
    world.services = {
      services: [
        {
          name: "api",
          kind: "app",
          routes: [],
          state: "running",
          running: true,
        },
        { name: "cache", kind: "service", routes: [], state: "exited" },
      ],
      volumes: [],
    };
    await show("/acme/stacks/shop/production/services");

    expect(screen.getByRole("heading").textContent).toBe("shop / production");
    expect(screen.getByTestId("stack-environment-revision").textContent).toBe(
      "Runs revision 2",
    );
    await waitFor(() =>
      expect(screen.getByTestId("stack-environment-host").textContent).toBe(
        "desktop",
      ),
    );
    const services = await screen.findByTestId("stack-environment-services");
    expect(services.textContent).toBe("1 of 2 services running");
    expect(services.getAttribute("data-state")).toBe("degraded");
    expect(screen.getByTestId("stack-deploy").textContent).toContain("3");
  });

  it("draws each tab as a link to its own route, Settings last, the open one current", async ({
    expect,
  }) => {
    await show("/acme/stacks/shop/production/variables");

    const bar = screen.getByTestId("stack-tabs");
    const links = Array.from(bar.querySelectorAll("a"));
    expect(links.map((it) => it.textContent)).toEqual([
      "Services",
      "Deploys",
      "Revisions",
      "Routes",
      "Variables",
      "Volumes",
      "Backups",
      "Settings",
    ]);
    expect(links.map((it) => it.getAttribute("href"))).toEqual(
      [
        "services",
        "deploys",
        "revisions",
        "routes",
        "variables",
        "volumes",
        "backups",
        "settings",
      ].map((tab) => `/acme/stacks/shop/production/${tab}`),
    );
    // Opened on its URL, as a reload does: the tab is the route's.
    expect(
      links
        .filter((it) => it.getAttribute("aria-current") === "page")
        .map((it) => it.textContent),
    ).toEqual(["Variables"]);
  });

  it("names the environment's own machine when it overrides the stack's", async ({
    expect,
  }) => {
    const env = STACK.environments[0] as { machineId?: string };
    env.machineId = OTHER_MACHINE;
    try {
      await show("/acme/stacks/shop/production/services");
      await waitFor(() =>
        expect(screen.getByTestId("stack-environment-host").textContent).toBe(
          "staging-box",
        ),
      );
    } finally {
      delete env.machineId;
    }
  });

  it("says the services are stopped when the machine stopped them", async ({
    expect,
  }) => {
    world.services = {
      stopped: true,
      services: [{ name: "api", kind: "app", routes: [], state: "exited" }],
      volumes: [],
    };
    await show("/acme/stacks/shop/production/services");

    const services = await screen.findByTestId("stack-environment-services");
    expect(services.textContent).toBe("Stopped");
  });
});
