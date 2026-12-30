import { DialogProvider, Toaster } from "@alepha/ui";
import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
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

const aStack = () =>
  ({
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
  }) as unknown as StackResource;

const NOTHING_RUNS: StackServicesResource = { services: [], volumes: [] };

/**
 * What the API answers, set by each case.
 */
const world: {
  stacks: StackResource[];
  services: StackServicesResource;
  variables: string[];
  deployments: Array<Record<string, unknown>>;
  deployed: unknown[];
  readOnly: boolean;
} = {
  stacks: [],
  services: NOTHING_RUNS,
  variables: [],
  deployments: [],
  deployed: [],
  readOnly: false,
};

class FakeLinks extends LinkProvider {
  override client(): any {
    const answers: Record<string, (input: any) => unknown> = {
      listStacks: () => ({ items: world.stacks }),
      listMachines: () => ({
        items: [
          { id: MACHINE, slug: "desktop" },
          { id: OTHER_MACHINE, slug: "staging-box" },
        ],
      }),
      listStackServices: () => world.services,
      listStackVariables: () => ({
        items: world.variables.map((key) => ({ key })),
      }),
      listStackDeployments: () => ({ items: world.deployments }),
      deployStackEnvironment: (input) => {
        world.deployed.push(input.body);
        world.deployments = [
          { id: "d1", status: "running", step: "downloading", revision: 3 },
        ];
        return world.deployments[0];
      },
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(async (input: unknown) => answers[name]?.(input), {
            can: () => true,
          }),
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
    world.stacks = [];
    world.services = NOTHING_RUNS;
    world.variables = [];
    world.deployments = [];
    world.deployed = [];
    world.readOnly = false;
  });

  const show = async (path: `/${string}`) => {
    if (world.stacks.length === 0) world.stacks = [aStack()];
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
      ...(world.readOnly ? { permissions: ["app:read"] } : {}),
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

    expect(screen.getByRole("heading").textContent).toBe("shop-production");
    expect(screen.getByTestId("stack-environment-revision").textContent).toBe(
      "Revision 2",
    );
    await waitFor(() =>
      expect(screen.getByTestId("stack-environment-host").textContent).toBe(
        "desktop",
      ),
    );
    const services = await screen.findByTestId("stack-environment-services");
    expect(services.textContent).toBe("1 of 2 running");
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
    const stack = aStack();
    stack.environments[0]!.machineId = OTHER_MACHINE;
    world.stacks = [stack];
    await show("/acme/stacks/shop/production/services");
    await waitFor(() =>
      expect(screen.getByTestId("stack-environment-host").textContent).toBe(
        "staging-box",
      ),
    );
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

  it("switches to another stack of the project on the open tab, and offers nothing with one alone", async ({
    expect,
  }) => {
    const other = aStack();
    other.id = "00000000-0000-4000-8000-000000000002";
    other.name = "registry";
    other.environments[0]!.id = "00000000-0000-4000-8000-0000000000e2";
    world.stacks = [aStack(), other];
    await show("/acme/stacks/shop/production/variables");

    fireEvent.click(screen.getByTestId("stack-switcher"));
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((it) => it.textContent)).toEqual([
      "shop-production",
      "registry-production",
    ]);
    expect(items[1]!.getAttribute("href")).toBe(
      "/acme/stacks/registry/production/variables",
    );

    cleanup();
    await alepha?.stop();
    world.stacks = [aStack()];
    await show("/acme/stacks/shop/production/variables");
    expect(screen.queryByTestId("stack-switcher")).toBeNull();
  });

  it("counts the services and the variables on their tabs, once read", async ({
    expect,
  }) => {
    world.services = {
      services: [{ name: "api", kind: "app", routes: [] }],
      volumes: [],
    };
    world.variables = ["DB_PASSWORD", "TOKEN"];
    await show("/acme/stacks/shop/production/services");
    await waitFor(() => {
      const labels = Array.from(
        screen.getByTestId("stack-tabs").querySelectorAll("a"),
      ).map((it) => it.textContent);
      expect(labels).toContain("Services1");
      expect(labels).toContain("Variables2");
    });
  });

  /**
   * What the Deploy button says before it is pressed, one case per state.
   */
  describe("its Deploy button", () => {
    const deployButton = () =>
      screen.queryByTestId("stack-deploy") as HTMLButtonElement | null;
    const open = () => show("/acme/stacks/shop/production/services");

    it("is not there before the first revision, only Upload compose", async ({
      expect,
    }) => {
      const stack = aStack();
      delete (stack as { latestRevision?: number }).latestRevision;
      delete (stack.environments[0] as { revision?: number }).revision;
      world.stacks = [stack];
      await open();
      expect(deployButton()).toBeNull();
      fireEvent.click(screen.getByTestId("stack-upload"));
      expect(await screen.findByTestId("stack-revision-dialog")).toBeTruthy();
    });

    it("waits for a machine, and leads to where one is chosen", async ({
      expect,
    }) => {
      const stack = aStack();
      delete (stack as { machineId?: string }).machineId;
      world.stacks = [stack];
      await open();
      expect(deployButton()?.disabled).toBe(true);
      const why = screen.getByTestId("stack-deploy-blocked");
      expect(why.textContent).toBe("No machine");
      expect(why.getAttribute("href")).toBe(
        "/acme/stacks/shop/production/settings",
      );
    });

    it("waits for a variable the newest revision requires, and leads to it", async ({
      expect,
    }) => {
      world.services = {
        services: [],
        volumes: [],
        newestVariables: [
          { name: "DB_PASSWORD", required: true, services: ["db"] },
          { name: "TOKEN", required: true, services: ["api"] },
          { name: "LEVEL", required: false, services: ["api"] },
        ],
      };
      world.variables = ["DB_PASSWORD"];
      await open();
      const why = await screen.findByTestId("stack-deploy-blocked");
      expect(why.textContent).toBe("TOKEN is not set");
      expect(why.getAttribute("href")).toBe(
        "/acme/stacks/shop/production/variables?variable=TOKEN",
      );
      expect(deployButton()?.disabled).toBe(true);
    });

    it("sends the revision that waits, follows it, and is right once it ends", async ({
      expect,
    }) => {
      await open();
      const dateTime = alepha!.inject(DateTimeProvider);
      dateTime.pause();
      expect(deployButton()?.textContent).toBe("Deploy revision 3");
      fireEvent.click(deployButton()!);

      const step = await screen.findByTestId("stack-deploy-step");
      expect(step.textContent).toBe("Downloading");
      expect(world.deployed).toEqual([{ revision: 3 }]);
      expect(deployButton()?.disabled).toBe(true);

      const stack = aStack();
      stack.environments[0]!.revision = 3;
      world.stacks = [stack];
      world.deployments = [{ id: "d1", status: "succeeded", revision: 3 }];
      await act(() => dateTime.travel([3, "seconds"]));
      await waitFor(() => expect(deployButton()?.textContent).toBe("Redeploy"));
      expect(screen.queryByTestId("stack-deploy-step")).toBeNull();
      expect(screen.getByTestId("stack-environment-revision").textContent).toBe(
        "Revision 3",
      );
    });

    it("sends the running revision again when none is newer", async ({
      expect,
    }) => {
      const stack = aStack();
      stack.environments[0]!.revision = 3;
      world.stacks = [stack];
      await open();
      expect(deployButton()?.textContent).toBe("Redeploy");
      fireEvent.click(deployButton()!);
      await waitFor(() => expect(world.deployed).toEqual([{ revision: 3 }]));
    });

    it("shows a reader the step, and none of the verbs", async ({ expect }) => {
      world.readOnly = true;
      world.deployments = [{ id: "d1", status: "queued", revision: 3 }];
      await open();
      expect((await screen.findByTestId("stack-deploy-step")).textContent).toBe(
        "Queued",
      );
      expect(deployButton()).toBeNull();
      expect(screen.queryByTestId("stack-upload")).toBeNull();
    });
  });
});
