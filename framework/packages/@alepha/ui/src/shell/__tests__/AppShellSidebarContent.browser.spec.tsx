import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { uiAtom } from "alepha/react/ui";
import { setupJsdomMocks } from "alepha/testing/react";
import { Cog, Gauge } from "lucide-react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { useSidebar } from "../../core/Sidebar.tsx";
import { AppShell, type AppShellProps } from "../AppShell.tsx";
import type { NavGroup, NavItem } from "../appShellNav.tsx";

const MobileCustomRow = () => {
  const { openMobile, setOpenMobile } = useSidebar();
  return (
    <>
      <span data-testid="mobile-sheet-state">
        {openMobile ? "open" : "closed"}
      </span>
      <button
        type="button"
        data-testid="custom-mobile-row"
        onClick={() => setOpenMobile(false)}
      >
        #general
      </button>
    </>
  );
};

describe("AppShell sidebarContent", () => {
  let alepha: Alepha | undefined;

  const setMobileViewport = (mobile: boolean) => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string) =>
        ({
          matches: mobile,
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }) as MediaQueryList,
    });
  };

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    setMobileViewport(false);
    await alepha?.stop();
    alepha = undefined;
  });

  const baseNav: NavGroup[] = [
    {
      label: "Project",
      items: [
        {
          label: "Dashboard",
          href: "/dashboard",
          icon: Gauge,
          active: true,
        },
      ],
    },
  ];

  const baseFooterNav: NavItem[] = [
    {
      label: "Settings",
      href: "/settings",
      icon: Cog,
    },
  ];

  const mount = async (
    props: Partial<AppShellProps> & { collapsed?: boolean } = {},
  ) => {
    const { collapsed = false, ...shellProps } = props;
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
        <AppShell
          brand={<div data-testid="shell-brand">Acme</div>}
          nav={baseNav}
          footerNav={baseFooterNav}
          sidebarFooter={<div data-testid="shell-footer">Footer</div>}
          {...shellProps}
        >
          <div data-testid="shell-main">Main</div>
        </AppShell>
      </AlephaContext.Provider>,
    );
  };

  it("replaces nav groups while preserving brand, footerNav and sidebarFooter", async ({
    expect,
  }) => {
    const { container } = await mount({
      sidebarContent: <div data-testid="custom-body">Rooms list</div>,
    });

    const content = container.querySelector('[data-slot="sidebar-content"]');
    expect(content).toBeTruthy();
    expect(screen.getByTestId("custom-body")).toBeTruthy();
    expect(content?.contains(screen.getByTestId("custom-body"))).toBe(true);
    expect(screen.queryByText("Dashboard")).toBeNull();
    expect(screen.getByTestId("shell-brand")).toBeTruthy();
    expect(screen.getByText("Settings")).toBeTruthy();
    expect(screen.getByTestId("shell-footer")).toBeTruthy();
  });

  it("renders nav groups unchanged when sidebarContent is omitted", async ({
    expect,
  }) => {
    await mount();

    expect(screen.getByText("Dashboard")).toBeTruthy();
    expect(screen.getByTestId("shell-brand")).toBeTruthy();
    expect(screen.getByText("Settings")).toBeTruthy();
    expect(screen.getByTestId("shell-footer")).toBeTruthy();
  });

  it("works across all variants and navStyles", async ({ expect }) => {
    const variants: Array<NonNullable<AppShellProps["variant"]>> = [
      "sidebar",
      "floating",
      "inset",
    ];
    const styles: Array<NonNullable<AppShellProps["navStyle"]>> = [
      "default",
      "tiles",
    ];

    for (const variant of variants) {
      for (const navStyle of styles) {
        const { container } = await mount({
          variant,
          navStyle,
          sidebarContent: (
            <div data-testid={`body-${variant}-${navStyle}`}>Custom</div>
          ),
        });
        expect(
          container.querySelector(`[data-nav-style="${navStyle}"]`),
        ).toBeTruthy();
        expect(screen.getByTestId(`body-${variant}-${navStyle}`)).toBeTruthy();
        expect(screen.queryByText("Dashboard")).toBeNull();
        cleanup();
        await alepha?.stop();
        alepha = undefined;
      }
    }
  });

  it("mounts inside the icon-collapsed sidebar container for group-data selectors", async ({
    expect,
  }) => {
    const { container } = await mount({
      collapsed: true,
      sidebarContent: (
        <div
          data-testid="collapsible-body"
          className="group-data-[collapsible=icon]:hidden"
        >
          Hidden when collapsed
        </div>
      ),
    });

    const sidebar = container.querySelector(
      '[data-slot="sidebar"][data-collapsible="icon"]',
    );
    expect(sidebar).toBeTruthy();
    const custom = screen.getByTestId("collapsible-body");
    expect(sidebar?.contains(custom)).toBe(true);
    expect(custom.className).toContain("group-data-[collapsible=icon]:hidden");
  });

  it("renders in the phone sheet and lets custom button rows close the sheet", async ({
    expect,
  }) => {
    setMobileViewport(true);
    await mount({
      sidebarContent: (<MobileCustomRow />) as ReactNode,
    });

    const trigger = screen.getByLabelText("Expand sidebar");
    fireEvent.click(trigger);

    const row = await screen.findByTestId("custom-mobile-row");
    expect(row).toBeTruthy();
    expect(screen.getByLabelText("Collapse sidebar")).toBeTruthy();
    expect(screen.getByTestId("mobile-sheet-state").textContent).toBe("open");
    expect(screen.queryByText("Dashboard")).toBeNull();

    fireEvent.click(row);
    expect(screen.getByLabelText("Expand sidebar")).toBeTruthy();
    expect(screen.queryByTestId("custom-mobile-row")).toBeNull();
  });
});
