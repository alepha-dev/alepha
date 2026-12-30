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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { StackEnvironmentResource } from "../../../../../api/schemas/stackEnvironmentResourceSchema.ts";
import type { StackResource } from "../../../../../api/schemas/stackResourceSchema.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import ProjectStacks from "./ProjectStacks.tsx";

const DESKTOP = "00000000-0000-4000-8000-0000000000aa";
const ATTIC = "00000000-0000-4000-8000-0000000000bb";

const aStack = (over: Partial<StackResource>): StackResource =>
  ({
    id: "00000000-0000-4000-8000-000000000001",
    projectId: 1,
    name: "shop",
    machineId: DESKTOP,
    environments: [],
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    ...over,
  }) as StackResource;

const anEnvironment = (
  env: string,
  over: Partial<StackEnvironmentResource> = {},
): StackEnvironmentResource =>
  ({
    id: `environment-${env}`,
    env,
    routes: [],
    members: [],
    ...over,
  }) as unknown as StackEnvironmentResource;

/**
 * What the API answers, and what was asked of it, in order.
 */
const world: {
  stacks: StackResource[];
  calls: Array<{ action: string; params: any; body?: unknown }>;
  fail?: Record<string, string>;
} = { stacks: [], calls: [] };

class FakeLinks extends LinkProvider {
  override client(): any {
    const answers: Record<string, (input: any) => unknown> = {
      listStacks: () => ({ items: world.stacks }),
      listMachines: () => ({
        items: [
          { id: DESKTOP, slug: "desktop" },
          { id: ATTIC, slug: "attic" },
        ],
      }),
      createStack: (input) => aStack({ id: "created", ...input.body }),
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(
            async (input: any) => {
              if (!name.startsWith("list")) {
                world.calls.push({
                  action: name,
                  params: input.params,
                  body: input.body,
                });
              }
              const refusal = world.fail?.[name];
              if (refusal) throw new Error(refusal);
              return answers[name]?.(input);
            },
            { can: () => true },
          ),
      },
    );
  }
}

class Pages {
  stackServices = $page({
    path: "/:projectSlug/stacks/:stack/:env/services",
    component: () => null,
  });
}

/**
 * The Stacks page (#Q6638): one row per environment of a stack, named after
 * the pair, opening its page from anywhere on it.
 */
describe("ProjectStacks", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    world.stacks = [];
    world.calls = [];
    world.fail = undefined;
  });

  const show = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(Pages);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <ProjectStacks />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByTestId("project-stacks");
  };

  const rowOf = async (label: string) =>
    (await screen.findByTestId(`stack-row-${label}`)).closest(
      "tr",
    ) as HTMLElement;

  const routed = () =>
    alepha!.store.get("alepha.react.router.state") as {
      name?: string;
      params?: Record<string, string>;
    };

  const menuOf = async (label: string) => {
    fireEvent.click(
      within(await rowOf(label)).getByRole("button", {
        name: "Open row actions",
      }),
    );
    return await screen.findByRole("menu");
  };

  const confirmDelete = async () => {
    const confirm = await screen.findByRole("alertdialog");
    const words = confirm.textContent ?? "";
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    return words;
  };

  it("lists one row per environment, named after the stack and the environment", async ({
    expect,
  }) => {
    world.stacks = [
      aStack({
        latestRevision: 4,
        environments: [
          anEnvironment("production", {
            revision: 3,
            serviceStates: [
              { name: "web", running: true },
              { name: "db", running: false },
            ],
            addresses: [
              { domain: "shop.example.app", service: "web" },
              { domain: "admin.example.app", service: "web" },
            ],
            lastDeploy: {
              id: "d1",
              revision: 4,
              status: "failed",
              createdAt: "2026-11-01T10:00:00.000Z",
            } as never,
          }),
          anEnvironment("staging", { revision: 4, machineId: ATTIC }),
        ],
      }),
    ];
    await show();

    const production = await rowOf("shop-production");
    expect(
      within(production)
        .getByRole("link", { name: "shop-production" })
        .getAttribute("href"),
    ).toBe("/acme/stacks/shop/production/services");
    expect(production.textContent).toContain("1/2");
    expect(production.textContent).toContain("1 behind");
    expect(production.textContent).toContain("shop.example.app");
    expect(production.textContent).toContain("+1");
    expect(production.textContent).toContain("desktop");
    expect(production.textContent).toContain("Failed");

    // Its own machine, no count while nothing reported it, nothing behind.
    const staging = await rowOf("shop-staging");
    expect(staging.textContent).toContain("attic");
    expect(staging.textContent).not.toContain("/");
    expect(staging.textContent).not.toContain("behind");
    expect(
      within(staging).getByRole("img", { name: "Not reported yet" }),
    ).toBeTruthy();
  });

  it("opens the stack from anywhere on its row, but not from its address", async ({
    expect,
  }) => {
    world.stacks = [
      aStack({
        environments: [
          anEnvironment("production", {
            addresses: [{ domain: "shop.example.app", service: "web" }],
          }),
        ],
      }),
    ];
    await show();
    const row = await rowOf("shop-production");
    const settled = () =>
      waitFor(() => expect(routed()?.name).toBe("stackServices"));

    const address = within(row).getByRole("link", { name: "shop.example.app" });
    expect(address.getAttribute("target")).toBe("_blank");
    fireEvent.click(address);
    await expect(settled()).rejects.toThrow();

    fireEvent.click(within(row).getByText("desktop"));
    await settled();
    expect(routed().params).toMatchObject({ stack: "shop", env: "production" });
  });

  it("creates a stack with its first environment, the machine being the stack's", async ({
    expect,
  }) => {
    await show();
    await screen.findByText("No stack yet");
    fireEvent.click(screen.getAllByRole("button", { name: "New stack" })[0]!);
    const dialog = await screen.findByTestId("stack-create-dialog");
    // The project's slug and production, ready to send.
    fireEvent.click(within(dialog).getByTestId("stack-create-submit"));

    await waitFor(() =>
      expect(world.calls.map(({ action, body }) => [action, body])).toEqual([
        ["createStack", { name: "acme" }],
        ["createStackEnvironment", { env: "production" }],
      ]),
    );
    await waitFor(() => expect(routed()?.name).toBe("stackServices"));
    expect(screen.queryByTestId("stack-create-dialog")).toBeNull();
  });

  it("adds the environment to a stack of that name, and refuses a name before writing anything", async ({
    expect,
  }) => {
    world.stacks = [
      aStack({ name: "acme", environments: [anEnvironment("production")] }),
    ];
    await show();
    await rowOf("acme-production");
    fireEvent.click(screen.getAllByRole("button", { name: "New stack" })[0]!);
    const dialog = await screen.findByTestId("stack-create-dialog");

    fireEvent.click(
      within(within(dialog).getByTestId("stack-create-name")).getByRole(
        "combobox",
      ),
    );
    fireEvent.click(await screen.findByRole("option", { name: "acme" }));
    const env = within(dialog)
      .getByTestId("stack-create-env")
      .querySelector("input") as HTMLInputElement;
    fireEvent.change(env, { target: { value: "not a name" } });
    fireEvent.click(within(dialog).getByTestId("stack-create-submit"));
    await screen.findByTestId("stack-create-error");
    expect(world.calls).toEqual([]);

    fireEvent.change(env, { target: { value: "staging" } });
    fireEvent.click(within(dialog).getByTestId("stack-create-submit"));
    await waitFor(() =>
      expect(world.calls.map(({ action, body }) => [action, body])).toEqual([
        ["createStackEnvironment", { env: "staging" }],
      ]),
    );
  });

  it("deletes the environment alone while another remains, and the stack with its last one", async ({
    expect,
  }) => {
    const production = anEnvironment("production");
    world.stacks = [
      aStack({ environments: [production, anEnvironment("staging")] }),
    ];
    await show();
    await menuOf("shop-staging");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(await confirmDelete()).not.toContain("revisions");
    await waitFor(() =>
      expect(world.calls.map((it) => it.action)).toEqual([
        "deleteStackEnvironment",
      ]),
    );
    expect(world.calls[0]?.params.environmentId).toBe("environment-staging");

    cleanup();
    await alepha?.stop();
    world.calls = [];
    world.stacks = [aStack({ environments: [production] })];
    await show();
    await menuOf("shop-production");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const words = await confirmDelete();
    expect(words).toContain("Delete shop-production?");
    expect(words).toContain("revisions");
    expect(words).toContain("keeps running");
    await waitFor(() =>
      expect(world.calls.map((it) => it.action)).toEqual([
        "deleteStackEnvironment",
        "deleteStack",
      ]),
    );
  });

  it("redeploys what runs, or names the newer revision that waits", async ({
    expect,
  }) => {
    world.stacks = [
      aStack({
        latestRevision: 4,
        environments: [
          anEnvironment("production", { revision: 3 }),
          anEnvironment("staging", { revision: 4 }),
        ],
      }),
    ];
    await show();
    await menuOf("shop-production");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Deploy revision 4" }),
    );
    await waitFor(() =>
      expect(world.calls).toMatchObject([
        { action: "deployStackEnvironment", body: { revision: 4 } },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await menuOf("shop-staging");
    expect(
      await screen.findByRole("menuitem", { name: "Redeploy" }),
    ).toBeTruthy();
  });

  it("keeps a stack with no environment under its bare name, to be given one or deleted", async ({
    expect,
  }) => {
    world.stacks = [aStack({})];
    await show();
    const row = await rowOf("shop");
    expect(within(row).queryByRole("link")).toBeNull();

    await menuOf("shop");
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Add environment", "Upload compose", "Delete"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await confirmDelete();
    await waitFor(() =>
      expect(world.calls.map((it) => it.action)).toEqual(["deleteStack"]),
    );
  });

  it("says a failed read, rather than that there is no stack", async ({
    expect,
  }) => {
    world.fail = { listStacks: "down" };
    await show();
    expect(
      await screen.findByText("The stacks could not be read"),
    ).toBeTruthy();
    expect(screen.queryByText("No stack yet")).toBeNull();
  });
});
