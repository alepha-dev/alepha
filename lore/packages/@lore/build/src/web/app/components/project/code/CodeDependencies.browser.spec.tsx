import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  PinnedPromptsSlot,
  projectCreateOpenAtom,
  ProjectShellRegistry,
} from "@lore/core/web";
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
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { Package } from "lucide-react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { CodeDependencies } from "../../../../../api/schemas/codeDependenciesSchema.ts";
import type { CodeDependencyResource } from "../../../../../api/schemas/codeDependencySchema.ts";
import type { CodeVendoredSource } from "../../../../../api/schemas/codeVendoredSourceSchema.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import { BuildShell } from "../../../shell/BuildShell.ts";
import CodeDependenciesPage from "./CodeDependenciesPage.tsx";

const answers: Record<string, any> = {};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake(answers);
  }
}

const dependency = (
  name: string,
  more: Partial<CodeDependencyResource> = {},
): CodeDependencyResource => ({
  name,
  installed: "1.0.0",
  update: "same",
  latest: "1.0.0",
  usedIn: [{ manifest: "package.json", range: "^1.0.0", dev: false }],
  ...more,
});

const family = (name: string) =>
  dependency(name, {
    update: "minor",
    latest: "1.2.0",
    repository: "acme/kit",
    behindSince: "2026-01-01T00:00:00.000Z",
    usedIn: [{ manifest: "apps/web/package.json", range: "^1.0.0", dev: true }],
  });

const PACKAGES = [
  dependency("react", {
    installed: "18.0.0",
    latest: "19.1.0",
    inRange: "18.3.1",
    update: "major",
    behindSince: "2026-01-01T00:00:00.000Z",
    usedIn: [
      {
        manifest: "package.json",
        range: "18.0.0",
        dev: false,
        pinnedBy: "exact",
      },
      { manifest: "apps/web/package.json", range: "^18.0.0", dev: false },
    ],
  }),
  family("@acme/a"),
  family("@acme/b"),
  family("@acme/c"),
  dependency("@corp/ui", {
    update: "unknown",
    unknown: "registry",
    latest: undefined,
  }),
  dependency("zod"),
];

const CURRENT = `f13d153${"0".repeat(33)}`;
const TIP = `805f248${"0".repeat(33)}`;

/**
 * Alepha, 105 commits behind the `main` it follows.
 */
const vendored = (
  more: Partial<CodeVendoredSource> = {},
): CodeVendoredSource => ({
  remote: "https://github.com/alepha-dev/alepha",
  tag: "latest",
  branch: "main",
  packages: ["@alepha/ui", "alepha"],
  current: { commit: CURRENT },
  target: { commit: TIP },
  update: "range",
  commits: 105,
  behindSince: "2026-02-01T00:00:00.000Z",
  missed: [
    { commit: TIP, at: "2026-03-01T00:00:00.000Z", subject: "feat: a thing" },
  ],
  missedTotal: 105,
  checkedAt: "2026-03-01T00:00:00.000Z",
  ...more,
});

describe("code browser: dependencies (#Q6634)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    for (const key of Object.keys(answers)) delete answers[key];
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (more: Partial<CodeDependencies> = {}) => {
    answers.getCodeDependencies ??= async () => ({
      state: "ok",
      checking: false,
      manager: "bun",
      lockfile: "bun.lock",
      commitSha: "2925987d8a4b",
      checkedAt: "2026-01-01T00:00:00.000Z",
      packages: PACKAGES,
      ...more,
    });
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(BuildShell);
    alepha.inject(PinnedPromptsSlot);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, slug: "acme" }),
    );
    alepha.store.set(currentCodeRepoAtom, {
      repository: {
        id: 1,
        projectId: 7,
        slug: "api",
        defaultBranch: "main",
        cloneUrl: "https://lore.test/acme/api.git",
        backend: "local",
        createdAt: "2026-11-23T00:00:00.000Z",
      },
      branches: [{ name: "main", sha: "a".repeat(40) }],
      tags: [],
      indexing: false,
      dependencies: { state: "pending", behind: 0 },
    });
    draw();
  };

  const draw = () =>
    render(
      <AlephaContext.Provider value={alepha!}>
        <DialogProvider>
          <CodeDependenciesPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

  /**
   * The quest form as Plan registers it, offered or not.
   */
  const offerQuests = (enabled: boolean) =>
    alepha!.inject(ProjectShellRegistry).registerCreate({
      key: "quest",
      navRoute: "projectQuests",
      order: 10,
      labelKey: "project.menu.create-quest",
      icon: Package,
      enabled: () => enabled,
      dialog: () => null,
    });

  /**
   * The rows on screen, each by its cells' text, checkbox and menu aside.
   */
  const rows = () =>
    [...document.querySelectorAll("tbody tr")]
      .map((row) =>
        [...row.querySelectorAll("td")]
          .map((cell) => cell.textContent ?? "")
          .slice(1, -1),
      )
      .filter((cells) => cells.length > 1);
  const names = () => rows().map((cells) => cells[0]);
  const listed = () => screen.findByText("react");
  const preset = (name: string) =>
    fireEvent.click(document.querySelector(`[data-preset="${name}"]`)!);
  const checkButton = () => screen.getByRole("button", { name: "Check now" });
  const spinning = () =>
    checkButton().querySelector("svg")!.classList.contains("animate-spin");
  const search = (value: string) =>
    fireEvent.change(screen.getByPlaceholderText("Find a dependency"), {
      target: { value },
    });

  it("lists every package once, in range and latest apart (#Q6657)", async ({
    expect,
  }) => {
    await mount();
    await listed();
    expect(rows().map((cells) => cells.slice(0, 4))).toEqual([
      ["@acme/a", "^1.0.0", "^1.2.0", ""],
      ["@acme/b", "^1.0.0", "^1.2.0", ""],
      ["@acme/c", "^1.0.0", "^1.2.0", ""],
      ["@corp/ui", "^1.0.0", "", "Other registry"],
      // Its first range is exact, so its versions carry no caret.
      ["react", "18.0.0", "18.3.1", "19.1.0"],
      ["zod", "^1.0.0", "", ""],
    ]);
    expect(rows()[0]!.slice(5)).toEqual(["dev", "apps/web/package.json"]);
    expect(rows()[4]!.slice(5)).toEqual(["", "package.json +1"]);
    // The tab's count follows what the page read.
    expect(alepha!.store.get(currentCodeRepoAtom)?.dependencies).toEqual({
      state: "ok",
      behind: 4,
    });
  });

  it("shows the vendored source first while it is behind (#Q6829)", async ({
    expect,
  }) => {
    await mount({ vendored: vendored() });
    await listed();
    expect(rows()[0]).toEqual([
      "Alepha (vendored)",
      "f13d153",
      "",
      "805f248",
      "105 commits",
      "",
      "",
    ]);
    // The count of the tab is the one the server gives: it stays.
    expect(alepha!.store.get(currentCodeRepoAtom)?.dependencies).toEqual({
      state: "ok",
      behind: 5,
    });
    for (const [kind, shown] of [
      ["behind", true],
      ["range", true],
      ["latest", false],
      ["same", false],
      ["unknown", false],
    ] as const) {
      preset(kind);
      await waitFor(() =>
        expect(names().includes("Alepha (vendored)"), kind).toBe(shown),
      );
    }
  });

  it("files the vendored source by what it follows (#Q6829)", async ({
    expect,
  }) => {
    const cases: Array<[Partial<CodeVendoredSource>, string, string[]]> = [
      [
        {
          tag: "1.8.0",
          current: { commit: CURRENT, version: "1.8.0" },
          target: { commit: TIP, version: "1.9.0" },
          update: "latest",
          commits: 1,
        },
        "latest",
        ["Alepha (vendored)", "1.8.0", "", "1.9.0", "1 commit"],
      ],
      [
        {
          tag: "release",
          target: { commit: TIP, version: "1.8.0" },
          update: "same",
          commits: 0,
        },
        "same",
        ["Alepha (vendored)", "f13d153", "", "1.8.0", ""],
      ],
      [
        {
          remote: undefined,
          tag: undefined,
          branch: undefined,
          current: undefined,
          target: undefined,
          update: "unknown",
          unknown: "source",
          commits: 0,
        },
        "unknown",
        [".vendor (vendored)", "", "", "Other source", ""],
      ],
      [
        { remote: "https://github.com/acme/kit" },
        "range",
        ["acme/kit (vendored)", "f13d153", "", "805f248", "105 commits"],
      ],
    ];
    for (const [more, kind, cells] of cases) {
      delete answers.getCodeDependencies;
      await mount({ vendored: vendored(more), packages: [] });
      await screen.findByText(cells[0]!);
      preset(kind);
      await waitFor(() =>
        expect(rows().map((it) => it.slice(0, 5))).toEqual([cells]),
      );
      cleanup();
      await alepha!.stop();
    }
  });

  it("shows it with no package to list, and says why there is none (#Q6829)", async ({
    expect,
  }) => {
    await mount({ state: "no-lockfile", packages: [], vendored: vendored() });
    expect(await screen.findByText("Alepha (vendored)")).toBeTruthy();
    expect(screen.getByTestId("code-dependencies-state").textContent).toBe(
      "No lockfile",
    );
    expect(alepha!.store.get(currentCodeRepoAtom)?.dependencies).toEqual({
      state: "no-lockfile",
      behind: 1,
    });
  });

  it("details what the vendored source follows, covers and missed (#Q6829)", async ({
    expect,
  }) => {
    await mount({ vendored: vendored() });
    await listed();
    fireEvent.click(screen.getByText("Alepha (vendored)"));
    const panel = within(screen.getByTestId("code-dependency-panel"));
    expect(panel.getByText("Follows").nextSibling?.textContent).toBe(
      "latest (main)",
    );
    expect(panel.getByText("Current").nextSibling?.textContent).toBe("f13d153");
    expect(panel.getByText("Latest").nextSibling?.textContent).toBe("805f248");
    expect(panel.getByText("@alepha/ui")).toBeTruthy();
    expect(
      panel.getByRole("link", { name: "feat: a thing" }).getAttribute("href"),
    ).toBe(`https://github.com/alepha-dev/alepha/commit/${TIP}`);
    expect(
      panel
        .getByRole("link", { name: "alepha-dev/alepha" })
        .getAttribute("href"),
    ).toBe("https://github.com/alepha-dev/alepha");
    expect(panel.getByText("and 104 older")).toBeTruthy();
    fireEvent.click(panel.getByRole("button", { name: "Close the panel" }));
    cleanup();
    await alepha!.stop();

    delete answers.getCodeDependencies;
    await mount({
      vendored: vendored({
        tag: "release",
        target: { commit: TIP, version: "1.9.0" },
        missed: [
          { commit: TIP, version: "1.9.0", at: "2026-03-01T00:00:00.000Z" },
        ],
        missedTotal: 1,
      }),
    });
    await listed();
    fireEvent.click(screen.getByText("Alepha (vendored)"));
    const release = within(screen.getByTestId("code-dependency-panel"));
    expect(
      release.getByRole("link", { name: "1.9.0" }).getAttribute("href"),
    ).toBe("https://github.com/alepha-dev/alepha/releases/tag/1.9.0");
  });

  it("starts a quest about the vendored source, never an edit of .vendor (#Q6829)", async ({
    expect,
  }) => {
    await mount({ vendored: vendored() });
    offerQuests(true);
    await listed();
    fireEvent.click(screen.getByText("Alepha (vendored)"));
    fireEvent.click(screen.getByTestId("code-dependency-quest"));
    expect(alepha!.store.get(projectCreateOpenAtom)).toEqual({
      key: "quest",
      draft: {
        title: "Update the vendored Alepha from f13d153 to 805f248",
        description: [
          "It follows `latest`, the last commit of `main`, and is 105 commits behind.",
          "",
          "Run `alepha vendor sync`, then adapt the project's own code to what changed. Never edit a file in `.vendor`: the next sync would stop on it.",
        ].join("\n"),
      },
    });
  });

  it("copies both commands for a package and the vendored source (#Q6829)", async ({
    expect,
  }) => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    await mount({ manager: "yarn", vendored: vendored() });
    await listed();
    for (const name of ["Alepha (vendored)", "react"]) {
      fireEvent.click(
        within(screen.getByText(name).closest("tr")!).getByRole("checkbox"),
      );
    }
    fireEvent.click(
      await screen.findByRole("button", { name: /Copy command/ }),
    );
    await waitFor(() =>
      expect(copied).toEqual([
        "yarn up react@19.1.0 && git checkout -- ':(glob).vendor/**/package.json' && yarn install && yarn alepha vendor sync",
      ]),
    );
  });

  it("narrows the list by its presets and its search", async ({ expect }) => {
    await mount();
    await listed();
    const kinds = {
      behind: ["@acme/a", "@acme/b", "@acme/c", "react"],
      range: ["@acme/a", "@acme/b", "@acme/c", "react"],
      latest: ["react"],
      same: ["zod"],
      unknown: ["@corp/ui"],
    };
    for (const [kind, expected] of Object.entries(kinds)) {
      preset(kind);
      await waitFor(() => expect(names(), kind).toEqual(expected));
    }
    preset("behind");
    search("ACME");
    await waitFor(() =>
      expect(names()).toEqual(["@acme/a", "@acme/b", "@acme/c"]),
    );
    search("nothing");
    expect(await screen.findByText("No dependency matches")).toBeTruthy();
  });

  it("offers no preset for packages not checked when all were", async ({
    expect,
  }) => {
    await mount({ packages: [dependency("react")] });
    await listed();
    expect(document.querySelector('[data-preset="same"]')).toBeTruthy();
    expect(document.querySelector('[data-preset="unknown"]')).toBeNull();
  });

  it("copies one command for the packages picked", async ({ expect }) => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    await mount({ manager: "yarn" });
    await listed();
    const box = (name: string) =>
      within(screen.getByText(name).closest("tr")!).getByRole("checkbox");
    // What is up to date has nothing to update.
    expect(box("zod").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(box("@acme/a"));
    fireEvent.click(box("react"));
    fireEvent.click(
      await screen.findByRole("button", { name: /Copy command/ }),
    );
    await waitFor(() =>
      expect(copied).toEqual(["yarn up '@acme/a@^1.2.0' react@19.1.0"]),
    );
  });

  it("tells one package: its manifests, its pins and what it missed", async ({
    expect,
  }) => {
    const asked: unknown[] = [];
    answers.getCodeDependencyReleases = async (input: any) => {
      asked.push(input.query);
      return {
        releases: [{ version: "19.1.0", at: "2026-02-01T00:00:00.000Z" }],
        total: 101,
      };
    };
    await mount();
    await listed();
    expect(screen.queryByTestId("code-dependency-panel")).toBeNull();
    fireEvent.click(screen.getByText("react"));
    const panel = within(screen.getByTestId("code-dependency-panel"));
    expect(
      panel.getByRole("link", { name: "react" }).getAttribute("href"),
    ).toBe("https://www.npmjs.com/package/react");
    expect(
      panel
        .getByRole("link", { name: "apps/web/package.json" })
        .getAttribute("href"),
    ).toBe("/acme/code/blob/main/apps/web/package.json");
    expect(panel.getByText("Exact version")).toBeTruthy();
    expect(panel.getByText("In range").nextSibling?.textContent).toBe("18.3.1");
    expect(
      (await panel.findByTestId("code-dependency-releases")).textContent,
    ).toContain("19.1.0");
    expect(panel.getByText("and 100 older")).toBeTruthy();
    expect(asked).toEqual([{ name: "react", installed: "18.0.0" }]);
    fireEvent.click(panel.getByRole("button", { name: "Close the panel" }));
    expect(screen.queryByTestId("code-dependency-panel")).toBeNull();
  });

  it("starts a quest about the package, where the project offers one (#Q6635)", async ({
    expect,
  }) => {
    for (const offered of [false, true]) {
      await mount();
      offerQuests(offered);
      await listed();
      fireEvent.click(screen.getByText("react"));
      const button = screen.queryByTestId("code-dependency-quest");
      expect(Boolean(button)).toBe(offered);
      if (button) {
        fireEvent.click(button);
        expect(alepha!.store.get(projectCreateOpenAtom)).toEqual({
          key: "quest",
          draft: {
            title: "Update react from 18.0.0 to 19.1.0",
            description: [
              "`react` 18.0.0, latest 19.1.0.",
              "",
              "- `package.json`: `18.0.0`, exact version",
              "- `apps/web/package.json`: `^18.0.0`",
            ].join("\n"),
          },
        });
      }
      cleanup();
      await alepha!.stop();
    }
  });

  it("draws the prompts pinned to the page, with Prompts on only (#Q6635)", async ({
    expect,
  }) => {
    for (const on of [false, true]) {
      await mount();
      alepha!.inject(PinnedPromptsSlot).fill({
        Button: (props) => <span data-testid="pinned">{props.page}</span>,
        usePins: () => ({ rowGroup: () => [], runs: () => [], dialog: null }),
      });
      cleanup();
      alepha!.store.set(
        currentProjectAtom,
        projectFixture({
          id: 7,
          slug: "acme",
          capabilities: on ? ["prompts"] : [],
        }),
      );
      draw();
      await listed();
      expect(screen.queryByTestId("pinned")?.textContent).toBe(
        on ? "dependencies" : undefined,
      );
      cleanup();
      await alepha!.stop();
    }
  });

  it("links no page of npm for a package that is not on it", async ({
    expect,
  }) => {
    await mount();
    await listed();
    fireEvent.click(screen.getByText("@corp/ui"));
    const panel = within(screen.getByTestId("code-dependency-panel"));
    expect(panel.getAllByRole("link")).toHaveLength(1);
    expect(panel.queryByTestId("code-dependency-releases")).toBeNull();
  });

  it("names each state that has no list", async ({ expect }) => {
    const titles = {
      pending: "First check in progress",
      ok: "No dependencies",
      "no-lockfile": "No lockfile",
      unreadable: "The lockfile or a package.json could not be read",
      "too-large": "Too large to be read here",
    } as const;
    for (const [state, title] of Object.entries(titles)) {
      delete answers.getCodeDependencies;
      await mount({ state: state as keyof typeof titles, packages: [] });
      expect(await screen.findByText(title)).toBeTruthy();
      expect(document.querySelector("table")).toBeNull();
      expect(checkButton()).toBeTruthy();
      cleanup();
      await alepha!.stop();
    }
  });

  it("asks for a check and reads what it answers", async ({ expect }) => {
    let checking = false;
    let checks = 0;
    answers.getCodeDependencies = async () => ({
      state: "ok",
      checking,
      packages: PACKAGES,
    });
    answers.checkCodeDependencies = async () => {
      checks += 1;
      checking = true;
      return { requested: true };
    };
    await mount();
    await listed();
    fireEvent.click(checkButton());
    await waitFor(() => expect(spinning()).toBe(true));
    expect(checks).toBe(1);
  });

  it("keeps the table while a check is read again, accepted or refused (#Q6820)", async ({
    expect,
  }) => {
    for (const requested of [true, false]) {
      let hold = false;
      let reads = 0;
      let answer = () => {};
      answers.getCodeDependencies = async () => {
        reads += 1;
        if (hold) {
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
        }
        return {
          state: "ok",
          checking: hold,
          manager: "yarn",
          packages: PACKAGES,
        };
      };
      answers.checkCodeDependencies = async () => ({ requested });
      await mount();
      await listed();
      search("acme");
      await waitFor(() =>
        expect(names()).toEqual(["@acme/a", "@acme/b", "@acme/c"]),
      );
      // By its place: the search marks its words, which splits a name's text.
      const box = () =>
        within(screen.getAllByRole("row")[2]!).getByRole("checkbox");
      fireEvent.click(box());
      const table = document.querySelector("table");

      hold = true;
      fireEvent.click(checkButton());
      await waitFor(() => expect(reads).toBe(2));
      const still = () => {
        expect(document.querySelector("table")).toBe(table);
        expect(names()).toEqual(["@acme/a", "@acme/b", "@acme/c"]);
        expect(box().getAttribute("aria-checked")).toBe("true");
      };
      still();
      await act(async () => answer());
      await waitFor(() => expect(spinning()).toBe(true));
      still();
      cleanup();
      await alepha!.stop();
    }
  });

  it("never shows a project's packages under another (#Q6820)", async ({
    expect,
  }) => {
    answers.getCodeDependencies = async (input: {
      params: { projectId: number };
    }) =>
      input.params.projectId === 7
        ? { state: "ok", checking: false, packages: PACKAGES }
        : new Promise(() => {});
    await mount();
    await listed();
    act(() => {
      alepha!.store.set(
        currentProjectAtom,
        projectFixture({ id: 8, slug: "other" }),
      );
    });
    await waitFor(() => expect(document.querySelector("table")).toBeNull());
    expect(screen.queryByText("react")).toBeNull();
  });

  it("sends one check for two clicks", async ({ expect }) => {
    let checks = 0;
    let answer = () => {};
    answers.checkCodeDependencies = async () => {
      checks += 1;
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return { requested: true };
    };
    await mount();
    await listed();
    fireEvent.click(checkButton());
    await waitFor(() => expect(checks).toBe(1));
    fireEvent.click(checkButton());
    answer();
    await waitFor(() => expect(checks).toBe(1));
  });

  it("follows a check until it ends", async ({ expect }) => {
    let reads = 0;
    answers.getCodeDependencies = async () => {
      reads += 1;
      return {
        state: "ok",
        manager: "bun",
        checking: reads < 3,
        packages:
          reads < 3 ? PACKAGES : PACKAGES.filter((it) => it.name === "react"),
      };
    };
    await mount();
    await listed();
    expect(spinning()).toBe(true);
    const clock = alepha!.inject(DateTimeProvider);
    for (let i = 0; i < 2; i++) {
      const before = reads;
      await waitFor(async () => {
        await clock.travel([3, "seconds"]);
        expect(reads).toBeGreaterThan(before);
      });
    }
    await waitFor(() => expect(names()).toEqual(["react"]));
    expect(spinning()).toBe(false);
    await clock.travel([30, "seconds"]);
    expect(reads).toBe(3);
  });
});
