import { I18n } from "@lore/core/web";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { codeQuote } from "./codeQuote.ts";
import CodeViewer, { type CodeViewerProps } from "./CodeViewer.tsx";

/**
 * The one file viewer (#E257): its age stripe and its blame are the same
 * runs of lines, a quest in focus dims the others, and lines select by click
 * and Shift.
 */
const NEW = "a".repeat(40);
const OLD = "b".repeat(40);
const PARENT = "c".repeat(40);

class Routes {
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
}

const commit = (sha: string, subject: string) => ({
  sha,
  subject,
  authorName: "Ada",
  authorEmail: "ada@example.com",
  authoredAt: 1_700_000_000,
  committedAt: 1_700_000_000,
  parents: [PARENT],
  quests: sha === OLD ? [{ number: 9, title: "Old", status: "completed" }] : [],
});

const blame: NonNullable<CodeViewerProps["blame"]> = {
  revision: { name: "main", kind: "branch", sha: NEW },
  path: "g.ts",
  status: "ready",
  ranges: [
    { startLine: 1, endLine: 2, commitSha: OLD, originalPath: "f.ts" },
    { startLine: 3, endLine: 3, commitSha: NEW, originalPath: "g.ts" },
  ],
  commits: [commit(OLD, "feat: old work (#Q9)"), commit(NEW, "new work")],
};

const TEXT = "const a = 1;\n/* one\ntwo */\n";

describe("CodeViewer", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha;

  beforeEach(async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
  });

  afterEach(async () => {
    cleanup();
    await alepha.stop();
  });

  const ranges: Array<[number, number] | undefined> = [];
  const Harness = (props: Partial<CodeViewerProps>) => {
    const [selected, setSelected] = useState<[number, number] | undefined>();
    return (
      <CodeViewer
        path="g.ts"
        text={TEXT}
        projectSlug="acme"
        {...props}
        selected={selected}
        onSelect={(range) => {
          ranges.push(range);
          setSelected(range);
        }}
      />
    );
  };
  const mount = (props: Partial<CodeViewerProps> = {}) =>
    render(
      <AlephaContext.Provider value={alepha}>
        <Harness {...props} />
      </AlephaContext.Provider>,
    );
  const lines = () => [
    ...screen
      .getByTestId("code-lines")
      .querySelectorAll<HTMLElement>("[data-line]"),
  ];

  it("numbers and highlights each line, a comment on both of its lines", ({
    expect,
  }) => {
    mount();
    expect(lines()).toHaveLength(3);
    expect(lines()[0]?.querySelector(".hljs-keyword")?.textContent).toBe(
      "const",
    );
    expect(lines()[2]?.querySelector(".hljs-comment")?.textContent).toBe(
      "two */",
    );
  });

  it("draws a stripe from the blame, says why a line is there on hover, and widens into blame", ({
    expect,
  }) => {
    const { rerender } = mount({ blame });
    const [first] = lines();
    const stripe = first!.querySelector("a")!;
    expect(stripe.getAttribute("href")).toBe(`/acme/code/commit/${OLD}`);
    expect(first!.textContent).not.toContain("old work");
    fireEvent.mouseEnter(stripe);
    const card = screen.getByTestId("code-line-card");
    expect(card.textContent).toContain("#Q9");
    expect(card.textContent).toContain("old work");
    fireEvent.mouseLeave(stripe);
    expect(screen.queryByTestId("code-line-card")).toBeNull();

    rerender(
      <AlephaContext.Provider value={alepha}>
        <Harness blame={blame} wide />
      </AlephaContext.Provider>,
    );
    // Once per run of lines, not once per line.
    expect(screen.getAllByText("old work")).toHaveLength(1);
    expect(
      screen
        .getAllByLabelText("Blame before this commit")[0]
        ?.getAttribute("href"),
    ).toBe(`/acme/code/blob/${PARENT}/f.ts?blame=true`);
  });

  it("keeps a quest's lines lit and dims the others", ({ expect }) => {
    mount({ blame, focusQuest: 9 });
    expect(lines().map((it) => it.dataset.focus)).toEqual([
      "lit",
      "lit",
      "dim",
    ]);
  });

  it("selects a line, extends with Shift both ways, and clears on a second click", ({
    expect,
  }) => {
    ranges.length = 0;
    const asked: unknown[] = [];
    mount({ onAsk: (range) => asked.push(range) });
    const number = (n: number) => screen.getByRole("link", { name: String(n) });
    expect(screen.queryByTestId("code-selection")).toBeNull();
    fireEvent.click(number(2));
    fireEvent.click(number(3), { shiftKey: true });
    fireEvent.click(number(1), { shiftKey: true });
    expect(ranges).toEqual([
      [2, 2],
      [2, 3],
      [1, 3],
    ]);
    expect(lines().every((it) => it.hasAttribute("data-selected"))).toBe(true);
    expect(screen.getByTestId("code-selection").textContent).toContain("L1-3");
    // Only what this place offers.
    expect(screen.queryByText("Quest")).toBeNull();
    fireEvent.click(screen.getByText("Ask Lore"));
    expect(asked).toEqual([[1, 3]]);
    fireEvent.click(number(2));
    fireEvent.click(number(2));
    expect(ranges.at(-1)).toBeUndefined();
    expect(screen.queryByTestId("code-selection")).toBeNull();
  });
});

describe("codeQuote", () => {
  it("fences the lines past any fence they hold, and links where they are", ({
    expect,
  }) => {
    expect(
      codeQuote({
        path: "a.md",
        text: "x\n```\ny\n```\n",
        range: [2, 4],
        href: "/acme/code/blob/main/a.md#L2-L4",
      }),
    ).toBe(
      "[a.md L2-4](/acme/code/blob/main/a.md#L2-L4)\n\n````markdown\n```\ny\n```\n````",
    );
  });

  it("says a long passage is cut", ({ expect }) => {
    const text = Array.from({ length: 100 }, (_, i) => `l${i}`).join("\n");
    const quoted = codeQuote({ path: "a.txt", text, range: [1, 100] });
    expect(quoted.split("\n").slice(-3)).toEqual(["l59", "...", "```"]);
  });
});
