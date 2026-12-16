import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { setupJsdomMocks } from "alepha/testing/react";
import { ArrowUpCircle } from "lucide-react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { DataTableToolbar } from "../DataTableToolbar.tsx";

/**
 * An icon-only toolbar action says what it is on hover and on focus even
 * while it is disabled (#Q5264): a native `disabled` button gets no pointer
 * events, so its tooltip never opened, and a greyed icon read as a mystery.
 */
describe("DataTable toolbar: a disabled icon-only action", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (onClick: () => void) => {
    alepha = Alepha.create().with(AlephaReactI18n);
    await alepha.start();
    render(
      <AlephaContext.Provider value={alepha}>
        <DataTableToolbar
          columns={{}}
          shownFilters={[]}
          onShownFiltersChange={() => {}}
          canResetFilters={false}
          actions={[
            {
              icon: ArrowUpCircle,
              label: "Upgrade all",
              tooltip:
                "Upgrade all: no machine can be upgraded from Lore right now",
              disabled: true,
              onClick,
            },
          ]}
          isMobile={false}
          showColumnPicker={false}
          showActionsMenu={false}
          activeFilterCount={0}
          canShare={false}
          resetFilters={() => {}}
          shareFilters={async () => {}}
          orderedKeys={[]}
          visibleColumns={new Set()}
          toggleColumn={() => {}}
          reorderColumn={() => {}}
          isRefreshing={false}
          handleRefreshClick={() => {}}
        />
      </AlephaContext.Provider>,
    );
    return screen.getByRole("button", { name: "Upgrade all" });
  };

  const tooltip = () => document.querySelector('[data-slot="tooltip-content"]');

  it("is disabled to assistive technology and to the click, yet focusable", async () => {
    const onClick = vi.fn();
    const button = await mount(onClick);

    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
    button.focus();
    expect(document.activeElement).toBe(button);
  });

  it("opens its tooltip on hover", async () => {
    const button = await mount(() => {});

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    fireEvent.mouseEnter(button);
    fireEvent.pointerMove(button, { pointerType: "mouse" });
    fireEvent.mouseMove(button);

    await waitFor(
      () =>
        expect(tooltip()?.textContent).toBe(
          "Upgrade all: no machine can be upgraded from Lore right now",
        ),
      { timeout: 2_000 },
    );
  });

  it("opens its tooltip on keyboard focus", async () => {
    const button = await mount(() => {});

    fireEvent.keyDown(document.body, { key: "Tab" });
    button.focus();
    fireEvent.focus(button);

    await waitFor(
      () =>
        expect(tooltip()?.textContent).toBe(
          "Upgrade all: no machine can be upgraded from Lore right now",
        ),
      { timeout: 2_000 },
    );
  });
});
