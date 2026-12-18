import { SidebarProvider, TooltipProvider } from "@alepha/ui";
import { cleanup, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { Settings2, Users } from "lucide-react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { I18n } from "../../services/I18n.ts";
import ProjectSettingsSidebar from "./ProjectSettingsSidebar.tsx";

class Routes {
  projectDashboard = $page({
    name: "projectDashboard",
    path: "/:projectSlug",
    component: () => null,
  });
}

describe("ProjectSettingsSidebar (#Q5603)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async (lang: "en" | "fr" = "en") => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);
    return alepha;
  };

  it("renders Back to project without a tile, separated from neutral-tiled section rows", async ({
    expect,
  }) => {
    const app = await boot("en");

    const { container } = render(
      <AlephaContext.Provider value={app}>
        <TooltipProvider>
          <SidebarProvider>
            <ProjectSettingsSidebar
              backHref="/acme/quests"
              sections={[
                {
                  key: "general",
                  label: "General",
                  icon: Settings2,
                  href: "/acme/settings",
                  active: true,
                },
                {
                  key: "members",
                  label: "Members",
                  icon: Users,
                  href: "/acme/settings/members",
                  active: false,
                },
              ]}
            />
          </SidebarProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    const groups = container.querySelectorAll('[data-slot="sidebar-group"]');
    expect(groups).toHaveLength(2);

    const back = screen.getByTestId("settings-back-to-project");
    expect(back.textContent).toBe("Back to project");
    expect(back.getAttribute("href")).toBe("/acme/quests");
    expect(back.querySelector('[data-slot="sidebar-nav-tile"]')).toBeNull();

    const general = screen.getByRole("link", { name: "General" });
    expect(general.getAttribute("href")).toBe("/acme/settings");
    expect(general.getAttribute("aria-current")).toBe("page");
    const generalTile = general.querySelector('[data-slot="sidebar-nav-tile"]');
    expect(generalTile?.getAttribute("data-tone")).toBe("neutral");
    expect(generalTile?.hasAttribute("data-active")).toBe(true);

    const members = screen.getByRole("link", { name: "Members" });
    expect(members.getAttribute("href")).toBe("/acme/settings/members");
    expect(members.getAttribute("aria-current")).toBeNull();
    const membersTile = members.querySelector('[data-slot="sidebar-nav-tile"]');
    expect(membersTile?.getAttribute("data-tone")).toBe("neutral");
    expect(membersTile?.hasAttribute("data-active")).toBe(false);
  });

  it("renders the French Back to project label", async ({ expect }) => {
    const app = await boot("fr");

    render(
      <AlephaContext.Provider value={app}>
        <TooltipProvider>
          <SidebarProvider>
            <ProjectSettingsSidebar backHref="/acme" sections={[]} />
          </SidebarProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    expect(screen.getByTestId("settings-back-to-project").textContent).toBe(
      "Retour au projet",
    );
  });
});
