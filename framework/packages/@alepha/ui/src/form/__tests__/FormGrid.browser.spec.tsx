import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, it } from "vitest";

import { FormGrid } from "../FormGrid.tsx";

describe("FormGrid", () => {
  const callbacks = new Set<ResizeObserverCallback>();
  const native = globalThis.ResizeObserver;

  beforeEach(() => {
    globalThis.ResizeObserver = class {
      protected readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        callbacks.add(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        callbacks.delete(this.callback);
      }
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = native;
    callbacks.clear();
  });

  const resizeTo = (width: number) =>
    act(() => {
      for (const callback of callbacks) {
        callback(
          [{ contentRect: { width } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      }
    });

  const grid = (container: HTMLElement) =>
    container.querySelector("[data-slot=form-grid]") as HTMLElement;

  it("stacks its fields while it is narrow, whatever the window is", ({
    expect,
  }) => {
    const { container } = render(<FormGrid className="grid-cols-12" />);
    expect(grid(container).hasAttribute("data-narrow")).toBe(false);

    resizeTo(224);
    expect(grid(container).hasAttribute("data-narrow")).toBe(true);
    expect(grid(container).className).toContain("data-narrow:grid-cols-1");

    // A list item in the smallest dialog of the kit keeps its columns.
    resizeTo(290);
    expect(grid(container).hasAttribute("data-narrow")).toBe(false);
  });

  it("does not take a grid that is not drawn for a narrow one", ({
    expect,
  }) => {
    const { container } = render(<FormGrid className="grid-cols-12" />);
    resizeTo(0);
    expect(grid(container).hasAttribute("data-narrow")).toBe(false);
  });

  it("leaves the columns a caller chose", ({ expect }) => {
    const { container } = render(
      <FormGrid className="grid-cols-3" keepColumns />,
    );
    resizeTo(224);
    expect(grid(container).className).not.toContain("data-narrow:grid-cols-1");
  });
});
