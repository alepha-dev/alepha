import { cleanup, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { expectAccessible, setupJsdomMocks } from "alepha/testing/react";
import { Flag } from "lucide-react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppShell, type AppShellProps } from "../AppShell.tsx";

describe("AppShell header slots (#Q6660)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (props: AppShellProps) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <AppShell {...props}>
          <div />
        </AppShell>
      </AlephaContext.Provider>,
    );
    return view.container.querySelector<HTMLElement>(
      '[data-slot="app-shell-topbar"]',
    )!;
  };

  it("draws the icon, the breadcrumb, the control, the centre and the actions in that order", async () => {
    const header = await mount({
      topbarDense: true,
      topbarIcon: { icon: Flag, tone: "warning" },
      breadcrumbs: [
        { label: "Acme", href: "/acme", optional: true },
        { label: "Releases" },
      ],
      topbarStart: <button type="button">Views</button>,
      topbarCenter: <button type="button">Find</button>,
      topbarActions: <button type="button">Account</button>,
    });

    const tile = header.querySelector('[data-slot="sidebar-nav-tile"]')!;
    expect(tile.getAttribute("data-tone")).toBe("warning");
    const order = [
      tile,
      screen.getByRole("navigation", { name: "breadcrumb" }),
      screen.getByRole("button", { name: "Views" }),
      screen.getByRole("button", { name: "Find" }),
      screen.getByRole("button", { name: "Account" }),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(header.className).toContain("md:h-12");
    // The pill tab band's surface, so the two read as one.
    expect(header.className.split(/\s+/)).toContain("bg-card");
    // Only the crumb marked optional gives way in a narrow header.
    const item = (label: string) =>
      screen.getByText(label).closest("li")!.className;
    expect(item("Acme")).toContain("topbar:hidden");
    expect(item("Releases")).not.toContain("topbar:hidden");
    await expectAccessible();
  });

  it("keeps one fill whatever page is under it, and says when it is dense (#Q6849)", async () => {
    const dense = await mount({ fill: true, topbarDense: true });
    expect(dense.className.match(/\S*bg-\S+/g)).toEqual(["bg-card"]);
    expect(dense.hasAttribute("data-dense")).toBe(true);
    cleanup();
    await alepha?.stop();
    const tall = await mount({ fill: true });
    expect(tall.className.match(/\S*bg-\S+/g)).toEqual(["bg-background"]);
    expect(tall.hasAttribute("data-dense")).toBe(false);
  });

  it("keeps the 56px header with no tile and no centre by default", async () => {
    const header = await mount({ breadcrumbs: [{ label: "Acme" }] });

    expect(header.className.split(/\s+/)).toContain("h-14");
    expect(header.className).not.toContain("md:h-12");
    expect(header.className).not.toContain("@container");
    expect(header.querySelector('[data-slot="sidebar-nav-tile"]')).toBeNull();
  });
});
