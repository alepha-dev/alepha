import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { expectAccessible, setupJsdomMocks } from "alepha/testing/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { type PaneTab, PaneTabs } from "../PaneTabs.tsx";
import { PaneTabsPanel } from "../PaneTabsPanel.tsx";

const TABS: PaneTab[] = [
  { id: "outline", label: "Outline" },
  { id: "history", label: "History" },
  { id: "links", label: "Links" },
];

const Harness = (props: { initial?: string; trailing?: React.ReactNode }) => {
  const [value, setValue] = useState(props.initial ?? "outline");
  return (
    <>
      <PaneTabs
        aria-label="Inspector"
        tabs={TABS}
        value={value}
        onChange={setValue}
        trailing={props.trailing}
      />
      <PaneTabsPanel tabs={TABS} value={value} data-testid="panel">
        <p>{value}</p>
      </PaneTabsPanel>
    </>
  );
};

describe("PaneTabs", () => {
  beforeAll(() => {
    // The Segmented control measures itself.
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders a 44px row holding a small neutral Segmented control and the trailing slot", async () => {
    render(
      <Harness
        trailing={
          <button type="button" data-testid="collapse-btn">
            Collapse
          </button>
        }
      />,
    );

    const container = document.querySelector(
      '[data-slot="pane-tabs"]',
    ) as HTMLElement;
    expect(container.className).toContain("h-11");
    expect(container.className).toContain("px-2");

    const group = screen.getByRole("radiogroup", { name: "Inspector" });
    expect(group.getAttribute("data-slot")).toBe("segmented");
    expect(group.getAttribute("data-tone")).toBe("neutral");
    expect(group.className).toContain("h-7");

    const segments = screen.getAllByRole("radio");
    expect(segments).toHaveLength(3);
    expect(segments[0]?.getAttribute("aria-checked")).toBe("true");
    expect(segments[1]?.getAttribute("aria-checked")).toBe("false");

    const collapseBtn = screen.getByTestId("collapse-btn");
    expect(container.contains(collapseBtn)).toBe(true);
    expect(group.contains(collapseBtn)).toBe(false);

    await expectAccessible();
  });

  it("switches panes on click and with the arrow keys", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("radio", { name: "Links" }));
    expect(
      screen.getByRole("radio", { name: "Links" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByTestId("panel").textContent).toBe("links");

    fireEvent.keyDown(screen.getByRole("radio", { name: "Links" }), {
      key: "Home",
    });
    expect(
      screen
        .getByRole("radio", { name: "Outline" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("slides the panel in the direction of the pane picked, never on first render", () => {
    render(<Harness initial="history" />);
    const panel = () => screen.getByTestId("panel");
    expect(panel().getAttribute("data-slot")).toBe("pane-tabs-panel");
    expect(panel().hasAttribute("data-pane-transition")).toBe(false);

    fireEvent.click(screen.getByRole("radio", { name: "Links" }));
    expect(panel().getAttribute("data-pane-transition")).toBe("forward");

    fireEvent.click(screen.getByRole("radio", { name: "Outline" }));
    expect(panel().getAttribute("data-pane-transition")).toBe("backward");
  });
});
