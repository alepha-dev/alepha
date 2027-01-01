import { act, fireEvent, render } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { uiAtom, type UiTheme, uiThemeListAtom } from "alepha/react/ui";
import { expectAccessible } from "alepha/testing/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { PlateLayout } from "../PlateLayout.tsx";
import type { PlateTab } from "../PlateTabBar.tsx";

/**
 * A full-width plate over a tab strip, lifted out of Lore's Release view so
 * Reports and an enrolled app's page can be the same shape (#1693).
 *
 * The two tab kinds are the point of the component. A tab that swaps a panel
 * inside one route is state; a tab that IS its own route has to be a link, or
 * middle-click, copy-link and the back button all stop working.
 */
class Routes {
  overview = $page({ name: "overview", path: "/o", component: () => null });
  details = $page({ name: "details", path: "/d", component: () => null });
}

describe("PlateLayout", () => {
  let select: (theme: string) => void;

  const mount = async (ui: ReactNode, themes?: UiTheme[]) => {
    const alepha = Alepha.create().with(AlephaLogger).with(AlephaReactRouter);
    alepha.inject(Routes);
    await alepha.start();
    if (themes) alepha.store.set(uiThemeListAtom, themes);
    select = (theme) =>
      alepha.store.set(uiAtom, { ...alepha.store.get(uiAtom), theme });
    return render(
      <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
    );
  };

  const stateTabs: PlateTab[] = [
    { key: "overview", label: "Overview" },
    { key: "contents", label: "Contents", count: 3 },
  ];

  const linkTabs: PlateTab[] = [
    { key: "overview", label: "Overview", href: "/o" },
    { key: "details", label: "Details", href: "/d" },
  ];

  it("renders the plate above the tabs and the body under both", async () => {
    const view = await mount(
      <PlateLayout
        plate={<h1>0.28.0</h1>}
        tabs={stateTabs}
        active="overview"
        tabsTestId="probe-tabs"
        tabsVariant="underline"
      >
        <p>body</p>
      </PlateLayout>,
    );

    expect(view.getByRole("heading", { name: "0.28.0" })).toBeTruthy();
    expect(view.getByText("body")).toBeTruthy();
    expect(view.getByTestId("probe-tabs")).toBeTruthy();
    // The rule that separates the tabs from the plate above them.
    expect(view.getByTestId("probe-tabs").className).toContain("border-t");
    // axe: a plate layout with tabs (#Q3338).
    await expectAccessible();
  });

  /**
   * Folder tiles by default since #Q3579: a page with views is a Plate, and
   * its tabs are the tiles DataTable used to draw.
   */
  it("draws folder tabs by default, underline only when asked", async () => {
    const folder = await mount(
      <PlateLayout tabs={stateTabs} active="overview" tabsTestId="probe-tabs">
        <p>body</p>
      </PlateLayout>,
    );
    expect(folder.getByTestId("probe-tabs").getAttribute("data-slot")).toBe(
      "plate-folder-tabs",
    );
    folder.unmount();

    const underline = await mount(
      <PlateLayout
        tabs={stateTabs}
        active="overview"
        tabsTestId="probe-tabs"
        tabsVariant="underline"
      >
        <p>body</p>
      </PlateLayout>,
    );
    expect(
      underline.getByTestId("probe-tabs").getAttribute("data-slot"),
    ).toBeNull();
  });

  /**
   * Folder tabs end on a thin strip in the active tile's fill, ruled at its
   * foot, and the body below it takes the page's fill, `bg-background`
   * (#Q4520), scrolling or not. The band takes the shell header's, `bg-card`
   * under a dense one (#Q6849), so the active tile is the only lit shape in it
   * (#Q6629), and draws no rule, or there would be two.
   */
  it("ends folder tabs on a ruled grey strip over a content body", async () => {
    // Whole class tokens: `border-border` contains `border-b` as text.
    const classes = (el: Element | null) => el!.className.split(/\s+/);

    const folder = await mount(
      <PlateLayout tabs={stateTabs} active="overview" tabsTestId="probe-tabs">
        <p>body</p>
      </PlateLayout>,
    );
    const band = folder
      .getByTestId("probe-tabs")
      .closest('[data-slot="plate-band"]');
    expect(classes(band)).not.toContain("border-b");
    expect(classes(band)).toContain("bg-background");
    expect(classes(band)).not.toContain("bg-card");
    expect(classes(band)).toContain(
      "[[data-slot=app-shell-topbar][data-dense]+main_&]:bg-card",
    );
    const strip = band!.querySelector('[data-slot="plate-tabs-strip"]');
    expect(classes(strip)).toEqual(
      expect.arrayContaining(["bg-muted", "border-b"]),
    );
    const body = classes(folder.getByText("body").parentElement);
    expect(body).toContain("bg-background");
    expect(body).not.toContain("bg-card");
    expect(body).not.toContain("bg-muted");
    expect(body).not.toContain("bg-linear-to-b");
    folder.unmount();

    const fixed = await mount(
      <PlateLayout
        tabs={stateTabs}
        active="overview"
        tabsTestId="probe-tabs"
        scroll={false}
      >
        <p>body</p>
      </PlateLayout>,
    );
    const fixedBody = classes(fixed.getByText("body").parentElement);
    expect(fixedBody).toContain("bg-background");
    expect(fixedBody).not.toContain("bg-card");
    fixed.unmount();

    const underline = await mount(
      <PlateLayout
        tabs={stateTabs}
        active="overview"
        tabsTestId="probe-tabs"
        tabsVariant="underline"
      >
        <p>body</p>
      </PlateLayout>,
    );
    expect(
      underline.container.querySelector('[data-slot="plate-tabs-strip"]'),
    ).toBeNull();
    expect(classes(underline.getByText("body").parentElement)).toContain(
      "bg-muted",
    );
  });

  it("draws pill tabs as one bar with the actions, on the slim header's surface", async () => {
    const picked: string[] = [];
    const view = await mount(
      <PlateLayout
        title="0.28.0"
        tabs={stateTabs}
        active="overview"
        onSelect={(key) => picked.push(key)}
        tabsTestId="probe-tabs"
        tabsVariant="pill"
        tabsActions={<button type="button">Publish</button>}
      >
        <p>body</p>
      </PlateLayout>,
    );

    const band = view.container.querySelector('[data-slot="plate-band"]')!;
    expect(band.getAttribute("data-tabs")).toBe("pill");
    expect(band.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["bg-card", "border-b"]),
    );
    expect(band.querySelector('[data-slot="plate-tabs-strip"]')).toBeNull();
    expect(band.contains(view.getByRole("button", { name: "Publish" }))).toBe(
      true,
    );
    // No band to name the page, so the heading is for a screen reader only.
    expect(
      view.getByRole("heading", { level: 1, name: "0.28.0" }).className,
    ).toBe("sr-only");

    // The same tab list as the folder's: a role, a selection, the arrow keys.
    const tab = view.getByRole("tab", { name: "Overview" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(view.getByRole("tab", { name: /Contents/ }));
    expect(picked).toEqual(["contents"]);
    await expectAccessible();
  });

  it("draws the tabs its theme asks for, unless the page says otherwise", async () => {
    const themes: UiTheme[] = [
      { id: "default", label: "Neutral", tabs: "pill" },
      { id: "forest", label: "Forest" },
      { id: "custom-1", label: "Mine", base: "default", tabs: "pill" },
    ];
    const view = await mount(
      <>
        <PlateLayout tabs={stateTabs} active="overview">
          <p>body</p>
        </PlateLayout>
        <PlateLayout tabs={stateTabs} active="overview" tabsVariant="underline">
          <p>other</p>
        </PlateLayout>
      </>,
      themes,
    );
    const looks = () =>
      [...view.container.querySelectorAll('[data-slot="plate-band"]')].map(
        (it) => it.getAttribute("data-tabs"),
      );

    expect(looks()).toEqual(["pill", "underline"]);
    act(() => select("forest"));
    expect(looks()).toEqual(["folder", "underline"]);
    act(() => select("custom-1"));
    expect(looks()).toEqual(["pill", "underline"]);
  });

  /**
   * jsdom has no layout, so this pins what the wrap is made of: the actions
   * go ABOVE the tiles, which have to stay on the strip they open into.
   */
  it("wraps the facts beside folder tabs onto a line above them", async () => {
    const view = await mount(
      <PlateLayout
        tabs={stateTabs}
        active="overview"
        tabsVariant="folder"
        tabsActions={<button type="button">Publish</button>}
      >
        <p>body</p>
      </PlateLayout>,
    );
    const actions = view.container.querySelector(
      '[data-slot="plate-tabs-actions"]',
    )!;
    expect(actions.className).not.toContain("shrink-0");
    expect(actions.parentElement!.className).toContain("flex-wrap-reverse");
    expect(
      view.container.querySelector('[data-slot="plate-band"]')!.className,
    ).toContain("@container/plate");
  });

  /**
   * `plate` has always been optional and had never been exercised, which is
   * how the tab bar's top rule came to be unconditional: with no plate it
   * drew a stray line immediately under the container's own top edge
   * (feedback #2095, found by Reports dropping a plate that only reprinted
   * its breadcrumb leaf).
   */
  it("drops the tab bar's top rule when there is no plate", async () => {
    const view = await mount(
      <PlateLayout
        tabs={stateTabs}
        active="overview"
        tabsTestId="probe-tabs"
        tabsVariant="underline"
      >
        <p>body</p>
      </PlateLayout>,
    );

    expect(view.getByTestId("probe-tabs").className).not.toContain("border-t");
    // The tabs themselves are unchanged: still there, still the right height.
    expect(view.getByRole("tab", { name: "Overview" })).toBeTruthy();
    expect(view.getByText("body")).toBeTruthy();
  });

  it("calls back with the tab key when a stateful tab is pressed", async () => {
    const picked: string[] = [];
    const view = await mount(
      <PlateLayout
        tabs={stateTabs}
        active="overview"
        onSelect={(key) => picked.push(key)}
      >
        <p>body</p>
      </PlateLayout>,
    );

    fireEvent.click(view.getByRole("tab", { name: /Contents/ }));

    expect(picked).toEqual(["contents"]);
  });

  it("marks the active stateful tab with aria-selected", async () => {
    const view = await mount(
      <PlateLayout tabs={stateTabs} active="contents">
        <p>body</p>
      </PlateLayout>,
    );

    expect(
      view.getByRole("tab", { name: /Contents/ }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      view.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected"),
    ).toBe("false");
  });

  /**
   * ⚠️ The regression this exists for. `role="tab"` on an anchor overrides the
   * implicit link role: it takes the tab out of `getByRole("link")`, which is
   * how Lore's sigil e2e reaches every one of an app's tabs, and it tells a
   * screen reader the control swaps a panel when it actually leaves the page.
   */
  it("keeps a routed tab a link, marked with aria-current", async () => {
    const view = await mount(
      <PlateLayout tabs={linkTabs} active="details" tabsTestId="probe-tabs">
        <p>body</p>
      </PlateLayout>,
    );

    const bar = view.getByTestId("probe-tabs");
    // A `<nav>` in the folder look, `role="navigation"` in the underline one.
    expect(view.getByRole("navigation")).toBe(bar);
    expect(view.getAllByRole("link").length).toBe(2);

    const active = view.getByRole("link", { name: "Details" });
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(active.getAttribute("href")).toBe("/d");
    expect(
      view.getByRole("link", { name: "Overview" }).getAttribute("aria-current"),
    ).toBeNull();
  });

  it("shows a count only once it has one", async () => {
    const view = await mount(
      <PlateLayout
        tabs={[
          { key: "a", label: "Resolved", count: 0 },
          { key: "b", label: "Pending" },
        ]}
        active="a"
      >
        <p>body</p>
      </PlateLayout>,
    );

    // A resolved zero IS shown - it is an answer. An unresolved count is not,
    // because a confident "0" while the collection is still loading is a lie.
    expect(view.getByRole("tab", { name: /Resolved/ }).textContent).toContain(
      "0",
    );
    expect(view.getByRole("tab", { name: /Pending/ }).textContent).toBe(
      "Pending",
    );
  });

  it("owns the body's scroll region, unless the body says otherwise", async () => {
    // Scoped to each render: `getByTestId` searches the whole document, and
    // the second mount below leaves the first one's tree in place.
    const scrolled = await mount(
      <PlateLayout tabs={stateTabs} active="overview">
        <p data-testid="body">body</p>
      </PlateLayout>,
    );
    expect(
      scrolled.container.querySelector('[data-testid="body"]')?.parentElement
        ?.className,
    ).toContain("overflow-y-auto");

    // A tab with a sticky toolbar or a reading measure scrolls itself, and
    // nesting a scroll region inside one gives it two.
    const bare = await mount(
      <PlateLayout tabs={stateTabs} active="overview" scroll={false}>
        <p data-testid="body">body</p>
      </PlateLayout>,
    );
    expect(
      bare.container.querySelector('[data-testid="body"]')?.parentElement
        ?.className,
    ).not.toContain("overflow-y-auto");
  });
});
