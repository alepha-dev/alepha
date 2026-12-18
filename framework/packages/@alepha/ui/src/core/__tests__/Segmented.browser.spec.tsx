import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expectAccessible } from "alepha/testing/react";
import { useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";

import { Segmented, type SegmentedOption } from "../Segmented.tsx";

// The thumb measures itself with a ResizeObserver, which jsdom does not ship.
// Nothing here asserts the thumb, so a no-op is enough to let it mount.
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const OPTIONS: SegmentedOption[] = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Bravo" },
  { value: "c", label: "Charlie" },
];

const Harness = (props: { options?: typeof OPTIONS; initial?: string }) => {
  const [value, setValue] = useState(props.initial ?? "a");
  return <Segmented options={props.options ?? OPTIONS} value={value} onChange={setValue} />;
};

/**
 * A key press on the option that holds the selection, which is where focus is
 * after a click in a real browser. jsdom's `fireEvent.click` does not move
 * focus, so the target is named rather than read from `document.activeElement`.
 */
const press = (key: string) => {
  const target = screen
    .getAllByRole("radio")
    .find((r) => r.getAttribute("aria-checked") === "true");
  fireEvent.keyDown(target ?? document.body, { key });
};

const checked = () =>
  screen.getAllByRole("radio").find((r) => r.getAttribute("aria-checked") === "true")?.textContent;

/**
 * `role="radiogroup"` promises arrow-key navigation: a radio group moves
 * between its options with the arrow keys, and moving the selection moves the
 * focus with it. Without it the role is a claim the control does not honour.
 */
describe("Segmented keyboard navigation", () => {
  it("moves the selection and the focus with the arrow keys", async () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("radio", { name: "Alpha" }));
    expect(checked()).toBe("Alpha");
    // axe: a segmented radiogroup (#Q3338).
    await expectAccessible();

    press("ArrowRight");
    expect(checked()).toBe("Bravo");
    expect(document.activeElement?.textContent).toBe("Bravo");

    press("ArrowLeft");
    expect(checked()).toBe("Alpha");
    expect(document.activeElement?.textContent).toBe("Alpha");
  });

  it("wraps at both ends, and Home / End jump to them", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("radio", { name: "Alpha" }));
    press("ArrowLeft");
    expect(checked()).toBe("Charlie");

    press("ArrowRight");
    expect(checked()).toBe("Alpha");

    press("End");
    expect(checked()).toBe("Charlie");

    press("Home");
    expect(checked()).toBe("Alpha");
  });

  it("steps over a disabled option rather than landing on it", () => {
    render(
      <Harness
        options={[
          { value: "a", label: "Alpha" },
          { value: "b", label: "Bravo", disabled: true },
          { value: "c", label: "Charlie" },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: "Alpha" }));
    press("ArrowRight");

    expect(checked()).toBe("Charlie");
  });

  it("leaves the selection alone when nothing else is selectable", () => {
    render(
      <Harness
        options={[
          { value: "a", label: "Alpha" },
          { value: "b", label: "Bravo", disabled: true },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("radio", { name: "Alpha" }));
    press("ArrowRight");

    expect(checked()).toBe("Alpha");
  });
});

describe("Segmented on a right-to-left page", () => {
  it("moves forward with Left, which points along the line", () => {
    render(
      <div dir="rtl">
        <Harness />
      </div>,
    );

    fireEvent.click(screen.getByRole("radio", { name: "Alpha" }));
    press("ArrowLeft");
    expect(checked()).toBe("Bravo");

    press("ArrowRight");
    expect(checked()).toBe("Alpha");
  });
});

/**
 * A radio group is one Tab stop: Tab lands on the checked option, or on the
 * first enabled one when nothing is checked, and the arrow keys move inside.
 */
describe("Segmented Tab stops", () => {
  const tabIndexes = () => screen.getAllByRole("radio").map((r) => r.getAttribute("tabindex"));

  it("makes only the checked option a Tab stop", () => {
    render(<Harness initial="b" />);

    expect(tabIndexes()).toEqual(["-1", "0", "-1"]);
  });

  it("makes the first enabled option the Tab stop when none is checked", () => {
    render(
      <Segmented
        options={[
          { value: "a", label: "Alpha", disabled: true },
          { value: "b", label: "Bravo" },
          { value: "c", label: "Charlie" },
        ]}
      />,
    );

    expect(tabIndexes()).toEqual(["-1", "0", "-1"]);
  });

  it("names an icon segment by a tooltip, not the browser's title, when given `tooltip` (#Q4564)", async () => {
    const picked: string[] = [];
    render(
      <Segmented
        value="a"
        onChange={(value) => picked.push(value)}
        options={[
          { value: "a", label: <svg />, tooltip: "Alpha" },
          { value: "b", label: <svg />, tooltip: "Bravo" },
          { value: "c", label: <svg />, title: "Charlie" },
        ]}
      />,
    );

    const bravo = screen.getByRole("radio", { name: "Bravo" });
    expect(bravo.hasAttribute("title")).toBe(false);
    // `title` keeps the native tooltip.
    expect(screen.getByRole("radio", { name: "Charlie" }).getAttribute("title")).toBe("Charlie");

    fireEvent.pointerEnter(bravo, { pointerType: "mouse" });
    fireEvent.mouseEnter(bravo);
    fireEvent.pointerMove(bravo, { pointerType: "mouse" });
    fireEvent.mouseMove(bravo);
    await waitFor(
      () =>
        expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe("Bravo"),
      { timeout: 2000 },
    );

    fireEvent.click(bravo);
    expect(picked).toEqual(["b"]);
  });
});

describe("Segmented width", () => {
  const root = () => document.querySelector('[data-slot="segmented"]') as HTMLElement;

  it("is as wide as its labels by default, even in a flex column", () => {
    render(
      <div className="flex flex-col">
        <Segmented options={OPTIONS} value="a" />
      </div>,
    );
    expect(root().classList.contains("w-fit")).toBe(true);
    expect(root().classList.contains("w-full")).toBe(false);
  });

  it("fills the width only when asked", () => {
    render(<Segmented options={OPTIONS} value="a" fullWidth />);
    expect(root().classList.contains("w-full")).toBe(true);
    expect(root().classList.contains("w-fit")).toBe(false);
  });
});

describe("Segmented tone and ghost variant", () => {
  const root = () => document.querySelector('[data-slot="segmented"]') as HTMLElement;
  const thumb = () => document.querySelector('[data-slot="segmented-thumb"]') as HTMLElement;

  it("keeps primary tone as the default", () => {
    render(
      <Segmented
        value="a"
        options={[
          { value: "a", label: "Alpha", count: 3 },
          { value: "b", label: "Bravo", count: 5 },
        ]}
      />,
    );

    expect(root().getAttribute("data-tone")).toBe("primary");
    expect(thumb().className).toContain("bg-primary");
    expect(thumb().className).not.toContain("bg-muted");

    const radios = screen.getAllByRole("radio");
    expect(radios[0]?.className).toContain("text-primary-foreground");
    const counts = document.querySelectorAll('[data-slot="segmented-count"]');
    expect(counts[0]?.className).toContain("text-primary-foreground");
    expect(counts[1]?.className).toContain("text-muted-foreground");
  });

  it("applies neutral tone to thumb, active label and counts", () => {
    render(
      <Segmented
        tone="neutral"
        value="a"
        options={[
          { value: "a", label: "Project", count: 2 },
          { value: "b", label: "Chat", count: "@4" },
          { value: "c", label: "Agents" },
        ]}
      />,
    );

    expect(root().getAttribute("data-tone")).toBe("neutral");
    expect(thumb().className).toContain("bg-muted");
    expect(thumb().className).toContain("ring-1");
    expect(thumb().className).toContain("ring-foreground/8");
    expect(thumb().className).toContain("shadow-sm");
    expect(thumb().className).not.toContain("bg-primary");

    const radios = screen.getAllByRole("radio");
    expect(radios[0]?.className).toContain("text-foreground");
    expect(radios[0]?.className).not.toContain("text-primary-foreground");
    expect(radios[1]?.className).toContain("text-muted-foreground");

    const counts = document.querySelectorAll('[data-slot="segmented-count"]');
    expect(counts[0]?.className).toContain("text-primary-text");
    expect(counts[1]?.className).toContain("text-primary-text");
  });

  it("renders ghost variant with no border, no track and no padding while landing the thumb on its segment", () => {
    const { rerender } = render(
      <Segmented
        tone="neutral"
        variant="ghost"
        size="sm"
        fullWidth
        value="a"
        options={[
          { value: "a", label: "Project" },
          { value: "b", label: "Chat", count: 3 },
          { value: "c", label: "Agents" },
        ]}
      />,
    );

    const el = root();
    expect(el.getAttribute("data-variant")).toBe("ghost");
    expect(el.className).toContain("border-0");
    expect(el.className).toContain("bg-transparent");
    expect(el.className).toContain("p-0");
    expect(el.className).toContain("h-7");
    expect(el.className).not.toContain("bg-muted/40");
    expect(el.className).not.toContain("p-0.5");

    // Simulate layout geometry for a 240x28 frameless control (0px border, 0px padding).
    el.getBoundingClientRect = () => new DOMRect(10, 20, 240, 28);
    const radios = screen.getAllByRole("radio");
    radios[1]!.getBoundingClientRect = () => new DOMRect(90, 20, 80, 28);

    rerender(
      <Segmented
        tone="neutral"
        variant="ghost"
        size="sm"
        fullWidth
        value="b"
        options={[
          { value: "a", label: "Project" },
          { value: "b", label: "Chat", count: 3 },
          { value: "c", label: "Agents" },
        ]}
      />,
    );

    expect(thumb().style.transform).toMatch(/^translate\(80px(?:, 0px)?\)$/);
    expect(thumb().style.width).toBe("80px");
    expect(thumb().style.height).toBe("28px");
  });
});
