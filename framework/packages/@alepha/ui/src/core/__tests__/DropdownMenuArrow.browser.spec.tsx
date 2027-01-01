import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { Button } from "../Button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  type DropdownMenuContentProps,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../DropdownMenu.tsx";

/**
 * A desktop menu is centered on its trigger and points at it with an arrow,
 * unless its caller says otherwise; a submenu has none, and a long menu
 * scrolls inside the popup rather than clipping the arrow.
 */
describe("DropdownMenuContent, centered with an arrow", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
  });

  const open = async (props: Partial<DropdownMenuContentProps> = {}) => {
    render(
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button />}>Menu</DropdownMenuTrigger>
        <DropdownMenuContent data-testid="menu" {...props}>
          <DropdownMenuItem>Rename</DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>More</DropdownMenuSubTrigger>
            <DropdownMenuSubContent data-testid="submenu">
              <DropdownMenuItem>Archive</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    return await screen.findByTestId("menu");
  };

  it("is centered on its trigger, with an arrow, by default", async () => {
    const menu = await open();
    await waitFor(() => expect(menu.getAttribute("data-align")).toBe("center"));
    expect(
      menu.querySelector('[data-slot="dropdown-menu-arrow"]'),
    ).not.toBeNull();
  });

  it("keeps the align its caller names, and draws no arrow when told", async () => {
    const menu = await open({ align: "end", arrow: false });
    await waitFor(() => expect(menu.getAttribute("data-align")).toBe("end"));
    expect(menu.querySelector('[data-slot="dropdown-menu-arrow"]')).toBeNull();
  });

  it("scrolls its items inside the popup, not the popup that holds the arrow", async () => {
    const menu = await open();
    const scroll = menu.querySelector('[data-slot="dropdown-menu-scroll"]');
    expect(scroll?.className).toContain("overflow-y-auto");
    expect(menu.className).not.toContain("overflow-y-auto");
    expect(scroll?.textContent).toContain("Rename");
  });

  it("draws no arrow on a submenu", async () => {
    await open();
    fireEvent.click(screen.getByRole("menuitem", { name: "More" }));
    const submenu = await screen.findByTestId("submenu");
    expect(
      submenu.querySelector('[data-slot="dropdown-menu-arrow"]'),
    ).toBeNull();
  });
});
