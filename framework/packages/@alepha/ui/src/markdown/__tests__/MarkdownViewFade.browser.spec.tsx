import { render } from "@testing-library/react";
import { describe, it } from "vitest";

import { MarkdownFade } from "../MarkdownFade.ts";
import { MarkdownFadeContext } from "../MarkdownFadeContext.ts";
import { MarkdownView } from "../MarkdownView.tsx";

/**
 * The words of a text being written fade in (#Q6601), each once, on a clock
 * the spec moves.
 */
describe("MarkdownView's new words", () => {
  const fadingIn = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>(".alepha-fade-in")].map((it) => [
      it.textContent,
      it.style.animationDelay,
    ]);

  const setup = (first = "") => {
    let now = 0;
    const fade = new MarkdownFade(() => now);
    const ui = (content: string) => (
      <MarkdownFadeContext.Provider value={fade}>
        <MarkdownView content={content} />
      </MarkdownFadeContext.Provider>
    );
    const view = render(ui(first));
    fade.still = false;
    return {
      view,
      fade,
      at: (time: number, content: string) => {
        now = time;
        view.rerender(ui(content));
      },
      // What each fading word mounted with.
      fading: () => fadingIn(view.container),
    };
  };

  it("fades in the words that were not there yet", ({ expect }) => {
    const { at, fading, view } = setup("Already here");
    expect(fading()).toEqual([]);

    at(0, "Already here and then more");
    expect(fading()).toEqual([
      ["and", "0ms"],
      ["then", "0ms"],
      ["more", "0ms"],
    ]);
    expect(view.container.textContent).toBe("Already here and then more");
  });

  it("does not replay the words around a mark that closes", ({ expect }) => {
    const { at, view } = setup();
    at(0, "The **deploy");
    at(100, "The **deploy** reads");
    const nodes = [...view.container.querySelectorAll(".alepha-fade-in")];
    at(200, "The **deploy** reads [the guide](https://example.app) first");

    // The same elements: their animation goes on.
    const after = [...view.container.querySelectorAll(".alepha-fade-in")];
    expect(after).toEqual(expect.arrayContaining([nodes.at(-1)]));
    expect(
      nodes.every((it) => it.isConnected || it.textContent === "**deploy"),
    ).toBe(true);
  });

  it("goes on from a word's age where the text is drawn again", ({
    expect,
  }) => {
    const { at, fade } = setup();
    at(0, "One");
    at(100, "One two");
    const moved = render(
      <MarkdownFadeContext.Provider value={fade}>
        <MarkdownView content="One two" />
      </MarkdownFadeContext.Provider>,
    );
    expect(fadingIn(moved.container)).toEqual([
      ["One", "-100ms"],
      ["two", "0ms"],
    ]);
  });

  it("fades a code block, a table, a link and a code span in one piece", ({
    expect,
  }) => {
    const { at, fading } = setup();
    at(
      0,
      "Run `yarn build` or [the guide](https://example.app).\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n| - | - |\n| c | d |",
    );
    expect(fading().map(([text]) => text?.trim())).toEqual([
      "Run",
      "yarn build",
      "or",
      "the guide",
      ".",
      "const a = 1;",
      expect.stringContaining("a"),
    ]);
  });

  it("goes back to plain text once a paragraph's words are all in", ({
    expect,
  }) => {
    const { at, view } = setup();
    at(0, "First paragraph.");
    at(400, "First paragraph.\n\nSecond one.");

    const [first, second] = view.container.querySelectorAll("p");
    expect(first.children).toHaveLength(0);
    expect(second.children).toHaveLength(2);
  });

  it("keeps a link's element once the words around it are all in", ({
    expect,
  }) => {
    const { at, view } = setup();
    const text = "Read all of [the guide](https://example.app) first.";
    at(0, text);
    const link = view.container.querySelector("a");
    expect(link).not.toBeNull();
    at(400, `${text}\n\nMore.`);

    expect(view.container.querySelectorAll("p")[0].children).toHaveLength(1);
    expect(view.container.querySelector("a")).toBe(link);
  });

  it("draws a text with nothing around it as it always did", ({ expect }) => {
    const view = render(<MarkdownView content="Plain **text** here" />);
    expect(view.container.querySelector("p")?.innerHTML).toBe(
      "Plain <strong>text</strong> here",
    );
  });
});
