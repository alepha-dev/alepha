import { render as rtlRender, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import MarkdownEditorInner from "../MarkdownEditorInner.client.tsx";

const render = (ui: ReactNode) =>
  rtlRender(
    <AlephaContext.Provider value={Alepha.create().with(AlephaLogger)}>
      {ui}
    </AlephaContext.Provider>,
  );

describe("MarkdownEditorInner mode toggle", () => {
  it("renders formatted markdown in view mode", () => {
    render(
      <MarkdownEditorInner value="# Hello" onChange={() => {}} mode="view" />,
    );

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Hello");
  });

  it("defaults to view mode when no mode is given", () => {
    render(<MarkdownEditorInner value="# Hello" onChange={() => {}} />);

    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });

  it("renders no formatted output in edit mode", () => {
    const { container } = render(
      <MarkdownEditorInner value="# Hello" onChange={() => {}} mode="edit" />,
    );

    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(container.querySelector(".alepha-md-edit")).toBeTruthy();
  });

  it("renders the editor and its preview side by side in both mode", () => {
    const { container } = render(
      <MarkdownEditorInner value="# Hello" onChange={() => {}} mode="both" />,
    );
    const both = container.querySelector('[data-slot="markdown-both"]');
    expect(both).not.toBeNull();
    expect(both!.querySelector(".alepha-md-edit")).not.toBeNull();
    expect(both!.querySelector(".alepha-md-view")?.textContent).toContain(
      "Hello",
    );
  });

  it("forwards custom editClassName and viewClassName to the panes", () => {
    const { container } = render(
      <MarkdownEditorInner
        value="# Hello"
        onChange={() => {}}
        mode="both"
        editClassName="custom-edit"
        viewClassName="custom-view"
      />,
    );
    expect(container.querySelector(".alepha-md-edit.custom-edit")).toBeTruthy();
    expect(container.querySelector(".alepha-md-view.custom-view")).toBeTruthy();
  });

  it("renders viewContent, not value, in view mode", () => {
    render(
      <MarkdownEditorInner
        value="[[#D3]]"
        viewContent="[Some Doc](/acme/docs/3)"
        onChange={() => {}}
        mode="view"
      />,
    );

    const link = screen.getByRole("link", { name: "Some Doc" });
    expect(link.getAttribute("href")).toBe("/acme/docs/3");
  });

  it("edits the raw value even when viewContent is supplied", () => {
    const { container } = render(
      <MarkdownEditorInner
        value="[[#D3]]"
        viewContent="[Some Doc](/acme/docs/3)"
        onChange={() => {}}
        mode="edit"
      />,
    );

    expect(screen.queryByRole("link")).toBeNull();
    expect(container.querySelector(".alepha-md-edit")).toBeTruthy();
  });

  it("renders an empty document without crashing", () => {
    render(<MarkdownEditorInner value="" onChange={() => {}} mode="view" />);

    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("keeps the frame in the default variant and drops it when bare", () => {
    const { container: framed } = render(
      <MarkdownEditorInner value="x" onChange={() => {}} mode="view" />,
    );
    expect(framed.querySelector(".alepha-md-view")?.className).toContain(
      "border",
    );

    const { container: bare } = render(
      <MarkdownEditorInner
        value="x"
        onChange={() => {}}
        mode="view"
        variant="bare"
      />,
    );
    expect(bare.querySelector(".alepha-md-view")?.className).not.toContain(
      "border",
    );
  });

  it("gives the editable frame an input hover line and focus ring", () => {
    const { container: framed } = render(
      <MarkdownEditorInner value="x" onChange={() => {}} mode="edit" />,
    );
    const edit = framed.querySelector(".alepha-md-edit")!.className.split(" ");
    expect(edit).toContain("hover:border-border-hover");
    expect(edit).toContain("focus-within:border-ring");
    expect(edit).toContain("focus-within:ring-3");

    const { container: view } = render(
      <MarkdownEditorInner value="x" onChange={() => {}} mode="view" />,
    );
    expect(view.querySelector(".alepha-md-view")!.className).not.toContain(
      "focus-within",
    );

    const { container: bare } = render(
      <MarkdownEditorInner
        value="x"
        onChange={() => {}}
        mode="edit"
        variant="bare"
      />,
    );
    expect(bare.querySelector(".alepha-md-edit")!.className).not.toContain(
      "hover:",
    );
  });
});
