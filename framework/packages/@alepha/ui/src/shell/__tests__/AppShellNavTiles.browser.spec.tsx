import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { uiAtom } from "alepha/react/ui";
import { setupJsdomMocks } from "alepha/testing/react";
import { Bug, Cog, Gauge, Grid3x2 } from "lucide-react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppShell } from "../AppShell.tsx";
import type { NavGroup, NavItem } from "../appShellNav.tsx";

describe("AppShell navStyle tiles and footerNav", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    nav: NavGroup[],
    footerNav: NavItem[] = [],
    collapsed = false,
  ) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    if (collapsed) {
      alepha.store.set(uiAtom, {
        ...uiAtom.options.default!,
        sidebar: { collapsed: true },
      });
    }
    return render(
      <AlephaContext.Provider value={alepha}>
        <AppShell navStyle="tiles" nav={nav} footerNav={footerNav}>
          <div />
        </AppShell>
      </AlephaContext.Provider>,
    );
  };

  it("renders tinted icon tiles and semantic badges in tiles mode", async ({
    expect,
  }) => {
    const { container } = await mount([
      {
        items: [
          {
            label: "Dashboard",
            href: "/dashboard",
            icon: Gauge,
            tone: "primary",
            active: true,
          },
          {
            label: "Quests",
            href: "/quests",
            icon: Grid3x2,
            tone: "indigo",
            badge: 10,
            badgeTone: "neutral",
          },
          {
            label: "Errors",
            href: "/errors",
            icon: Bug,
            tone: "danger",
            badge: 6,
            badgeTone: "danger",
          },
        ],
      },
    ]);

    expect(container.querySelector('[data-nav-style="tiles"]')).toBeTruthy();

    const tiles = container.querySelectorAll('[data-slot="sidebar-nav-tile"]');
    expect(tiles).toHaveLength(3);
    expect(tiles[0]?.getAttribute("data-tone")).toBe("primary");
    expect(tiles[0]?.hasAttribute("data-active")).toBe(true);
    expect(tiles[1]?.getAttribute("data-tone")).toBe("indigo");
    expect(tiles[1]?.hasAttribute("data-active")).toBe(false);
    expect(tiles[2]?.getAttribute("data-tone")).toBe("danger");

    const badges = container.querySelectorAll(
      '[data-slot="sidebar-menu-badge"]',
    );
    expect(badges).toHaveLength(2);
    expect(badges[0]?.getAttribute("data-badge-tone")).toBe("neutral");
    expect(badges[1]?.getAttribute("data-badge-tone")).toBe("danger");
  });

  it("renders footerNav in the sticky sidebar footer and opens on active child", async ({
    expect,
  }) => {
    const { container } = await mount(
      [
        {
          items: [
            {
              label: "Dashboard",
              href: "/dashboard",
              icon: Gauge,
              tone: "primary",
            },
          ],
        },
      ],
      [
        {
          label: "Settings",
          icon: Cog,
          tone: "neutral",
          children: [
            { label: "General", href: "/settings/general", active: true },
            { label: "Members", href: "/settings/members" },
          ],
        },
      ],
    );

    const footer = container.querySelector('[data-slot="sidebar-footer"]');
    expect(footer).toBeTruthy();
    const settingsBtn = screen.getByText("Settings").closest("button")!;
    expect(footer?.contains(settingsBtn)).toBe(true);
    expect(settingsBtn.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(settingsBtn);
    expect(settingsBtn.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps icon tiles and badge dots on collapsed icon rail including footerNav (#Q5513)", async ({
    expect,
  }) => {
    const { container } = await mount(
      [
        {
          items: [
            {
              label: "Errors",
              href: "/errors",
              icon: Bug,
              tone: "danger",
              badge: 6,
              badgeTone: "danger",
            },
          ],
        },
      ],
      [
        {
          label: "Settings",
          icon: Cog,
          tone: "neutral",
          children: [{ label: "General", href: "/settings/general" }],
        },
      ],
      true,
    );

    expect(
      container.querySelector('[data-slot="sidebar"][data-collapsible="icon"]'),
    ).toBeTruthy();
    const tiles = container.querySelectorAll('[data-slot="sidebar-nav-tile"]');
    expect(tiles).toHaveLength(2);
    const dot = container.querySelector('[data-slot="sidebar-nav-dot"]');
    expect(dot?.getAttribute("data-badge-tone")).toBe("danger");
  });
});
