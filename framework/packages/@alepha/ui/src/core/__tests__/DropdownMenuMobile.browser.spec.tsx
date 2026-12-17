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
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../DropdownMenu.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../Tooltip.tsx";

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

describe("DropdownMenu (mobile bottom sheet drawer)", () => {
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

  it("renders a bottom-sheet Drawer with swipe handle on mobile and closes on item click", async () => {
    stubMobileMedia(true);
    const calls: string[] = [];

    render(
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button />}>Account</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-80">
          <DropdownMenuGroup>
            <DropdownMenuLabel>user@alepha.dev</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => calls.push("profile")}>
              User Account
              <DropdownMenuShortcut>⌘P</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem
              closeOnClick={false}
              onClick={() => calls.push("stay")}
            >
              Stay Open
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => calls.push("logout")}
            >
              Logout
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Account" }));

    const menu = await screen.findByRole("menu");
    expect(menu).toBeTruthy();
    expect(
      document.querySelector('[data-slot="drawer-swipe-handle"]'),
    ).toBeTruthy();
    // Shortcuts are omitted on touch phones.
    expect(screen.queryByText("⌘P")).toBeNull();

    // closeOnClick={false} keeps the drawer open.
    fireEvent.click(screen.getByRole("menuitem", { name: "Stay Open" }));
    expect(calls).toEqual(["stay"]);
    expect(screen.getByRole("menu")).toBeTruthy();

    // Normal item click closes the drawer.
    fireEvent.click(screen.getByRole("menuitem", { name: "User Account" }));
    expect(calls).toEqual(["stay", "profile"]);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("opens DropdownMenuSub as a stacked nested Drawer and closes the whole stack on selection", async () => {
    stubMobileMedia(true);
    const picked: string[] = [];

    const Harness = () => {
      const [mode, setMode] = useState("dark");
      return (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button />}>Menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Display Mode</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={mode}
                  onValueChange={(next: string) => {
                    setMode(next);
                    picked.push(next);
                  }}
                >
                  <DropdownMenuRadioItem value="system" closeOnClick>
                    System
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="dark" closeOnClick>
                    Dark
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="light" closeOnClick>
                    Light
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      );
    };

    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    const subTrigger = await screen.findByRole("menuitem", {
      name: "Display Mode",
    });

    fireEvent.click(subTrigger);
    const lightOption = await screen.findByRole("menuitemradio", {
      name: "Light",
    });
    const darkOption = screen.getByRole("menuitemradio", { name: "Dark" });
    expect(darkOption.getAttribute("aria-checked")).toBe("true");
    expect(lightOption.getAttribute("aria-checked")).toBe("false");
    // Two stacked drawers are open (root + nested submenu).
    expect(document.querySelectorAll('[data-slot="drawer-popup"]').length).toBe(
      2,
    );

    fireEvent.click(lightOption);
    expect(picked).toEqual(["light"]);
    await waitFor(() => expect(screen.queryAllByRole("menu")).toHaveLength(0));
  });

  it("supports CheckboxItem toggle, render prop links, and TooltipTrigger composition on mobile", async () => {
    stubMobileMedia(true);
    const events: string[] = [];

    const Harness = () => {
      const [checked, setChecked] = useState(false);
      return (
        <TooltipProvider>
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger
                render={
                  <DropdownMenuTrigger
                    render={<Button aria-label="Notifications" />}
                  />
                }
              >
                Bell
              </TooltipTrigger>
              <TooltipContent>Notifications</TooltipContent>
            </Tooltip>
            <DropdownMenuContent>
              <DropdownMenuCheckboxItem
                checked={checked}
                onCheckedChange={(next) => {
                  setChecked(next);
                  events.push(`checked:${next}`);
                }}
              >
                Show archived
              </DropdownMenuCheckboxItem>
              <DropdownMenuItem
                render={
                  <a
                    href="#admin"
                    onClick={(e) => {
                      e.preventDefault();
                      events.push("link");
                    }}
                  />
                }
              >
                Admin Panel
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TooltipProvider>
      );
    };

    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
    const checkbox = await screen.findByRole("menuitemcheckbox", {
      name: "Show archived",
    });
    expect(checkbox.getAttribute("aria-checked")).toBe("false");

    // Multi-toggle checkbox with onCheckedChange stays open.
    fireEvent.click(checkbox);
    expect(events).toEqual(["checked:true"]);
    expect(checkbox.getAttribute("aria-checked")).toBe("true");

    // Custom render element renders as anchor and fires its handler.
    const adminLink = screen.getByRole("menuitem", { name: "Admin Panel" });
    expect(adminLink.tagName).toBe("A");
    fireEvent.click(adminLink);
    expect(events).toEqual(["checked:true", "link"]);
  });

  it("keeps the anchored Menu primitive when mobile='menu' is set or on desktop", async () => {
    stubMobileMedia(true);
    render(
      <DropdownMenu mobile="menu">
        <DropdownMenuTrigger render={<Button />}>Anchored</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Action</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Anchored" }));
    expect(
      await screen.findByRole("menuitem", { name: "Action" }),
    ).toBeTruthy();
    expect(document.querySelector('[data-slot="drawer-popup"]')).toBeNull();
  });
});
