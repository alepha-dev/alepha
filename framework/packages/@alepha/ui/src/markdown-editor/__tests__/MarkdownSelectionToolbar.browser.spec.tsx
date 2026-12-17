import type { EditorView } from "@codemirror/view";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MarkdownSelectionToolbar } from "../MarkdownSelectionToolbar.tsx";

describe("MarkdownSelectionToolbar", () => {
  let alepha: Alepha | undefined;

  beforeEach(() => {
    // alepha-allow no-vi-mock: the toolbar's show delay is a window setTimeout inside a React component, not a DateTimeProvider timer
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await alepha?.stop();
    alepha = undefined;
  });

  const stubView = (
    editor: HTMLElement,
    range: { from: number; to: number; empty: boolean },
  ) =>
    ({
      dom: editor,
      hasFocus: true,
      state: { selection: { main: range } },
      coordsAtPos: () => ({ left: 10, right: 40, top: 60, bottom: 80 }),
    }) as unknown as EditorView;

  const mount = async () => {
    alepha = Alepha.create().with(AlephaLogger).with(AlephaReactI18n);
    await alepha.start();

    const editor = document.createElement("div");
    document.body.append(editor);
    const range = { from: 0, to: 4, empty: true };

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <MarkdownSelectionToolbar view={stubView(editor, range)} />
      </AlephaContext.Provider>,
    );

    expect(screen.queryByTestId("markdown-selection-toolbar")).toBeNull();

    const selectionGrows = () =>
      act(() => {
        range.empty = false;
        document.dispatchEvent(new Event("selectionchange"));
      });

    return { editor, view, selectionGrows };
  };

  const bar = () => screen.queryByTestId("markdown-selection-toolbar");

  it("stays hidden for the whole drag, and appears a beat after the release", async () => {
    const { editor, selectionGrows } = await mount();

    fireEvent.pointerDown(editor);
    selectionGrows();
    selectionGrows();
    selectionGrows();
    expect(bar()).toBeNull();

    fireEvent.pointerUp(document);
    expect(bar()).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(bar()).not.toBeNull();
  });

  it("resolves a drag that is released outside the editor", async () => {
    const { editor, selectionGrows } = await mount();
    const elsewhere = document.createElement("div");
    document.body.append(elsewhere);

    fireEvent.pointerDown(editor);
    selectionGrows();
    fireEvent.pointerUp(elsewhere);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(bar()).not.toBeNull();
  });

  it("shows on a keyboard selection with no pointer event at all", async () => {
    const { selectionGrows } = await mount();

    selectionGrows();

    expect(bar()).not.toBeNull();
  });

  it("keeps following a standing selection through a scroll", async () => {
    const { editor, selectionGrows } = await mount();

    fireEvent.pointerDown(editor);
    selectionGrows();
    fireEvent.pointerUp(document);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(bar()).not.toBeNull();

    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(bar()).not.toBeNull();
  });

  it("does not hide itself when the press lands on one of its own buttons", async () => {
    const { editor, selectionGrows } = await mount();

    fireEvent.pointerDown(editor);
    selectionGrows();
    fireEvent.pointerUp(document);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    const bold = screen.getByRole("button", { name: "Bold" });
    fireEvent.pointerDown(bold);

    expect(bar()).not.toBeNull();
  });
});
