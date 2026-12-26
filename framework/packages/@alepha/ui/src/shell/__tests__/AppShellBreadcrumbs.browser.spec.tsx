import { cleanup, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { expectAccessible, setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppShell } from "../AppShell.tsx";

describe("AppShell breadcrumbs (#Q5637)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("renders non-last href-less crumbs as an inert muted span without aria-current=page", async () => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();

    const ui = render(
      <AlephaContext.Provider value={alepha}>
        <AppShell
          breadcrumbs={[
            { label: "Acme", href: "/acme" },
            { label: "Chat" },
            { label: "general" },
          ]}
        >
          <div />
        </AppShell>
      </AlephaContext.Provider>,
    );

    const nav = screen.getByRole("navigation", { name: "breadcrumb" });

    // First crumb is a real link.
    const rootLink = screen.getByRole("link", { name: "Acme" });
    expect(rootLink.getAttribute("href")).toBe("/acme");
    expect(rootLink.getAttribute("data-slot")).toBe("breadcrumb-link");

    // Middle href-less crumb is an inert span inheriting muted-foreground,
    // never a link or a duplicate BreadcrumbPage (`aria-current="page"`).
    const middle = screen.getByText("Chat");
    expect(middle.tagName).toBe("SPAN");
    expect(middle.className).toContain("truncate");
    expect(middle.getAttribute("data-slot")).toBeNull();
    expect(middle.getAttribute("aria-current")).toBeNull();
    expect(middle.getAttribute("role")).toBeNull();
    expect(middle.closest("a")).toBeNull();

    // Only the final crumb carries `aria-current="page"` and `breadcrumb-page`.
    const leaf = screen.getByText("general");
    expect(leaf.getAttribute("data-slot")).toBe("breadcrumb-page");
    expect(leaf.getAttribute("aria-current")).toBe("page");
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(nav.querySelectorAll('[data-slot="breadcrumb-page"]')).toHaveLength(
      1,
    );

    await expectAccessible(ui.container);
  });

  it("draws a crumb's `before` in its item, outside the link and the current page", async () => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    await alepha.start();

    const ui = render(
      <AlephaContext.Provider value={alepha}>
        <AppShell
          breadcrumbs={[
            {
              label: "Acme",
              href: "/acme",
              before: <button type="button">Switch</button>,
            },
            {
              label: "general",
              before: <button type="button">Pick</button>,
            },
          ]}
        >
          <div />
        </AppShell>
      </AlephaContext.Provider>,
    );

    const link = screen.getByRole("link", { name: "Acme" });
    const onLink = screen.getByRole("button", { name: "Switch" });
    expect(onLink.closest("a")).toBeNull();
    expect(onLink.closest("li")).toBe(link.closest("li"));
    expect(onLink.nextElementSibling).toBe(link);

    const leaf = screen.getByText("general");
    const onLeaf = screen.getByRole("button", { name: "Pick" });
    expect(leaf.contains(onLeaf)).toBe(false);
    expect(onLeaf.nextElementSibling).toBe(leaf);

    await expectAccessible(ui.container);
  });
});
