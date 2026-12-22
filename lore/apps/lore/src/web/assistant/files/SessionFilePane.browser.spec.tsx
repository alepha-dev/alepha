import { BuildI18n } from "@lore/build/web";
import type { ChatMessageResource } from "@lore/chat/schemas";
import type { TraceEditCard } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { HttpError } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import AssistantHarnessInspector from "../AssistantHarnessInspector.tsx";
import { useSessionCode } from "./useSessionCode.ts";
import { useSessionFiles } from "./useSessionFiles.ts";

const SHA = "a".repeat(40);
const TEXT = Array.from({ length: 30 }, (_, i) => `const n${i + 1} = 0;`);

/**
 * What the repository holds, by revision.
 */
let stored: Record<string, Record<string, string>> = {};
let hosted = true;
let branches: string[] = [];
let whole: Array<Record<string, unknown>> = [];
const asked: string[] = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getGitRepository: async () => {
        if (!hosted) throw new HttpError({ status: 404 }, { message: "None" });
        return {
          repository: { defaultBranch: "main" },
          branches: ["main", ...branches].map((name) => ({ name, sha: SHA })),
        };
      },
      getCodeFile: async (input: { query: { ref: string; path: string } }) => {
        const { ref, path } = input.query;
        const text = stored[ref]?.[path];
        if (text === undefined) {
          throw new HttpError({ status: 404 }, { message: "No such file" });
        }
        return {
          revision: { name: ref, kind: "branch", sha: SHA },
          path,
          sha: SHA,
          size: text.length,
          status: "ok",
          text,
        };
      },
      getCodeBlame: async (input: { query: { path: string } }) => ({
        revision: { name: "main", kind: "branch", sha: SHA },
        path: input.query.path,
        status: "ready",
        commits: [],
        ranges: [],
      }),
      getJobSteps: async (input: { query: { ids: string } }) => {
        asked.push(input.query.ids);
        return { steps: whole };
      },
    });
  }
}

class Routes {
  home = $page({ path: "/", component: () => null });
}

const edit = (
  path: string,
  hunks: TraceEditCard["hunks"],
  over: Partial<TraceEditCard> = {},
): TraceEditCard => ({
  type: "edit",
  path,
  hunks,
  added: 1,
  removed: 1,
  edits: hunks.length,
  ...over,
});

type Step = NonNullable<
  NonNullable<ChatMessageResource["agentRun"]>["tools"]
>[number];

const read = (id: string, target: string): Step => ({
  id,
  name: "Read",
  state: "done",
  kind: "read",
  target,
});

const edited = (id: string, card: TraceEditCard): Step => ({
  id,
  name: "Edit",
  state: "done",
  kind: "edit",
  target: card.path,
  card,
});

const answer = (tools: Step[]): ChatMessageResource => ({
  id: "m1",
  roomId: "r1",
  createdAt: "2026-12-22T10:00:00Z",
  agent: "runner",
  body: "Working on it.",
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  agentRun: { status: "running", mentionerId: "u1", jobId: "job-1", tools },
});

const focused: string[] = [];
const quoted: string[] = [];

const Session = (props: { tools: Step[]; live?: boolean; scope?: string }) => {
  const live = props.live ?? false;
  const messages = [answer(props.tools)];
  const files = useSessionFiles({
    messages,
    live,
    scope: props.scope ?? "r1",
    onOpen: () => {},
  });
  const code = useSessionCode({
    branch: "q/8",
    commit: "base",
    enabled: files.steps.length > 0,
  });
  return (
    <AssistantHarnessInspector
      projectSlug="acme"
      messages={messages}
      files={files}
      code={code}
      live={live}
      onQuote={(text) => quoted.push(text)}
      onFocusStep={(id) => focused.push(id)}
      onRestartWarmSession={() => {}}
    />
  );
};

describe("a session's files beside it (#Q6154)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    stored = {};
    hosted = true;
    branches = [];
    whole = [];
    asked.length = 0;
    focused.length = 0;
    quoted.length = 0;
  });

  const mount = async (props: Parameters<typeof Session>[0]) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(Routes);
    alepha.inject(I18n);
    alepha.inject(BuildI18n);
    alepha.inject(AppI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        slug: "acme",
        permissions: ["code:read", "machine:read"],
      }),
    );
    const view = (it: Parameters<typeof Session>[0]) => (
      <AlephaContext.Provider value={alepha!}>
        <Session {...it} />
      </AlephaContext.Provider>
    );
    const { rerender } = render(view(props));
    return (next: Parameters<typeof Session>[0]) => rerender(view(next));
  };

  const row = (path: string) =>
    waitFor(() => {
      const found = screen
        .getAllByTestId("inspector-touched-file")
        .find((it) => it.getAttribute("data-path") === path);
      expect(found?.querySelector("svg.lucide-chevron-right")).toBeTruthy();
      return found!;
    });

  const kinds = (testId: string) =>
    [...screen.getByTestId(testId).querySelectorAll("div[data-kind]")].map(
      (it) => `${it.getAttribute("data-kind")} ${it.textContent}`,
    );

  it("opens a file from the list, keeps it as a tab, and goes back", async () => {
    stored = { base: { "src/a.ts": TEXT.join("\n"), "src/b.ts": "b\n" } };
    await mount({
      tools: [
        read("s1", "src/b.ts#L1-20"),
        edited("s2", edit("src/a.ts", [{ old: "n10 = 0", new: "n10 = 1" }])),
      ],
    });
    fireEvent.click(await row("src/b.ts"));
    expect(focused).toEqual(["s1"]);
    await waitFor(() => screen.getByTestId("code-lines"));
    expect(screen.getByTestId("session-file-title").textContent).toBe("b.ts");
    // Only read: there is no change to switch to.
    expect(screen.queryByRole("radio", { name: "Diff" })).toBeNull();

    fireEvent.click(screen.getByTestId("session-file-back"));
    expect(screen.queryByTestId("session-file-pane")).toBeNull();
    fireEvent.click(await row("src/a.ts"));
    await waitFor(() => screen.getByTestId("session-file-diff"));
    expect(
      screen.getAllByTestId("session-file-tab").map((it) => it.title),
    ).toEqual(["src/b.ts", "src/a.ts"]);
    fireEvent.click(screen.getAllByTestId("session-file-tab")[0]!);
    expect(screen.getByTestId("session-file-title").textContent).toBe("b.ts");
  });

  it("shows an edit the bot has not pushed at its place, or the file with it made, and links Code", async () => {
    stored = { base: { "src/a.ts": TEXT.join("\n") } };
    await mount({
      tools: [
        edited("s1", edit("src/a.ts", [{ old: "n10 = 0", new: "n10 = 1" }])),
      ],
    });
    fireEvent.click(await row("src/a.ts"));
    await waitFor(() => screen.getByTestId("session-file-diff"));
    expect(
      kinds("session-file-diff").filter((it) => !it.startsWith("context")),
    ).toEqual(["del 10const n10 = 0;", "add 10const n10 = 1;"]);
    expect(kinds("session-file-diff")).toHaveLength(8);
    expect(screen.getByTestId("session-file-code").getAttribute("href")).toBe(
      "/acme/code/blob/base/src/a.ts",
    );
    fireEvent.click(screen.getByRole("radio", { name: "File" }));
    await waitFor(() => screen.getByTestId("code-lines"));
    expect(document.querySelector('[data-line="10"]')?.textContent).toContain(
      "n10 = 1",
    );
  });

  it("reads the branch once it is pushed, and an edit cut for the thread from the job's log", async () => {
    branches = ["q/8"];
    stored = {
      base: { "src/a.ts": "one\ntwo\n" },
      "q/8": { "src/a.ts": "one\nTWO\n" },
    };
    whole = [{ id: "s1", name: "Edit", hunks: [{ old: "two", new: "TWO" }] }];
    await mount({
      tools: [
        edited(
          "s1",
          edit("src/a.ts", [{ old: "t", new: "T" }], { truncated: true }),
        ),
      ],
    });
    fireEvent.click(await row("src/a.ts"));
    await waitFor(() =>
      expect(kinds("session-file-diff")).toEqual([
        "context 11one",
        "del 2two",
        "add 2TWO",
      ]),
    );
    expect(asked).toEqual(["s1"]);
    expect(screen.getByTestId("session-file-code").getAttribute("href")).toBe(
      "/acme/code/blob/q/8/src/a.ts",
    );
  });

  it("shows a file the bot created and has not pushed", async () => {
    await mount({
      tools: [
        edited(
          "s1",
          edit("src/new.ts", [{ old: "", new: "hello\n" }], { created: true }),
        ),
      ],
    });
    fireEvent.click(await row("src/new.ts"));
    await waitFor(() =>
      expect(kinds("session-file-diff")).toEqual(["add 1hello"]),
    );
    expect(screen.queryByTestId("session-file-code")).toBeNull();
  });

  it("follows the bot from file to file, until the reader picks one", async () => {
    stored = { base: { "src/a.ts": "a\n", "src/b.ts": "b\n" } };
    const first = [read("s1", "src/a.ts")];
    const update = await mount({ tools: first, live: true });
    fireEvent.click(await row("src/a.ts"));
    const title = () => screen.getByTestId("session-file-title").textContent;
    const second = [...first, read("s2", "src/b.ts")];
    update({ tools: second, live: true });
    expect(title()).toBe("a.ts");

    fireEvent.click(screen.getByTestId("session-file-follow"));
    await waitFor(() => expect(title()).toBe("b.ts"));
    const third = [
      ...second,
      edited("s3", edit("src/a.ts", [{ old: "a", new: "A" }])),
    ];
    update({ tools: third, live: true });
    await waitFor(() => expect(title()).toBe("a.ts"));
    await waitFor(() => screen.getByTestId("session-file-diff"));

    fireEvent.click(
      screen
        .getAllByTestId("session-file-tab")
        .find((it) => it.title === "src/b.ts")!,
    );
    update({ tools: [...third, read("s4", "src/a.ts")], live: true });
    expect(title()).toBe("b.ts");
    expect(
      screen.getByTestId("session-file-follow").getAttribute("aria-checked"),
    ).toBe("false");
    // Once the bot is done there is nothing to follow.
    update({ tools: third });
    expect(screen.queryByTestId("session-file-follow")).toBeNull();
    // Another session starts with none open.
    update({ tools: third, scope: "r2" });
    expect(screen.queryByTestId("session-file-pane")).toBeNull();
  });

  it("quotes lines of the file into the message box", async () => {
    stored = { base: { "src/b.ts": "one\ntwo\n" } };
    await mount({ tools: [read("s1", "src/b.ts")] });
    fireEvent.click(await row("src/b.ts"));
    await waitFor(() => screen.getByTestId("code-lines"));
    fireEvent.click(document.querySelector('[data-line="2"] a[href="#L2"]')!);
    fireEvent.click(screen.getByRole("button", { name: /Ask/ }));
    expect(quoted[0]).toContain("src/b.ts L2");
    expect(quoted[0]).toContain("two");
  });

  it("goes to the step, as before, when Lore does not host the repository", async () => {
    hosted = false;
    await mount({ tools: [read("s1", "src/a.ts")] });
    const [file] = screen.getAllByTestId("inspector-touched-file");
    fireEvent.click(file!);
    expect(focused).toEqual(["s1"]);
    expect(file!.querySelector("svg.lucide-chevron-right")).toBeNull();
    expect(screen.queryByTestId("session-file-pane")).toBeNull();
  });
});
