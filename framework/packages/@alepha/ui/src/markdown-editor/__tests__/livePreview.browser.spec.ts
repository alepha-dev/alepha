import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";

import { createMarkdownExtensions } from "../codeMirrorSetup.ts";
import { LiveBlockStore } from "../live/LiveBlockStore.ts";
import { livePreview } from "../live/livePreview.ts";
import type { LivePreviewOptions } from "../live/LivePreviewOptions.ts";
import { tableCellOffset } from "../live/tableCellOffset.ts";

const views: EditorView[] = [];

const mount = (doc: string, options: LivePreviewOptions = {}) => {
  const parent = document.createElement("div");
  document.body.append(parent);
  const store = new LiveBlockStore();
  const state = EditorState.create({
    doc,
    extensions: [
      createMarkdownExtensions({ highlight: false }),
      livePreview(store, () => options),
    ],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const view = new EditorView({ parent, state });
  views.push(view);
  return { view, store, lines: () => linesOf(view) };
};

/**
 * What a reader sees, line by line.
 */
const linesOf = (view: EditorView): string[] =>
  Array.from(view.contentDOM.querySelectorAll(".cm-line")).map(
    (line) => line.textContent ?? "",
  );

/**
 * The editor in use with the cursor at `at`. The focus reaches the state on
 * a timer, as in a browser.
 */
const editAt = async (view: EditorView, at: number) => {
  view.focus();
  view.dispatch({ selection: { anchor: at } });
  await new Promise((resolve) => setTimeout(resolve, 30));
};

afterEach(() => {
  for (const view of views.splice(0)) {
    view.dom.parentElement?.remove();
    view.destroy();
  }
});

describe("livePreview", () => {
  it("hides the markdown of headings, emphasis, code and quotes", () => {
    const { lines } = mount(
      "## Cost\n\nIt is **bold**, *soft*, ~~gone~~ and `code`.\n\n> quoted",
    );

    expect(lines()).toEqual([
      "Cost",
      "",
      "It is bold, soft, gone and code.",
      "",
      "quoted",
    ]);
  });

  it("shows the markdown of the cursor's line, and of that line only", async () => {
    const doc = "## Cost\n\nIt is **bold**.";
    const { view, lines } = mount(doc);

    await editAt(view, doc.length);
    expect(lines()).toEqual(["Cost", "", "It is **bold**."]);

    view.dispatch({ selection: { anchor: 0 } });
    expect(lines()).toEqual(["## Cost", "", "It is bold."]);
  });

  it("shows no markdown in an editor nobody is in", () => {
    const { lines } = mount("# Title");
    expect(lines()).toEqual(["Title"]);
  });

  it("leaves the text as it was, whatever is shown", async () => {
    const doc =
      "Title\n=====\n\n* one\n    - two\n\n1) three\n\n***\n\n| a|b |\n|--|--|\n|1 | 2|\n\n~~~\nx\n~~~\n\ntrailing  \n";
    const { view } = mount(doc);

    for (let at = 0; at <= doc.length; at += 3) await editAt(view, at);

    expect(view.state.doc.toString()).toBe(doc);
  }, 20_000);

  it("draws bullets, keeps numbers, and indents by depth", () => {
    const { view, lines } = mount("- one\n  - two\n\n1. first");

    expect(lines()).toEqual(["•one", "•two", "", "1. first"]);
    const items = view.contentDOM.querySelectorAll<HTMLElement>(
      ".alepha-live-item-first",
    );
    expect(
      Array.from(items).map((item) =>
        item.style.getPropertyValue("--alepha-live-depth").trim(),
      ),
    ).toEqual(["1", "2", "1"]);
  });

  it("ticks a task in the text", () => {
    const { view } = mount("- [ ] ship it\n- [x] done");
    const boxes = view.contentDOM.querySelectorAll<HTMLInputElement>(
      "input[type=checkbox]",
    );
    expect(Array.from(boxes).map((box) => box.checked)).toEqual([false, true]);
    expect(boxes[0].getAttribute("aria-label")).toBe("ship it");

    boxes[0].click();

    expect(view.state.doc.toString()).toBe("- [x] ship it\n- [x] done");
  });

  it("draws a link as a link, and drops a script URL", () => {
    const { view, lines } = mount(
      "See [the docs](https://example.app/a) or https://example.app/b, not [this](javascript:alert)",
    );

    expect(lines()).toEqual([
      "See the docs or https://example.app/b, not this",
    ]);
    expect(
      Array.from(view.contentDOM.querySelectorAll("a")).map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual(["https://example.app/a", "https://example.app/b", ""]);
  });

  it("draws the app's references through resolve, and none in code", () => {
    const { view, lines } = mount(
      "See [[#1]] First, then `[[#1]]`\n\n```\n[[#1]]\n```\n\n![[#2]]",
      {
        references: /!?\[\[[^\]\n]+\]\]/g,
        resolve: (markdown) =>
          markdown
            .replace("![[#2]]", "![a graph](/files/2)")
            .replace("[[#1]] First", "[First](/items/1)"),
      },
    );

    expect(lines()).toEqual([
      "See First, then [[#1]]",
      "",
      "",
      "[[#1]]",
      "",
      "",
      "",
    ]);
    expect(view.contentDOM.querySelector("a")?.getAttribute("href")).toBe(
      "/items/1",
    );
    expect(
      view.contentDOM.querySelector(".alepha-live-image")?.getAttribute("src"),
    ).toBe("/files/2");
  });

  it("hands tables, diagrams and embeds to React, until the cursor is in one", async () => {
    const table = "| a | b |\n| - | - |\n| 1 | 2 |";
    const diagram = "```mermaid\nflowchart TD\n  A --> B\n```";
    const { view, store, lines } = mount(
      `${table}\n\n${diagram}\n\n![[#5]]\n\ntext`,
      { renderBlock: (line) => (line === "![[#5]]" ? "drawn" : undefined) },
    );

    expect(store.snapshot().map((block) => block.source)).toEqual([
      table,
      diagram,
      "![[#5]]",
    ]);

    await editAt(view, 3);
    expect(store.snapshot()).toHaveLength(2);
    expect(lines().slice(0, 3).join("\n")).toBe(table);
  });

  it("leaves a mermaid fence that is still being written as text", () => {
    const { store } = mount("```mermaid\nflowchart TD");
    expect(store.snapshot()).toEqual([]);
  });

  it("covers a spoiler", () => {
    const { view } = mount("the end: ||he wins||");
    expect(
      view.contentDOM.querySelector(".alepha-live-spoiler")?.textContent,
    ).toBe("he wins");
  });

  it("does not take the cursor when a link is pressed", async () => {
    const { view } = mount("first\n\n[docs](/docs)");
    await editAt(view, 0);
    const anchor = view.contentDOM.querySelector("a")!;
    const press = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });

    anchor.dispatchEvent(press);

    expect(press.defaultPrevented).toBe(true);
    expect(view.state.selection.main.head).toBe(0);
  });
});

describe("tableCellOffset", () => {
  it("finds the text of a cell, past an escaped pipe", () => {
    const row = "| a \\| b | second |";
    expect(row.slice(tableCellOffset(row, 0))).toBe("a \\| b | second |");
    expect(row.slice(tableCellOffset(row, 1))).toBe("second |");
    expect("a | b".slice(tableCellOffset("a | b", 1))).toBe("b");
  });
});
