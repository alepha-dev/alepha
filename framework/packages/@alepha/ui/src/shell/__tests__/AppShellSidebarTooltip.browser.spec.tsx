import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { uiAtom } from "alepha/react/ui";
import { setupJsdomMocks } from "alepha/testing/react";
import { Layers } from "lucide-react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppShell } from "../AppShell.tsx";
import type { NavGroup } from "../appShellNav.tsx";

describe("AppShell sidebar tooltips", () => {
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
    {
      items: [
        {
          label: "Epics",
          href: "/epics",
          icon: Layers,
          action: {
            label: "New Epic",
            onClick: () => {},
          },
        },
      ],
    },
  ];

  const mount = async (collapsed = false) => {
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
        <AppShell nav={nav}>
          <div />
        </AppShell>
      </AlephaContext.Provider>,
    );
  };

  const tooltipContents = () =>
    Array.from(document.querySelectorAll('[data-slot="tooltip-content"]'));

  const hover = (element: Element) => {
    fireEvent.pointerEnter(element, { pointerType: "mouse" });
    fireEvent.mouseEnter(element);
    fireEvent.pointerMove(element, { pointerType: "mouse" });
    fireEvent.mouseMove(element);
  };

  const leave = (element: Element) => {
    fireEvent.pointerLeave(element, { pointerType: "mouse" });
    fireEvent.mouseLeave(element);
  };

  const sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  it("does not mount hidden tooltips on expanded nav links and delays action tooltips after clicking or hovering the row", async ({
    expect,
  }) => {
    await mount(false);

    const link = screen.getByRole("link", { name: "Epics" });
    const actionBtn = screen.getByRole("button", { name: "New Epic" });

    // Click, focus, and hover the nav link past the 600ms tooltip delay — no
    // hidden tooltip should open or prime the shared TooltipProvider into
    // instant-open mode.
    fireEvent.click(link);
    link.focus();
    hover(link);
    await sleep(650);
    expect(tooltipContents()).toHaveLength(0);

    // Move straight onto the row's "+" action button: its tooltip must still
    // wait for the default 600ms delay rather than popping open immediately.
    leave(link);
    hover(actionBtn);
    await sleep(150);
    expect(tooltipContents()).toHaveLength(0);

    await waitFor(
      () => {
        const contents = tooltipContents();
        expect(contents).toHaveLength(1);
        expect(contents[0]?.textContent).toBe("New Epic");
      },
      { timeout: 1_500 },
    );
  });

  it("opens the nav item tooltip when the sidebar is collapsed to icon mode", async ({
    expect,
  }) => {
    const { container } = await mount(true);

    expect(container.querySelector('[data-state="collapsed"]')).toBeTruthy();

    const link = screen.getByRole("link", { name: "Epics" });
    hover(link);

    await waitFor(
      () => {
        const contents = tooltipContents();
        expect(contents).toHaveLength(1);
        expect(contents[0]?.textContent).toBe("Epics");
        expect(contents[0]?.hasAttribute("hidden")).toBe(false);
      },
      { timeout: 1_500 },
    );
  });
});
