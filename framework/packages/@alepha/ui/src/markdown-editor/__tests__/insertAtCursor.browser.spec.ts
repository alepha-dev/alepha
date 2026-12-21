import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

import { buildInsertion, uploadMarkdown } from "../insertAtCursor.ts";

describe("buildInsertion", () => {
  it("inserts at the caret, not at the start of the document", () => {
    const state = EditorState.create({
      doc: "hello world",
      selection: { anchor: 5 },
    });

    const spec = buildInsertion(state, "!");

    expect(spec.changes.from).toBe(5);
    expect(spec.changes.to).toBe(5);
    expect(spec.changes.insert).toBe("!");
  });

  it("leaves the caret after the inserted text", () => {
    const state = EditorState.create({ doc: "" });

    expect(buildInsertion(state, "xyz").selection.anchor).toBe(3);
  });

  it("replaces a selection rather than inserting beside it", () => {
    const state = EditorState.create({
      doc: "before after",
      selection: { anchor: 0, head: 6 },
    });

    const spec = buildInsertion(state, "![a](assets/a.webp)");

    expect(spec.changes.from).toBe(0);
    expect(spec.changes.to).toBe(6);
    expect(spec.changes.insert).toBe("![a](assets/a.webp)");
  });

  it("produces a spec that actually applies to the document", () => {
    const state = EditorState.create({
      doc: "see: ",
      selection: { anchor: 5 },
    });

    const next = state.update(
      buildInsertion(state, "![x](assets/x.webp)"),
    ).state;

    expect(next.doc.toString()).toBe("see: ![x](assets/x.webp)");
    expect(next.selection.main.anchor).toBe(24);
  });
});

describe("uploadMarkdown", () => {
  it("wraps a reference as an image", () => {
    expect(uploadMarkdown("a (1).png", "assets/a.png")).toBe(
      "![a 1.png](assets/a.png)",
    );
  });

  it("inserts the markdown an upload answers as it is", () => {
    expect(uploadMarkdown("a.png", { markdown: "![[#F12]]" })).toBe(
      "![[#F12]]",
    );
  });
});
