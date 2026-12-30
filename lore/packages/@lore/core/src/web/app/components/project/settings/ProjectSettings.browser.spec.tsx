import { cleanup, render, within } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { ProjectShellRegistry } from "../../../registries/ProjectShellRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import ProjectSettings from "./ProjectSettings.tsx";

class TestSettingsRouter {
  projectSettings = $page({
    name: "projectSettings",
    path: "/:projectSlug/settings",
  });

  projectSettingsBanner = $page({
    parent: this.projectSettings,
    name: "projectSettingsBanner",
    path: "/",
    component: () => <div data-testid="page-banner">Banner</div>,
  });

  projectSettingsCapabilities = $page({
    parent: this.projectSettings,
    name: "projectSettingsCapabilities",
    path: "/capabilities",
    component: () => <div data-testid="page-capabilities">Capabilities</div>,
  });

  projectSettingsMachines = $page({
    parent: this.projectSettings,
    name: "projectSettingsMachines",
    path: "/machines",
    component: () => <div data-testid="page-machines">Machines</div>,
  });

  projectSettingsAccounts = $page({
    parent: this.projectSettings,
    name: "projectSettingsAccounts",
    path: "/accounts",
    component: () => <div data-testid="page-accounts">Accounts</div>,
  });
}

describe("ProjectSettings", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mountAt = async (path: `/${string}`) => {
    alepha = Alepha.create()
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(ProjectShellRegistry)
      .with(TestSettingsRouter);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ slug: "acme", permissions: ["*"] }),
    );
    await alepha.inject(ReactRouter).push(path);
    return render(
      <AlephaContext.Provider value={alepha}>
        <ProjectSettings />
      </AlephaContext.Provider>,
    );
  };

  it("renders the tab bar when a settings section has multiple visible tabs", async ({
    expect,
  }) => {
    const { container } = await mountAt("/acme/settings");
    const view = within(container);

    expect(view.getByTestId("settings-tabs")).toBeTruthy();
    expect(
      container.querySelector('[data-slot="plate-band"][data-tabs="pill"]'),
    ).toBeTruthy();
    expect(view.getByTestId("settings-body")).toBeTruthy();
  });

  it("omits the tab bar on single-tab sections like Machines and Accounts (#Q5500)", async ({
    expect,
  }) => {
    for (const path of [
      "/acme/settings/machines",
      "/acme/settings/accounts",
    ] as const) {
      const { container } = await mountAt(path);
      const view = within(container);

      expect(view.queryByTestId("settings-tabs")).toBeNull();
      expect(
        container.querySelector('[data-slot="plate-band"][data-tabs="pill"]'),
      ).toBeNull();
      expect(view.getByTestId("settings-body").dataset.fullWidth).toBe("true");
      cleanup();
      await alepha?.stop();
      alepha = undefined;
    }
  });
});
