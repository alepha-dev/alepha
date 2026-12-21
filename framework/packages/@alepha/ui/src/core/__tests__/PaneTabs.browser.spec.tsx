import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { expectAccessible } from "alepha/testing/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { type PaneTab, PaneTabs } from "../PaneTabs.tsx";

const TABS: PaneTab[] = [
  { id: "outline", label: "Outline" },
  { id: "history", label: "History" },
  { id: "links", label: "Links" },
];

const Harness = (props: { initial?: string; trailing?: React.ReactNode }) => {
  const [value, setValue] = useState(props.initial ?? "outline");
  return (
    <PaneTabs
      aria-label="Inspector"
      tabs={TABS}
      value={value}
      onChange={setValue}
      trailing={props.trailing}
    />
  );
};

describe("PaneTabs", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders a 44px tab row with 9px start inset, active pill state, and trailing slot", async () => {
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
    expect(container.className).toContain("ps-2.25");
    expect(container.className).toContain("pe-2");

    const tablist = screen.getByRole("tablist", { name: "Inspector" });
    expect(tablist).toBeTruthy();

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs[0]?.className).toContain("bg-hover");
    expect(tabs[0]?.className).toContain("text-foreground");
    expect(tabs[1]?.getAttribute("aria-selected")).toBe("false");
    expect(tabs[1]?.className).toContain("text-muted-foreground");

    const collapseBtn = screen.getByTestId("collapse-btn");
    expect(container.contains(collapseBtn)).toBe(true);
    expect(tablist.contains(collapseBtn)).toBe(false);

    await expectAccessible();
  });

  it("switches tabs on click", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("tab", { name: "Links" }));
    expect(
      screen.getByRole("tab", { name: "Links" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen
        .getByRole("tab", { name: "Outline" })
        .getAttribute("aria-selected"),
    ).toBe("false");
  });

  it("supports arrow-key, Home, and End navigation with roving tabIndex", () => {
    render(<Harness />);

    const tabs = () => screen.getAllByRole("tab");
    expect(tabs().map((t) => t.getAttribute("tabindex"))).toEqual([
      "0",
      "-1",
      "-1",
    ]);

    fireEvent.keyDown(tabs()[0]!, { key: "ArrowRight" });
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs()[1]);
    expect(tabs().map((t) => t.getAttribute("tabindex"))).toEqual([
      "-1",
      "0",
      "-1",
    ]);

    fireEvent.keyDown(tabs()[1]!, { key: "End" });
    expect(tabs()[2]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs()[2]);

    fireEvent.keyDown(tabs()[2]!, { key: "ArrowRight" });
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs()[0]);

    fireEvent.keyDown(tabs()[0]!, { key: "ArrowLeft" });
    expect(tabs()[2]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(tabs()[2]!, { key: "Home" });
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
  });

  it("reverses arrow keys in RTL containers", () => {
    render(
      <div dir="rtl">
        <Harness />
      </div>,
    );

    const tabs = () => screen.getAllByRole("tab");
    fireEvent.keyDown(tabs()[0]!, { key: "ArrowLeft" });
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(tabs()[1]!, { key: "ArrowRight" });
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
  });
});
