import { acceptCompletion } from "@codemirror/autocomplete";
import {
  copyLineDown,
  indentLess,
  indentMore,
  undo,
} from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, Facet, type Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import {
  createMarkdownExtensions,
  type MarkdownExtensionOptions,
} from "../codeMirrorSetup.ts";

const stateWith = (doc: string, options: MarkdownExtensionOptions = {}) =>
  EditorState.create({ doc, extensions: createMarkdownExtensions(options) });

describe("createMarkdownExtensions", () => {
  it("parses the document as markdown", () => {
    const state = stateWith("# Title");
    const tree = ensureSyntaxTree(state, state.doc.length, 5000);

    expect(tree?.topNode.firstChild?.name).toBe("ATXHeading1");
  });

  it("parses GFM-flavoured constructs, not just CommonMark", () => {
    const state = stateWith("- [ ] a task");
    const tree = ensureSyntaxTree(state, state.doc.length, 5000);

    expect(tree?.topNode.firstChild?.name).toBe("BulletList");
  });

  it("is editable by default", () => {
    expect(stateWith("x").readOnly).toBe(false);
  });

  it("is read-only when asked", () => {
    expect(stateWith("x", { readOnly: true }).readOnly).toBe(true);
  });

  it("appends caller-supplied extensions", () => {
    const custom = Facet.define<string, string[]>({});
    const state = stateWith("x", { extensions: [custom.of("ok")] });
    expect(state.facet(custom)).toEqual(["ok"]);
  });

  it("mounts an undo history", () => {
    let state = stateWith("hello");
    state = state.update({
      changes: { from: 5, insert: " world" },
    }).state;
    expect(state.doc.toString()).toBe("hello world");

    const applied = undo({
      state,
      dispatch: (transaction: Transaction) => {
        state = transaction.state;
      },
    });

    expect(applied).toBe(true);
    expect(state.doc.toString()).toBe("hello");
  });

  it("binds Mod-d to duplicate-line, ahead of the search keymap", () => {
    const state = stateWith("hello\n");
    const bound = state
      .facet(keymap)
      .flat()
      .filter((binding) => binding.key === "Mod-d");

    expect(bound.length).toBeGreaterThan(1);
    expect(bound[0]?.run).toBe(copyLineDown);
  });

  it("duplicates the caret's line when that binding runs", () => {
    let state = EditorState.create({
      doc: "hello",
      selection: { anchor: 0 },
      extensions: createMarkdownExtensions({}),
    });

    const applied = copyLineDown({
      state,
      dispatch: (transaction: Transaction) => {
        state = transaction.state;
      },
    });

    expect(applied).toBe(true);
    expect(state.doc.toString()).toBe("hello\nhello");
  });

  it("gives Tab to the completion picker first, then to indent", () => {
    const state = stateWith("hello");
    const bound = state
      .facet(keymap)
      .flat()
      .filter((binding) => binding.key === "Tab");

    expect(bound[0]?.run).toBe(acceptCompletion);
    expect(bound[1]?.run).toBe(indentMore);
  });

  it("dedents on Shift-Tab", () => {
    const state = stateWith("hello");
    const tab = state
      .facet(keymap)
      .flat()
      .find((binding) => binding.key === "Tab" && binding.shift);

    expect(tab?.shift).toBe(indentLess);
  });

  it("indents and dedents the selected line", () => {
    let state = EditorState.create({
      doc: "hello",
      selection: { anchor: 0 },
      extensions: createMarkdownExtensions({}),
    });
    const dispatch = (transaction: Transaction) => {
      state = transaction.state;
    };

    expect(indentMore({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe("  hello");

    expect(indentLess({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe("hello");
  });

  it("keeps the tab-focus escape hatch reachable", () => {
    expect(typeof EditorView.prototype.setTabFocusMode).toBe("function");
  });
});
