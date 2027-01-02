import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expectAccessible } from "alepha/testing/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { Segmented, type SegmentedOption } from "../Segmented.tsx";

// Track active ResizeObserver callbacks so resize specs can fire them
// without `vi.mock` or `vi.spyOn` (which `check:conventions` forbids).
const resizeCallbacks = new Set<ResizeObserverCallback>();
let previousResizeObserver: typeof ResizeObserver | undefined;

const triggerResize = () => {
  act(() => {
    for (const cb of resizeCallbacks) {
      cb([], {} as ResizeObserver);
    }
  });
};

beforeAll(() => {
  previousResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    protected readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      resizeCallbacks.add(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      resizeCallbacks.delete(this.callback);
    }
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  resizeCallbacks.clear();
});

afterAll(() => {
  if (previousResizeObserver) {
    globalThis.ResizeObserver = previousResizeObserver;
  }
});

const OPTIONS: SegmentedOption[] = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Bravo" },
  { value: "c", label: "Charlie" },
];

const Harness = (props: { options?: typeof OPTIONS; initial?: string }) => {
  const [value, setValue] = useState(props.initial ?? "a");
  return (
    <Segmented
      options={props.options ?? OPTIONS}
      value={value}
      onChange={setValue}
    />
  );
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
  screen
    .getAllByRole("radio")
    .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;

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
  const tabIndexes = () =>
    screen.getAllByRole("radio").map((r) => r.getAttribute("tabindex"));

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
    expect(
      screen.getByRole("radio", { name: "Charlie" }).getAttribute("title"),
    ).toBe("Charlie");

    fireEvent.pointerEnter(bravo, { pointerType: "mouse" });
    fireEvent.mouseEnter(bravo);
    fireEvent.pointerMove(bravo, { pointerType: "mouse" });
    fireEvent.mouseMove(bravo);
    await waitFor(
      () =>
        expect(
          document.querySelector('[data-slot="tooltip-content"]')?.textContent,
        ).toBe("Bravo"),
      { timeout: 2000 },
    );

    fireEvent.click(bravo);
    expect(picked).toEqual(["b"]);
  });
});

describe("Segmented width", () => {
  const root = () =>
    document.querySelector('[data-slot="segmented"]') as HTMLElement;

  it("is as wide as its labels by default, even in a flex column, and prevents segment shrinking", () => {
    render(
      <div className="flex flex-col">
        <Segmented options={OPTIONS} value="a" />
      </div>,
    );
    expect(root().classList.contains("w-fit")).toBe(true);
    expect(root().classList.contains("w-full")).toBe(false);
    expect(root().classList.contains("max-w-full")).toBe(false);
    for (const item of screen.getAllByRole("radio")) {
      expect(item.classList.contains("shrink-0")).toBe(true);
      expect(item.classList.contains("min-w-0")).toBe(false);
    }
  });

  it("fills the width only when asked", () => {
    render(<Segmented options={OPTIONS} value="a" fullWidth />);
    expect(root().classList.contains("w-full")).toBe(true);
    expect(root().classList.contains("w-fit")).toBe(false);
  });
});

describe("Segmented icon option and automatic icon-only collapse", () => {
  const iconOptions: SegmentedOption[] = [
    {
      value: "overview",
      icon: <svg data-testid="icon-overview" />,
      label: "Overview",
    },
    {
      value: "quests",
      icon: <svg data-testid="icon-quests" />,
      label: "Quests",
      count: 14,
    },
    {
      value: "review",
      icon: <svg data-testid="icon-review" />,
      label: "Review",
      count: 1,
      title: "Epic Review",
    },
  ];

  const setWidth = (el: HTMLElement, width: number) => {
    Object.defineProperty(el, "clientWidth", {
      configurable: true,
      get: () => width,
    });
    Object.defineProperty(el, "offsetWidth", {
      configurable: true,
      get: () => width,
    });
    Object.defineProperty(el, "scrollWidth", {
      configurable: true,
      get: () => width,
    });
    el.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: width,
        bottom: 36,
        width,
        height: 36,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;
  };

  it("renders icons beside labels when unconstrained and stays accessible", async () => {
    render(<Segmented options={iconOptions} value="overview" />);

    expect(screen.getByTestId("icon-overview")).toBeTruthy();
    expect(screen.getByText("Overview")).toBeTruthy();
    expect(screen.getByText("Quests")).toBeTruthy();
    expect(screen.getByText("14")).toBeTruthy();
    expect(
      document
        .querySelector('[data-slot="segmented"]')
        ?.hasAttribute("data-compact"),
    ).toBe(false);
    await expectAccessible();
  });

  it("collapses to icon-only with tooltips and aria-labels when constrained, and expands back when space returns", async () => {
    const { container } = render(
      <div data-testid="wrapper">
        <Segmented options={iconOptions} value="quests" />
      </div>,
    );

    const wrapper = screen.getByTestId("wrapper");
    const segmented = container.querySelector(
      '[data-slot="segmented"]',
    ) as HTMLElement;

    // Natural full width is 420px; wrapper starts wide enough (500px).
    setWidth(wrapper, 500);
    setWidth(segmented, 420);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(false);
    expect(screen.getByText("Quests")).toBeTruthy();

    // Narrow wrapper below natural full width (300px < 420px) -> collapses.
    setWidth(wrapper, 300);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(true);
    expect(screen.queryByText("Overview")).toBeNull();
    expect(screen.queryByText("Quests")).toBeNull();
    expect(screen.queryByText("14")).toBeNull();
    expect(screen.getByTestId("icon-overview")).toBeTruthy();
    expect(screen.getByTestId("icon-quests")).toBeTruthy();

    // Every segment keeps an accessible name (with count surfaced) and no native title.
    const overviewBtn = screen.getByRole("radio", { name: "Overview" });
    const questsBtn = screen.getByRole("radio", { name: "Quests (14)" });
    const reviewBtn = screen.getByRole("radio", { name: "Epic Review (1)" });
    expect(overviewBtn.hasAttribute("title")).toBe(false);
    expect(questsBtn.hasAttribute("title")).toBe(false);
    expect(reviewBtn.hasAttribute("title")).toBe(false);
    await expectAccessible();

    // Hovering a collapsed segment reveals the tooltip with the label and count.
    fireEvent.pointerEnter(questsBtn, { pointerType: "mouse" });
    fireEvent.mouseEnter(questsBtn);
    fireEvent.pointerMove(questsBtn, { pointerType: "mouse" });
    fireEvent.mouseMove(questsBtn);
    await waitFor(
      () =>
        expect(
          document.querySelector('[data-slot="tooltip-content"]')?.textContent,
        ).toBe("Quests (14)"),
      { timeout: 2000 },
    );

    // Even after the segmented box itself shrinks to compact width (140px),
    // staying at 300px or at 421px (inside 2px hysteresis) does not oscillate.
    setWidth(segmented, 140);
    setWidth(wrapper, 421);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(true);

    // Widening past natural full width + hysteresis expands labels back.
    setWidth(wrapper, 460);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(false);
    expect(screen.getByText("Overview")).toBeTruthy();
    expect(screen.getByText("Quests")).toBeTruthy();
    expect(screen.getByText("14")).toBeTruthy();
  });

  it("does not collapse when any option lacks an icon", () => {
    const mixedOptions: SegmentedOption[] = [
      { value: "a", icon: <svg />, label: "Alpha" },
      { value: "b", label: "Bravo" },
    ];
    const { container } = render(
      <div data-testid="wrapper">
        <Segmented options={mixedOptions} value="a" />
      </div>,
    );

    const wrapper = screen.getByTestId("wrapper");
    const segmented = container.querySelector(
      '[data-slot="segmented"]',
    ) as HTMLElement;
    setWidth(wrapper, 80);
    setWidth(segmented, 240);
    triggerResize();

    expect(segmented.hasAttribute("data-compact")).toBe(false);
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getByText("Bravo")).toBeTruthy();
  });

  it("snaps the active thumb without sliding when switching between expanded and compact mode", () => {
    const Stateful = () => {
      const [val, setVal] = useState("overview");
      return (
        <div data-testid="wrapper">
          <Segmented options={iconOptions} value={val} onChange={setVal} />
        </div>
      );
    };
    const { container } = render(<Stateful />);

    const wrapper = screen.getByTestId("wrapper");
    const segmented = container.querySelector(
      '[data-slot="segmented"]',
    ) as HTMLElement;

    const mockRects = (itemWidth: number) => {
      const items = segmented.querySelectorAll<HTMLElement>(
        '[data-slot="segmented-item"]',
      );
      items.forEach((item, idx) => {
        item.getBoundingClientRect = () =>
          ({
            left: 2 + idx * itemWidth,
            top: 2,
            right: 2 + (idx + 1) * itemWidth,
            bottom: 34,
            width: itemWidth,
            height: 32,
            x: 2 + idx * itemWidth,
            y: 2,
            toJSON: () => {},
          }) as DOMRect;
      });
    };

    setWidth(wrapper, 500);
    setWidth(segmented, 360);
    mockRects(118);
    triggerResize();

    // Selecting another tab slides the thumb.
    fireEvent.click(screen.getByRole("radio", { name: /Quests/ }));
    mockRects(118);
    const thumbAfterClick = container.querySelector(
      '[data-slot="segmented-thumb"]',
    ) as HTMLElement;
    expect(thumbAfterClick.className).toContain("transition-transform");

    // Collapsing re-measures the active segment on the mode-switch pass itself
    // and snaps without sliding.
    mockRects(36);
    setWidth(wrapper, 200);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(true);
    const thumbCompact = container.querySelector(
      '[data-slot="segmented-thumb"]',
    ) as HTMLElement;
    expect(thumbCompact.className).not.toContain("transition-transform");
    expect(thumbCompact.style.width).toBe("36px");
    expect(thumbCompact.style.transform).toBe("translate(38px, 2px)");
  });

  it("preserves button identity and keyboard focus across compact toggles and count updates", () => {
    const Dynamic = () => {
      const [count, setCount] = useState<number | undefined>(undefined);
      return (
        <div data-testid="wrapper">
          <button type="button" data-testid="bump" onClick={() => setCount(14)}>
            Bump
          </button>
          <Segmented
            value="quests"
            options={[
              { value: "overview", icon: <svg />, label: "Overview" },
              { value: "quests", icon: <svg />, label: "Quests", count },
            ]}
          />
        </div>
      );
    };
    const { container } = render(<Dynamic />);

    const wrapper = screen.getByTestId("wrapper");
    const segmented = container.querySelector(
      '[data-slot="segmented"]',
    ) as HTMLElement;
    setWidth(wrapper, 500);
    setWidth(segmented, 320);
    triggerResize();

    const questsBefore = screen.getByRole("radio", { name: /Quests/ });
    questsBefore.focus();
    expect(document.activeElement).toBe(questsBefore);

    // Collapse to compact mode: exact same DOM node keeps focus.
    setWidth(wrapper, 200);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(true);
    expect(document.activeElement).toBe(questsBefore);

    // Count arrives while compact: re-measures without dropping focus.
    fireEvent.click(screen.getByTestId("bump"));
    questsBefore.focus();
    setWidth(wrapper, 500);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(false);
    expect(document.activeElement).toBe(questsBefore);
  });

  it("does not falsely collapse in a shrink-wrapping parent with fractional rect width", () => {
    const { container } = render(
      <div data-testid="wrapper">
        <Segmented options={iconOptions} value="overview" />
      </div>,
    );

    const wrapper = screen.getByTestId("wrapper");
    const segmented = container.querySelector(
      '[data-slot="segmented"]',
    ) as HTMLElement;

    // Parent matches container offsetWidth (100px), while rect has a fractional
    // width (100.04) where `width / (width / offsetWidth)` exceeds 100 in float.
    setWidth(wrapper, 100);
    setWidth(segmented, 100);
    segmented.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 100.04,
        bottom: 36,
        width: 100.04,
        height: 36,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;
    triggerResize();

    expect(segmented.hasAttribute("data-compact")).toBe(false);
  });

  it("collapses in a flex row with zero remaining space and expands past flex-1 siblings", () => {
    const { container } = render(
      <div
        data-testid="toolbar"
        style={{
          display: "flex",
          flexDirection: "row",
          flexWrap: "nowrap",
          columnGap: "8px",
        }}
      >
        <Segmented options={iconOptions} value="overview" />
        <div data-testid="spacer" style={{ flexGrow: 1 }} />
        <button type="button" data-testid="action" style={{ flexGrow: 0 }}>
          Save
        </button>
      </div>,
    );

    const toolbar = screen.getByTestId("toolbar");
    const spacer = screen.getByTestId("spacer");
    const action = screen.getByTestId("action");
    const segmented = container.querySelector(
      '[data-slot="segmented"]',
    ) as HTMLElement;

    // Fixed action consumes the whole toolbar -> 0px remaining -> still collapses.
    setWidth(toolbar, 200);
    setWidth(action, 220);
    setWidth(spacer, 0);
    setWidth(segmented, 360);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(true);

    // Widening toolbar lets flex-1 spacer grow, without trapping Segmented in compact mode.
    setWidth(toolbar, 700);
    setWidth(action, 100);
    setWidth(spacer, 440);
    setWidth(segmented, 140);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(false);
  });

  it("appends count to digit-bearing labels and omits leading space for empty labels", () => {
    const { container } = render(
      <div data-testid="wrapper">
        <Segmented
          value="q1"
          options={[
            { value: "q1", icon: <svg />, label: "Q1", count: 1 },
            { value: "p10", icon: <svg />, label: "Phase 10", count: 0 },
            {
              value: "explicit",
              icon: <svg />,
              label: "Tasks",
              tooltip: "Tasks (3)",
              count: 3,
            },
            { value: "empty", icon: <svg />, label: "", count: 5 },
          ]}
        />
      </div>,
    );

    const wrapper = screen.getByTestId("wrapper");
    const segmented = container.querySelector(
      '[data-slot="segmented"]',
    ) as HTMLElement;
    setWidth(wrapper, 120);
    setWidth(segmented, 400);
    triggerResize();

    expect(segmented.hasAttribute("data-compact")).toBe(true);
    expect(screen.getByRole("radio", { name: "Q1 (1)" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Phase 10 (0)" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Tasks (3)" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "5" })).toBeTruthy();
  });

  it("collapses and expands in fullWidth mode", () => {
    const { container } = render(
      <div data-testid="wrapper">
        <Segmented options={iconOptions} value="overview" fullWidth />
      </div>,
    );

    const segmented = container.querySelector(
      '[data-slot="segmented"]',
    ) as HTMLElement;
    const items = segmented.querySelectorAll<HTMLElement>(
      '[data-slot="segmented-item"]',
    );
    for (const item of items) {
      item.style.paddingLeft = "12px";
      item.style.paddingRight = "12px";
      const inner = item.firstElementChild as HTMLElement;
      inner.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          right: 100,
          bottom: 20,
          width: 100,
          height: 20,
          x: 0,
          y: 0,
          toJSON: () => {},
        }) as DOMRect;
    }

    // 3 items * (100 + 24) = 372px needed. Container is 260px -> collapses.
    setWidth(segmented, 260);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(true);

    // Container widens to 420px >= 372 + 2 -> expands back.
    setWidth(segmented, 420);
    triggerResize();
    expect(segmented.hasAttribute("data-compact")).toBe(false);
  });
});

describe("Segmented tone and ghost variant", () => {
  const root = () =>
    document.querySelector('[data-slot="segmented"]') as HTMLElement;
  const thumb = () =>
    document.querySelector('[data-slot="segmented-thumb"]') as HTMLElement;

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

describe("Segmented as links", () => {
  const LINKS: SegmentedOption[] = [
    { value: "a", label: "Alpha", href: "/alpha" },
    { value: "b", label: "Bravo", href: "/bravo" },
    { value: "c", label: "Charlie", href: "/charlie" },
  ];

  it("renders each segment as a link marked current while active, with no radio group", async () => {
    const { container } = render(
      <Segmented aria-label="Modes" options={LINKS} value="b" />,
    );
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    // Still a named control: a group, which an `aria-label` can name.
    expect(screen.getByRole("group", { name: "Modes" })).toBeTruthy();
    const links = screen.getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "/alpha",
      "/bravo",
      "/charlie",
    ]);
    expect(links.map((l) => l.getAttribute("aria-current"))).toEqual([
      null,
      "page",
      null,
    ]);
    expect(links[1]!.getAttribute("data-state")).toBe("active");
    await expectAccessible(container);
  });

  it("announces a disabled segment as a disabled link, though it leads nowhere", () => {
    render(
      <Segmented
        options={[LINKS[0]!, { ...LINKS[1]!, disabled: true }]}
        value="a"
      />,
    );
    const disabled = screen.getByRole("link", { name: "Bravo" });
    expect(disabled.getAttribute("href")).toBeNull();
    expect(disabled.getAttribute("aria-disabled")).toBe("true");
  });

  it("navigates a plain click through onChange and leaves modified clicks to the browser", () => {
    const changes: string[] = [];
    render(
      <Segmented
        options={LINKS}
        value="a"
        onChange={(next) => changes.push(next)}
      />,
    );
    const links = screen.getAllByRole("link");

    // A plain click: onChange, and the browser's navigation is prevented.
    expect(fireEvent.click(links[1]!)).toBe(false);
    expect(changes).toEqual(["b"]);

    // Ctrl, Cmd, Shift or a middle click: the browser's, untouched.
    expect(fireEvent.click(links[2]!, { ctrlKey: true })).toBe(true);
    expect(fireEvent.click(links[2]!, { metaKey: true })).toBe(true);
    expect(fireEvent.click(links[2]!, { shiftKey: true })).toBe(true);
    expect(fireEvent.click(links[2]!, { button: 1 })).toBe(true);
    expect(changes).toEqual(["b"]);

    // The active segment: a plain click does nothing.
    expect(fireEvent.click(links[0]!)).toBe(false);
    expect(changes).toEqual(["b"]);
  });

  it("lets the browser follow a plain click when there is no onChange", () => {
    render(<Segmented options={LINKS} defaultValue="a" />);
    const links = screen.getAllByRole("link");
    expect(fireEvent.click(links[1]!)).toBe(true);
    expect(links[1]!.getAttribute("aria-current")).toBe("page");
  });

  it("stays a radio group when only some options carry an href", () => {
    render(
      <Segmented
        options={[
          { value: "a", label: "Alpha", href: "/alpha" },
          { value: "b", label: "Bravo" },
        ]}
        value="a"
      />,
    );
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
});
