import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { uiAtom } from "alepha/react/ui";
import { setupJsdomMocks } from "alepha/testing/react";
import { Layers } from "lucide-react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  SIDEBAR_RESIZE_DEFAULT_WIDTH,
  SIDEBAR_RESIZE_MAX_WIDTH,
} from "../../core/SidebarResizer.tsx";
import { AppShell } from "../AppShell.tsx";
import type { NavGroup } from "../appShellNav.tsx";

/**
 * `AppShell`'s `sidebarResize` (#Q5882): the desktop sidebar's edge is
 * dragged to set its width, folds it to the icon rail below the minimum,
 * and unfolds it when the rail is dragged back out. The topbar's collapse
 * button gives way to it on desktop.
 */
describe("AppShell resizable sidebar", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const nav: NavGroup[] = [
    { items: [{ label: "Epics", href: "/epics", icon: Layers }] },
  ];

  const mount = async (
    sidebarResize = true,
    sidebar?: { collapsed: boolean; width?: number },
  ) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    if (sidebar) {
      alepha.store.set(uiAtom, { ...uiAtom.options.default!, sidebar });
    }
    render(
      <AlephaContext.Provider value={alepha}>
        <AppShell nav={nav} sidebarResize={sidebarResize}>
          <div />
        </AppShell>
      </AlephaContext.Provider>,
    );
    return alepha;
  };

  const handle = () => {
    const element = screen.getByRole("separator", { name: "Resize sidebar" });
    // jsdom has no pointer capture.
    element.setPointerCapture = () => {};
    element.releasePointerCapture = () => {};
    return element;
  };
  const wrapper = () =>
    document.querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
  const sidebarState = () =>
    document.querySelector('[data-slot="sidebar"]')!.getAttribute("data-state");
  const kept = () => alepha!.store.get(uiAtom)?.sidebar;
  const drag = (from: number, to: number, release = true) => {
    const element = handle();
    act(() => {
      fireEvent.pointerDown(element, { clientX: from, pointerId: 1 });
      fireEvent.pointerMove(element, { clientX: to, pointerId: 1 });
    });
    if (release) {
      act(() => {
        fireEvent.pointerUp(element, { clientX: to, pointerId: 1 });
      });
    }
  };

  it("keeps the collapse button and no handle when the mode is off", async () => {
    await mount(false);
    expect(screen.queryByRole("separator", { name: "Resize sidebar" })).toBe(
      null,
    );
    expect(
      screen.getByRole("button", { name: "Collapse sidebar" }).closest("div")!
        .className,
    ).not.toContain("md:hidden");
  });

  it("hides the topbar's collapse button on desktop, and starts at the default width", async () => {
    await mount();
    expect(
      screen.getByRole("button", { name: "Collapse sidebar" }).closest("div")!
        .className,
    ).toContain("md:hidden");
    expect(handle().getAttribute("aria-valuenow")).toBe(
      String(SIDEBAR_RESIZE_DEFAULT_WIDTH),
    );
    expect(wrapper().style.getPropertyValue("--sidebar-width")).toBe(
      `var(--alepha-sidebar-width, ${SIDEBAR_RESIZE_DEFAULT_WIDTH}px)`,
    );
  });

  it("follows a drag, then keeps the width, clamped to the maximum", async () => {
    await mount();
    drag(256, 320, false);
    expect(wrapper().style.getPropertyValue("--sidebar-width")).toBe("320px");
    expect(wrapper().hasAttribute("data-sidebar-resizing")).toBe(true);
    act(() => {
      fireEvent.pointerUp(handle(), { clientX: 320, pointerId: 1 });
    });
    expect(wrapper().hasAttribute("data-sidebar-resizing")).toBe(false);
    expect(kept()).toEqual({ collapsed: false, width: 320 });
    expect(wrapper().style.getPropertyValue("--sidebar-width")).toBe("320px");
    expect(
      document.documentElement.style.getPropertyValue("--alepha-sidebar-width"),
    ).toBe("320px");

    drag(320, 2000);
    expect(kept()?.width).toBe(SIDEBAR_RESIZE_MAX_WIDTH);
  });

  it("folds to the icon rail below the minimum, keeping its width, and unfolds when the rail is dragged back out", async () => {
    await mount();
    drag(256, 300);
    drag(300, 100, false);
    // Folded under the pointer already.
    expect(sidebarState()).toBe("collapsed");
    act(() => {
      fireEvent.pointerUp(handle(), { clientX: 100, pointerId: 1 });
    });
    expect(kept()).toEqual({ collapsed: true, width: 300 });
    expect(handle().getAttribute("aria-valuenow")).toBe("48");

    // A short drag off the rail stays folded.
    drag(48, 120);
    expect(kept()?.collapsed).toBe(true);

    // Past the fold point it opens, at the width it had.
    drag(48, 220, false);
    expect(sidebarState()).toBe("expanded");
    expect(wrapper().style.getPropertyValue("--sidebar-width")).toBe("300px");
    act(() => {
      fireEvent.pointerUp(handle(), { clientX: 220, pointerId: 1 });
    });
    expect(kept()).toEqual({ collapsed: false, width: 300 });
  });

  it("draws a kept width within its own bounds, and keeps nothing on a click that moved nothing", async () => {
    await mount(true, { collapsed: false, width: 2000 });
    expect(wrapper().style.getPropertyValue("--sidebar-width")).toBe(
      `${SIDEBAR_RESIZE_MAX_WIDTH}px`,
    );
    cleanup();
    await alepha?.stop();
    await mount();
    const element = handle();
    act(() => {
      fireEvent.pointerDown(element, { clientX: 256, pointerId: 1 });
      fireEvent.pointerUp(element, { clientX: 256, pointerId: 1 });
    });
    expect(kept()?.width).toBeUndefined();
  });

  it("steps with the arrow keys, folding and unfolding at the same bounds, and still toggles on Ctrl+B", async () => {
    await mount(true, { collapsed: false, width: 200 });
    // Each key reads the width the last one kept: let the store's change
    // render before the next.
    const press = async (key: string) => {
      await act(async () => {
        fireEvent.keyDown(handle(), { key });
      });
    };
    await press("ArrowRight");
    expect(kept()).toEqual({ collapsed: false, width: 216 });
    await press("ArrowLeft");
    await press("ArrowLeft");
    expect(kept()).toEqual({ collapsed: true, width: 200 });
    await press("ArrowRight");
    expect(kept()).toEqual({ collapsed: false, width: 200 });

    fireEvent.keyDown(document.body, { key: "b", ctrlKey: true });
    expect(kept()?.collapsed).toBe(true);
  });
});
