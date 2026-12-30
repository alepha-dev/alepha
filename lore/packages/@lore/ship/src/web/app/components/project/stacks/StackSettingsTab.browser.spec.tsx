import { DialogProvider, Toaster } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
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

import { ShipI18n } from "../../../services/ShipI18n.ts";
import StackSettingsTab from "./StackSettingsTab.tsx";

class FakeLinkProvider extends LinkProvider {
  sent: Array<[string, any]> = [];

  override client(): any {
    const write = (name: string) => async (args: any) => {
      this.sent.push([name, args.body]);
      return {};
    };
    return virtualClientFake({
      updateStack: write("updateStack"),
      updateStackEnvironment: write("updateStackEnvironment"),
      deleteStackEnvironment: write("deleteStackEnvironment"),
      deleteStack: write("deleteStack"),
    });
  }
}

class Routes {
  projectStacks = $page({
    name: "projectStacks",
    path: "/:projectSlug/stacks",
    component: () => null,
  });

  stackSettings = $page({
    name: "stackSettings",
    path: "/:projectSlug/stacks/:stack/:env/settings",
    component: () => null,
  });
}

/**
 * The Settings tab (#Q6643): the environment's base domain and machine, and
 * its removal, which is the list's.
 */
describe("StackSettingsTab", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    window.history.replaceState({}, "", "/");
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (
    options: {
      stackMachine?: string;
      machine?: string;
      permissions?: string[];
      others?: string[];
    } = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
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
      permissions: options.permissions ?? ["*"],
    } as never);
    await alepha
      .inject(ReactRouter)
      .push("/acme/stacks/shop/production/settings");
    const environment = {
      id: "e1",
      env: "production",
      machineId: options.machine,
      baseDomain: "shop.example.app",
      routes: [],
    };
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <StackSettingsTab
            target={{ projectId: 1, stackId: "s1", environmentId: "e1" }}
            stack={
              {
                id: "s1",
                name: "shop",
                machineId: options.stackMachine,
                environments: [
                  environment,
                  ...(options.others ?? []).map((env) => ({ id: env, env })),
                ],
              } as never
            }
            environment={environment as never}
            machines={[
              { id: "m1", slug: "vps-1" },
              { id: "m2", slug: "vps-2", label: "Paris" },
            ]}
            projectSlug="acme"
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    return alepha.inject(LinkProvider) as FakeLinkProvider;
  };

  const select = () => screen.getByRole("combobox", { name: "Deploys to" });
  const pick = async (name: string) => {
    fireEvent.click(select());
    fireEvent.click(await screen.findByRole("option", { name }));
  };

  it("carries the anchors the outline lists", async ({ expect }) => {
    await show();
    for (const id of ["general", "host", "danger"]) {
      expect(document.getElementById(id)).not.toBeNull();
    }
  });

  it("writes the environment's own machine, never the stack's default", async ({
    expect,
  }) => {
    const server = await show({ stackMachine: "m1" });
    expect(select().textContent).toContain("Default (vps-1)");
    await pick("vps-2 (Paris)");
    await waitFor(() =>
      expect(server.sent).toEqual([
        ["updateStackEnvironment", { machineId: "m2" }],
      ]),
    );
  });

  it("clears it back to nothing when the stack has no default", async ({
    expect,
  }) => {
    const server = await show({ machine: "m1" });
    await pick("None");
    await waitFor(() =>
      expect(server.sent).toEqual([
        ["updateStackEnvironment", { machineId: null }],
      ]),
    );
  });

  it("saves the base domain once it changes, empty clearing it", async ({
    expect,
  }) => {
    const server = await show();
    const save = screen.getByTestId("stack-settings-domain-save");
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("textbox", { name: "Base domain" }), {
      target: { value: "" },
    });
    await waitFor(() => expect(save).toHaveProperty("disabled", false));
    fireEvent.click(save);
    await waitFor(() =>
      expect(server.sent).toEqual([
        ["updateStackEnvironment", { baseDomain: null }],
      ]),
    );
  });

  it("deletes the environment alone while another remains, and goes back to the list", async ({
    expect,
  }) => {
    const server = await show({ others: ["staging"] });
    fireEvent.click(screen.getByTestId("stack-environment-delete"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Delete shop-production?");
    expect(dialog.textContent).not.toContain("revisions go too");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(window.location.pathname).toBe("/acme/stacks"));
    expect(server.sent.map(([name]) => name)).toEqual([
      "deleteStackEnvironment",
    ]);
  });

  it("shows who may not deploy the values, disabled", async ({ expect }) => {
    await show({ machine: "m1", permissions: ["app:read"] });
    expect(select().textContent).toContain("vps-1");
    for (const control of [
      select(),
      screen.getByRole("textbox", { name: "Base domain" }),
      screen.getByTestId("stack-environment-delete"),
    ]) {
      expect(
        control.hasAttribute("disabled") ||
          control.getAttribute("aria-disabled") === "true",
      ).toBe(true);
    }
  });
});
