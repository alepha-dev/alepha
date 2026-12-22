import { CompletionContext } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import { createMarkdownExtensions } from "../codeMirrorSetup.ts";
import { createSlashCompletion } from "../slashCompletion.ts";

const source = createSlashCompletion(() => [
  { label: "Heading", hint: "##", insert: "## " },
  { label: "Code", hint: "```", insert: "```\n\n```", cursor: 4 },
]);

const stateOf = (doc: string) => {
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: createMarkdownExtensions({}),
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
};

const complete = (doc: string) =>
  source(new CompletionContext(stateOf(doc), doc.length, false));

describe("createSlashCompletion", () => {
  it("opens on a line that holds only a slash", () => {
    expect(complete("text\n\n/")?.options.map((it) => it.label)).toEqual([
      "Heading",
      "Code",
    ]);
  });

  it("narrows by label", () => {
    expect(complete("/co")?.options.map((it) => it.label)).toEqual(["Code"]);
    expect(complete("/zz")).toBeNull();
  });

  it("stays shut in a sentence, a path and a code block", () => {
    expect(complete("and/")).toBeNull();
    expect(complete("/a/b")).toBeNull();
    expect(complete("```\n/")).toBeNull();
  });

  it("replaces the slash and puts the cursor where the item says", () => {
    const view = new EditorView({ state: stateOf("text\n\n/co") });
    const result = source(new CompletionContext(view.state, 9, false))!;
    const { apply } = result.options[0];
    if (typeof apply !== "function") throw new Error("no apply");

    apply(view, result.options[0], result.from, 9);

    expect(view.state.doc.toString()).toBe("text\n\n```\n\n```");
    expect(view.state.selection.main.head).toBe(10);
    view.destroy();
  });
});
