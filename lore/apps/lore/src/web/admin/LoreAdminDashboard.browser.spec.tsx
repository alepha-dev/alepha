import { ChatI18n } from "@lore/chat/web";
import { virtualClientFake } from "@lore/core/testing";
import { I18n } from "@lore/core/web";
import { PlanRequirementsI18n } from "@lore/plan-requirements/web";
import { PlanI18n } from "@lore/plan/web";
import { PromptsI18n } from "@lore/prompts/web";
import { RememberI18n } from "@lore/remember/web";
import { ShipI18n } from "@lore/ship/web";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import { AdminConnectedOverviewTile } from "./AdminConnectedOverviewTile.tsx";
import { AdminFailedAuditsOverviewTile } from "./AdminFailedAuditsOverviewTile.tsx";
import { AdminProjectsTile } from "./AdminProjectsTile.tsx";
import { AdminUsersOverviewTile } from "./AdminUsersOverviewTile.tsx";

class FakeAdminLinkProvider extends LinkProvider {
  public overviewCalls = 0;

  override client(): any {
    return virtualClientFake({
      getAdminOverviewStats: async () => {
        this.overviewCalls += 1;
        return {
          projects: { total: 12, current: 3, previous: 1 },
          users: {
            total: 48,
            connected: 9,
            signups: { current: 5, previous: 2 },
          },
          failedAudits: { current: 4, previous: 2 },
        };
      },
    });
  }
}

describe("LoreAdminDashboard overview tiles", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("loads all four dashboard tiles from a single getAdminOverviewStats call (#Q4966)", async ({
    expect,
  }) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeAdminLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(PlanI18n);
    alepha.inject(RememberI18n);
    alepha.inject(ShipI18n);
    alepha.inject(PlanRequirementsI18n);
    alepha.inject(ChatI18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const provider = alepha.inject(FakeAdminLinkProvider);

    render(
      <AlephaContext.Provider value={alepha}>
        <div>
          <AdminProjectsTile id="lore-projects" />
          <AdminUsersOverviewTile id="users" />
          <AdminConnectedOverviewTile id="connected" />
          <AdminFailedAuditsOverviewTile id="failed-audits" />
        </div>
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByText("12")).toBeTruthy();
      expect(screen.getByText("48")).toBeTruthy();
      expect(screen.getByText("9")).toBeTruthy();
      expect(screen.getByText("4")).toBeTruthy();
    });

    expect(provider.overviewCalls).toBe(1);
  });
});
