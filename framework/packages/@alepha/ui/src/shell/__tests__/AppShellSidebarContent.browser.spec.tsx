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

  it("animates sidebar body horizontally on sidebarContentKey changes without animating on mount, navAnimate=false, or collapsed (#Q5619)", async ({
    expect,
  }) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();

    const makeTree = (props: Partial<AppShellProps>) => (
      <AlephaContext.Provider value={alepha!}>
        <AppShell
          brand={<div data-testid="shell-brand">Acme</div>}
          nav={baseNav}
          footerNav={baseFooterNav}
          {...props}
        >
          <div data-testid="shell-main">Main</div>
        </AppShell>
      </AlephaContext.Provider>
    );

    const view = render(
      makeTree({
        sidebarContentKey: "1:project",
        sidebarTransitionDirection: undefined,
      }),
    );

    // Initial mount never animates.
    const initialBody = view.container.querySelector(
      '[data-slot="sidebar-content-body"]',
    )!;
    expect(initialBody).toBeTruthy();
    expect(initialBody.getAttribute("data-sidebar-transition")).toBeNull();
    expect(
      view.container.querySelector('[data-slot="sidebar-content"]')?.className,
    ).toContain("overflow-x-hidden");

    // Forward mode switch sets data-sidebar-transition="forward".
    view.rerender(
      makeTree({
        sidebarContentKey: "1:chat",
        sidebarTransitionDirection: "forward",
        sidebarContent: <div data-testid="chat-body">Chat rooms</div>,
      }),
    );
    const chatBody = view.container.querySelector(
      '[data-slot="sidebar-content-body"]',
    )!;
    expect(chatBody.getAttribute("data-sidebar-transition")).toBe("forward");
    expect(screen.getByTestId("chat-body")).toBeTruthy();

    // Intra-mode update (same sidebarContentKey) keeps the same DOM node
    // mounted instead of re-triggering a mount animation.
    view.rerender(
      makeTree({
        sidebarContentKey: "1:chat",
        sidebarTransitionDirection: "forward",
        sidebarContent: <div data-testid="chat-body">Chat room 2</div>,
      }),
    );
    expect(
      view.container.querySelector('[data-slot="sidebar-content-body"]'),
    ).toBe(chatBody);
    expect(screen.getByTestId("chat-body").textContent).toBe("Chat room 2");

    // Backward mode switch sets data-sidebar-transition="backward".
    view.rerender(
      makeTree({
        sidebarContentKey: "1:project",
        sidebarTransitionDirection: "backward",
      }),
    );
    const backBody = view.container.querySelector(
      '[data-slot="sidebar-content-body"]',
    )!;
    expect(backBody.getAttribute("data-sidebar-transition")).toBe("backward");

    // Project switch passes direction=undefined -> no animation.
    view.rerender(
      makeTree({
        sidebarContentKey: "2:project",
        sidebarTransitionDirection: undefined,
      }),
    );
    const switchedProjectBody = view.container.querySelector(
      '[data-slot="sidebar-content-body"]',
    )!;
    expect(
      switchedProjectBody.getAttribute("data-sidebar-transition"),
    ).toBeNull();

    // navAnimate={false} suppresses transitions.
    view.rerender(
      makeTree({
        navAnimate: false,
        sidebarContentKey: "2:chat",
        sidebarTransitionDirection: "forward",
        sidebarContent: <div data-testid="chat-body-2">Chat rooms 2</div>,
      }),
    );
    expect(
      view.container
        .querySelector('[data-slot="sidebar-content-body"]')
        ?.getAttribute("data-sidebar-transition"),
    ).toBeNull();

    // Collapsed sidebar suppresses transitions.
    alepha.store.set(uiAtom, {
      ...uiAtom.options.default!,
      sidebar: { collapsed: true },
    });
    view.rerender(
      makeTree({
        navAnimate: true,
        sidebarContentKey: "2:agents",
        sidebarTransitionDirection: "forward",
        sidebarContent: <div data-testid="agents-body">Agents</div>,
      }),
    );
    expect(
      view.container
        .querySelector('[data-slot="sidebar-content-body"]')
        ?.getAttribute("data-sidebar-transition"),
    ).toBeNull();

    // Mobile sheet still animates even when desktop `collapsed` is persisted true.
    setMobileViewport(true);
    view.rerender(
      makeTree({
        navAnimate: true,
        sidebarContentKey: "2:settings",
        sidebarTransitionDirection: "forward",
        sidebarContent: <div data-testid="settings-body">Settings</div>,
      }),
    );
    fireEvent.click(screen.getByLabelText("Expand sidebar"));
    const mobileBody = document.querySelector(
      '[data-slot="sidebar-content-body"]',
    );
    expect(mobileBody?.getAttribute("data-sidebar-transition")).toBe("forward");
  });
});
