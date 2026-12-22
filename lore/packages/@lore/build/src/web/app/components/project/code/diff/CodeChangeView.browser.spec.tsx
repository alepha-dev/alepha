import { virtualClientFake } from "@lore/core/testing";
import { I18n } from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { BuildI18n } from "../../../../services/BuildI18n.ts";
import CodeChangeView, { type CodeChangeViewProps } from "./CodeChangeView.tsx";
import type { DiffFile } from "./diffFiles.ts";

/**
 * A diff to read (#Q4135, #Q6143, #Q6151): the changed files beside it,
 * hunks with their numbers and anchors in one column or two, the context
 * between two hunks on demand, and the files past the first ones read as
 * they are reached.
 */
const FROM = "a".repeat(40);
const TO = "b".repeat(40);
const lines: unknown[] = [];
const asked: string[] = [];
let running = 0;
let most = 0;

const loaded = (path: string, more: Partial<DiffFile> = {}): DiffFile => ({
  path,
  kind: "modified",
  generated: false,
  submodule: false,
  status: "loaded",
  additions: 1,
  deletions: 1,
  hunks: [
    {
      oldStart: 6,
      oldLines: 2,
      newStart: 6,
      newLines: 2,
      lines: [
        {
          kind: "del",
          oldLine: 6,
          text: `was ${path}`,
          anchor: `${path}:old:6`,
        },
        {
          kind: "add",
          newLine: 6,
          text: `now ${path}`,
          anchor: `${path}:new:6`,
        },
        {
          kind: "context",
          oldLine: 7,
          newLine: 7,
          text: "same",
          anchor: `${path}:new:7`,
        },
      ],
    },
  ],
  ...more,
});

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getCodeBlobLines: async (input: unknown) => {
        lines.push(input);
        return { lines: ["four", "five"] };
      },
      getCodeDiffFile: async (input: { query: { path: string } }) => {
        asked.push(input.query.path);
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        return loaded(input.query.path);
      },
    });
  }
}

/**
 * Whoever watches for a node to come near, until the test says it did.
 */
const watched = new Map<Element, () => void>();
class FakeIntersectionObserver {
  protected readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }

  observe(node: Element) {
    watched.set(node, () =>
      this.callback(
        [{ isIntersecting: true, target: node } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      ),
    );
  }

  unobserve() {}

  disconnect() {}
}

describe("CodeChangeView", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;
  const real = window.IntersectionObserver;

  beforeEach(() => {
    window.IntersectionObserver = FakeIntersectionObserver as never;
  });

  afterEach(async () => {
    cleanup();
    window.IntersectionObserver = real;
    window.history.replaceState(null, "", "/");
    watched.clear();
    lines.length = 0;
    asked.length = 0;
    most = 0;
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    files: DiffFile[],
    stat?: CodeChangeViewProps["stat"],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(BuildI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <CodeChangeView
          data-testid="change"
          projectId={7}
          projectSlug="acme"
          header="A change"
          empty="Nothing"
          detailsLabel="About it"
          details={null}
          stat={stat}
          diff={{
            from: FROM,
            to: TO,
            total: stat?.files.length ?? files.length,
            page: 0,
            pageSize: 50,
            partial: false,
            files,
          }}
        />
      </AlephaContext.Provider>,
    );
  };
  const section = (path: string) =>
    document.querySelector<HTMLElement>(`[data-diff-path="${path}"]`)!;

  it("draws hunks with anchors, expands context, and reads a closed file when it is opened", async ({
    expect,
  }) => {
    await mount([
      loaded("src/a.ts", { newSha: TO, newLineCount: 8 }),
      loaded("yarn.lock", {
        generated: true,
        status: "collapsed",
        hunks: undefined,
      }),
    ]);
    const kinds = () =>
      [...section("src/a.ts").querySelectorAll("div[data-kind]")].map((it) =>
        it.getAttribute("data-kind"),
      );
    expect(kinds()).toEqual(["del", "add", "context"]);
    expect(document.getElementById("diff-src/a.ts:new:6")?.textContent).toBe(
      "6now src/a.ts",
    );
    fireEvent.click(screen.getByText("Show 5 hidden lines"));
    expect(await screen.findByText("four")).toBeTruthy();
    expect(lines).toEqual([
      {
        params: { projectId: 7, sha: TO },
        query: { start: 1, end: 5 },
      },
    ]);

    expect(asked).toEqual([]);
    fireEvent.click(
      within(section("yarn.lock")).getByLabelText("Expand the file"),
    );
    act(() => watched.get(section("yarn.lock"))?.());
    await waitFor(() =>
      expect(section("yarn.lock").textContent).toContain("now yarn.lock"),
    );
    expect(asked).toEqual(["yarn.lock"]);
  });

  it("puts both sides beside each other, and remembers it", async ({
    expect,
  }) => {
    await mount([loaded("src/a.ts")]);
    fireEvent.click(screen.getByRole("radio", { name: "Split" }));
    await waitFor(() =>
      expect(
        document.getElementById("diff-src/a.ts:old:6")!.parentElement!
          .textContent,
      ).toBe("6was src/a.ts6now src/a.ts"),
    );
    expect(alepha!.store.get("lor.code.diff")).toEqual({ split: true });
  });

  it("reads a large diff's files as they are reached, a few at a time (#Q6143)", async ({
    expect,
  }) => {
    const paths = Array.from(
      { length: 40 },
      (_, at) => `src/f${String(at).padStart(2, "0")}.ts`,
    );
    await mount(
      paths.slice(0, 20).map((it) => loaded(it)),
      {
        files: paths.map((path) => ({
          path,
          kind: "modified" as const,
          generated: false,
          additions: 30,
          deletions: 0,
        })),
        additions: 1200,
        deletions: 0,
        partial: false,
      },
    );
    expect(screen.getAllByTestId("code-diff-file")).toHaveLength(40);
    expect(screen.getByTestId("code-diff-count").textContent).toBe("40 files");
    expect(asked).toEqual([]);
    // Its place is held, by the lines it changes.
    expect(
      section(paths[25]!).querySelector<HTMLElement>("[aria-busy]")!.style
        .height,
    ).toBe("760px");

    act(() => {
      for (const it of paths.slice(20, 32)) watched.get(section(it))?.();
    });
    await waitFor(() => expect(asked).toHaveLength(12));
    await waitFor(() =>
      expect(section(paths[31]!).textContent).toContain(`now ${paths[31]}`),
    );
    expect(most).toBeLessThanOrEqual(4);

    // One picked in the tree is read without waiting to be near.
    fireEvent.click(within(screen.getByRole("tree")).getByText("f39.ts"));
    await waitFor(() => expect(asked.at(-1)).toBe("src/f39.ts"));
    expect(asked).toHaveLength(13);
    expect(window.location.hash).toBe("#diff-src/f39.ts");
  });

  it("reads the file a link names at once", async ({ expect }) => {
    window.history.replaceState(null, "", "/#diff-src/b.ts:new:6");
    await mount([
      loaded("src/a.ts"),
      loaded("src/b.ts", { status: "pending", hunks: undefined }),
      loaded("src/c.ts", { status: "pending", hunks: undefined }),
    ]);
    await waitFor(() =>
      expect(document.getElementById("diff-src/b.ts:new:6")).toBeTruthy(),
    );
    expect(asked).toEqual(["src/b.ts"]);
  });
});
