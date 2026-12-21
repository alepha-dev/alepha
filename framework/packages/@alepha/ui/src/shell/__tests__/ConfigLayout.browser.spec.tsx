import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { expectAccessible } from "alepha/testing/react";
import { afterEach, describe, expect, it } from "vitest";

import { ConfigLayout } from "../ConfigLayout.tsx";
import { ConfigSection } from "../ConfigSection.tsx";

describe("ConfigLayout", () => {
  afterEach(() => {
    cleanup();
  });

  it("draws the way back, the identity header, the sections and a pinned save bar", async () => {
    let back = 0;
    render(
      <ConfigLayout
        data-testid="page"
        back={{ label: "Bots", href: "/bots", onClick: () => back++ }}
        identity={<span data-testid="avatar" />}
        title="Jarvis"
        subtitle="@jarvis"
        badges={<span data-testid="badge">custom</span>}
        actions={<button type="button">Delete</button>}
        footer={<button type="submit">Save</button>}
      >
        <ConfigSection
          title="Engine"
          description="Where it runs."
          data-testid="engine"
        >
          <label>
            Host
            <input />
          </label>
        </ConfigSection>
        <ConfigSection title="Persona">
          <p>Playbook</p>
        </ConfigSection>
      </ConfigLayout>,
    );

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Jarvis",
    );
    expect(screen.getByText("@jarvis")).toBeTruthy();
    expect(screen.getByTestId("avatar")).toBeTruthy();
    expect(screen.getByTestId("badge")).toBeTruthy();
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((it) => it.textContent),
    ).toEqual(["Engine", "Persona"]);
    expect(screen.getByTestId("engine").textContent).toContain(
      "Where it runs.",
    );

    // A real link, followed in place on a plain click.
    const link = screen.getByRole("link", { name: "Bots" });
    expect(link.getAttribute("href")).toBe("/bots");
    fireEvent.click(link);
    expect(back).toBe(1);
    // A modified click is the browser's.
    fireEvent.click(link, { ctrlKey: true });
    expect(back).toBe(1);

    const footer = document.querySelector(
      '[data-slot="config-layout-footer"]',
    ) as HTMLElement;
    expect(footer.className).toContain("sticky");
    expect(footer.className).toContain("bottom-0");
    expect(footer.textContent).toBe("Save");

    await expectAccessible();
  });

  it("stands a skeleton in for the first load, and a way back for a missing thing", () => {
    const { rerender } = render(<ConfigLayout title="Jarvis" loading />);
    expect(
      document
        .querySelector('[data-slot="config-layout"]')
        ?.hasAttribute("data-loading"),
    ).toBe(true);
    expect(screen.queryByRole("heading")).toBeNull();

    let back = 0;
    rerender(
      <ConfigLayout
        title="Jarvis"
        notFound={{
          message: "No such bot.",
          backLabel: "All bots",
          onBack: () => back++,
        }}
      />,
    );
    expect(screen.getByText("No such bot.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "All bots" }));
    expect(back).toBe(1);
  });
});
