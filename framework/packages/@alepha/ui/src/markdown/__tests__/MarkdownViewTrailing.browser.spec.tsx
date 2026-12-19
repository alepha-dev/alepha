import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MarkdownView } from "../MarkdownView.tsx";

describe("MarkdownView - trailing", () => {
  it("appends the trailing node inline inside the last paragraph", () => {
    const { container } = render(
      <MarkdownView
        content={"First paragraph\n\nSecond paragraph"}
        trailing={<span data-testid="marker">(edited)</span>}
      />,
    );

    const paragraphs = container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]?.textContent).toBe("First paragraph");
    expect(
      paragraphs[1]?.querySelector('[data-testid="marker"]')?.textContent,
    ).toBe("(edited)");
    expect(
      container.querySelector('[data-slot="markdown-trailing-block"]'),
    ).toBeNull();
  });

  it("renders the trailing node in a trailing block after non-paragraph blocks", () => {
    const { container } = render(
      <MarkdownView
        content={"```ts\nconst x = 1;\n```"}
        trailing={<span data-testid="marker">(edited)</span>}
      />,
    );

    const block = container.querySelector(
      '[data-slot="markdown-trailing-block"]',
    );
    expect(block?.querySelector('[data-testid="marker"]')?.textContent).toBe(
      "(edited)",
    );
  });
});
