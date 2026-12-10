import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MarkdownView } from "../MarkdownView.tsx";

/**
 * An ordered list keeps the number it was written with: "2." is a list that
 * starts at 2, so answering a choice by its number shows that number.
 */
describe("MarkdownView - ordered lists", () => {
  it("draws a list written from 3 from 3", () => {
    const { container } = render(<MarkdownView content={"3. a\n4. b"} />);

    const list = container.querySelector("ol");
    expect(list?.getAttribute("start")).toBe("3");
    expect(list?.querySelectorAll("li")).toHaveLength(2);
  });

  it("draws a bare 2. as 2.", () => {
    const { container } = render(<MarkdownView content="2." />);

    expect(container.querySelector("ol")?.getAttribute("start")).toBe("2");
  });

  it("writes no start on a list from 1", () => {
    const { container } = render(<MarkdownView content={"1. a\n2. b"} />);

    const list = container.querySelector("ol");
    expect(list).not.toBeNull();
    expect(list?.hasAttribute("start")).toBe(false);
  });

  it("keeps its own classes", () => {
    const { container } = render(<MarkdownView content="5. a" />);

    expect(container.querySelector("ol")?.className).toContain("list-decimal");
  });
});
