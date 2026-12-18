import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "../HoverCard.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../Popover.tsx";

const SIDES = ["top", "right", "bottom", "left"] as const;
const ALIGNS = ["start", "center", "end"] as const;

describe("HoverCard and Popover arrow support (#Q5617)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders HoverCard arrow only when arrow={true}", async ({ expect }) => {
    const { rerender } = render(
      <HoverCard open>
        <HoverCardTrigger render={<button type="button">Trigger</button>} />
        <HoverCardContent side="right">Hello</HoverCardContent>
      </HoverCard>,
    );

    expect(document.querySelector('[data-slot="hover-card-arrow"]')).toBeNull();

    rerender(
      <HoverCard open>
        <HoverCardTrigger render={<button type="button">Trigger</button>} />
        <HoverCardContent side="right" arrow>
          Hello
        </HoverCardContent>
      </HoverCard>,
    );

    const arrow = document.querySelector('[data-slot="hover-card-arrow"]');
    expect(arrow).toBeTruthy();
    expect(arrow?.getAttribute("data-side")).toBe("right");
    expect(arrow?.className).not.toContain("top-1/2!");
    expect(arrow?.className).not.toContain("left-1/2!");
    expect(arrow?.querySelector("svg")).toBeTruthy();
  });

  it("renders Popover arrow across all 12 side × align placements when arrow={true}", async ({
    expect,
  }) => {
    for (const side of SIDES) {
      for (const align of ALIGNS) {
        render(
          <Popover open>
            <PopoverTrigger render={<button type="button">Open</button>} />
            <PopoverContent side={side} align={align} arrow>
              Body
            </PopoverContent>
          </Popover>,
        );

        const arrow = document.querySelector('[data-slot="popover-arrow"]');
        expect(arrow, `${side}-${align}`).toBeTruthy();
        expect(arrow?.getAttribute("data-side")).toBe(side);
        expect(arrow?.getAttribute("data-align")).toBe(align);
        expect(arrow?.className).not.toContain("top-1/2!");
        expect(arrow?.className).not.toContain("left-1/2!");
        cleanup();
      }
    }
  });

  it("omits Popover arrow by default and preserves click toggle", async ({
    expect,
  }) => {
    render(
      <Popover>
        <PopoverTrigger render={<button type="button">Toggle</button>} />
        <PopoverContent side="top" align="start">
          Body
        </PopoverContent>
      </Popover>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    expect(await screen.findByText("Body")).toBeTruthy();
    expect(document.querySelector('[data-slot="popover-arrow"]')).toBeNull();
  });
});
