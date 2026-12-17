import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setupJsdomMocks } from "alepha/testing/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { Button } from "../Button.tsx";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "../Popover.tsx";

const stubMobileMedia = (mobile: boolean) => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: mobile,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
};

describe("Popover (mobile bottom sheet drawer)", () => {
  const originalMatchMedia = window.matchMedia;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it("renders a bottom-sheet Drawer on mobile with title, description, and controlled open state", async () => {
    stubMobileMedia(true);

    const Harness = () => {
      const [open, setOpen] = useState(false);
      return (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button />}>Jobs</PopoverTrigger>
          <PopoverContent className="w-80">
            <PopoverHeader>
              <PopoverTitle>Agent Jobs</PopoverTitle>
              <PopoverDescription>4 jobs running</PopoverDescription>
            </PopoverHeader>
            <Button onClick={() => setOpen(false)}>Close panel</Button>
          </PopoverContent>
        </Popover>
      );
    };

    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Jobs" }));
    expect(await screen.findByText("Agent Jobs")).toBeTruthy();
    expect(screen.getByText("4 jobs running")).toBeTruthy();
    expect(
      document.querySelector('[data-slot="drawer-swipe-handle"]'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    await waitFor(() => expect(screen.queryByText("Agent Jobs")).toBeNull());
  });

  it("stays an anchored Popover when mobile='popover' is passed", async () => {
    stubMobileMedia(true);

    render(
      <Popover mobile="popover">
        <PopoverTrigger render={<Button />}>Inline</PopoverTrigger>
        <PopoverContent>
          <span>Inline content</span>
        </PopoverContent>
      </Popover>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Inline" }));
    expect(await screen.findByText("Inline content")).toBeTruthy();
    expect(document.querySelector('[data-slot="drawer-popup"]')).toBeNull();
  });
});
