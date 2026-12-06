import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MarkdownView } from "../MarkdownView.tsx";

/**
 * A link drawn by a custom `renderLink` keeps the look of every other link
 * of the prose: the renderer is handed the default link's classes, so an app
 * routing its own paths does not lose the underline, nor copy its classes.
 */
describe("MarkdownView links", () => {
  it("hands a custom renderer the default link's classes", () => {
    render(<MarkdownView content="[the default](/a)" />);
    const fallback = screen.getByRole("link", { name: "the default" });

    render(
      <MarkdownView
        content="[the custom](/b)"
        renderLink={(link) => (
          <a href={link.href} className={link.className} data-custom="">
            {link.children}
          </a>
        )}
      />,
    );
    const custom = screen.getByRole("link", { name: "the custom" });

    expect(custom.hasAttribute("data-custom")).toBe(true);
    expect(custom.className).toBe(fallback.className);
    expect(custom.className).toContain("underline");
    expect(custom.className).toContain("hover:decoration-current");
  });

  // A link is blue (the `--link` token), and stays blue on hover: hover only
  // solidifies and thickens the underline, which takes `currentColor`.
  it("draws a link in the link colour, kept on hover", () => {
    render(<MarkdownView content="[a link](https://example.app)" />);
    const classes = screen
      .getByRole("link", { name: "a link" })
      .className.split(/\s+/);

    expect(classes).toContain("text-link");
    expect(classes).toContain("decoration-current/40");
    expect(classes).toContain("hover:decoration-1");
    expect(classes.filter((c) => c.startsWith("hover:text-"))).toEqual([]);
  });
});
