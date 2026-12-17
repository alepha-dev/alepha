import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { AppInstanceResource } from "../../../../../api/schemas/appInstanceResourceSchema.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";
import { ShipI18n } from "../../../services/ShipI18n.ts";
import StatusBarApps from "./StatusBarApps.tsx";

class Routes {
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
}

const makeInstance = (
  overrides: Partial<AppInstanceResource>,
): AppInstanceResource => ({
  id: crypto.randomUUID(),
  projectId: 7,
  app: "web",
  env: "production",
  ephemeral: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-17T00:00:00.000Z",
  ...overrides,
});

describe("StatusBarApps", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (instances: AppInstanceResource[], enabled = true) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(ShipI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        slug: "acme",
        capabilities: enabled ? ["ship"] : [],
      }),
    );
    alepha.store.set(currentInstancesAtom, instances);

    return render(
      <AlephaContext.Provider value={alepha}>
        <StatusBarApps />
      </AlephaContext.Provider>,
    );
  };

  it("reports healthy vs silent non-ephemeral copies and lists them in the popover", async ({
    expect,
  }) => {
    const recent = new Date(Date.now() - 5 * 60_000).toISOString();
    const stale = new Date(Date.now() - 48 * 3_600_000).toISOString();

    await mount([
      makeInstance({
        app: "web",
        env: "production",
        version: "1.4.0",
        sigil: {
          id: crypto.randomUUID(),
          tokenPrefix: "lr_1",
          kinds: ["beacon"],
          createdAt: recent,
          lastSeenAt: recent,
        },
      }),
      makeInstance({
        app: "worker",
        env: "production",
        sigil: {
          id: crypto.randomUUID(),
          tokenPrefix: "lr_2",
          kinds: ["beacon"],
          createdAt: stale,
          lastSeenAt: stale,
        },
      }),
      makeInstance({
        app: "preview",
        env: "pr-12",
        ephemeral: true,
      }),
    ]);

    const trigger = screen.getByTestId("status-bar-apps");
    expect(trigger.textContent).toContain("1/2");

    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-apps-popover")).toBeTruthy();
    });
    expect(screen.getByTestId("status-bar-app-web-production")).toBeTruthy();
    expect(screen.getByTestId("status-bar-app-worker-production")).toBeTruthy();
    expect(screen.queryByTestId("status-bar-app-preview-pr-12")).toBeNull();
  });

  it("returns null when ship capability is disabled", async ({ expect }) => {
    await mount([makeInstance({ app: "web", env: "production" })], false);
    expect(screen.queryByTestId("status-bar-apps")).toBeNull();
  });
});
