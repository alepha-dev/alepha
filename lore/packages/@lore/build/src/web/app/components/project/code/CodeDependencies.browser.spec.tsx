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

  const names = () =>
    screen
      .queryAllByTestId("code-dependency-row")
      .map((it) => it.querySelector(".font-medium")!.textContent);
  const search = (value: string) =>
    fireEvent.change(screen.getByLabelText("Find a dependency"), {
      target: { value },
    });

  it("groups by distance, folds a family, and opens both", async ({
    expect,
  }) => {
    await mount();
    await screen.findByTestId("code-dependencies-major");
    expect(
      screen.getByTestId("code-dependencies-summary").textContent,
    ).toContain("4 of 6 behind");
    // The family is one line, what is up to date is folded.
    expect(names()).toEqual(["react", "@corp/ui"]);
    expect(
      screen.getByTestId("code-dependencies-unknown").textContent,
    ).toContain("Other registry");

    fireEvent.click(screen.getByTestId("code-dependency-family"));
    expect(names()).toEqual([
      "react",
      "@acme/a",
      "@acme/b",
      "@acme/c",
      "@corp/ui",
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^Up to date/ }));
    expect(names()).toContain("zod");
    // The tab's count follows what the page read.
    expect(alepha!.store.get(currentCodeRepoAtom)?.dependencies).toEqual({
      state: "ok",
      behind: 4,
    });
  });

  it("searches in every group and keeps one workspace", async ({ expect }) => {
    await mount();
    await screen.findByTestId("code-dependencies-major");
    search("ACME");
    expect(names()).toEqual(["@acme/a", "@acme/b", "@acme/c"]);
    search("zod");
    expect(names()).toEqual(["zod"]);
    search("nothing");
    expect(screen.getByText("No dependency matches")).toBeTruthy();
    search("");

    fireEvent.click(screen.getByRole("radio", { name: /^Root/ }));
    expect(names()).toEqual(["react", "@corp/ui"]);
    expect(screen.queryByTestId("code-dependency-family")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^apps\/web/ }));
    expect(names()).toEqual(["react"]);
    expect(screen.getByTestId("code-dependency-family")).toBeTruthy();
    search("zod");
    expect(names()).toEqual([]);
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
    await screen.findByTestId("code-dependencies-major");
    expect(screen.queryByTestId("code-dependency-panel")).toBeNull();
    fireEvent.click(screen.getAllByTestId("code-dependency-row")[0]!);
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
      await screen.findByTestId("code-dependencies-major");
      fireEvent.click(screen.getAllByTestId("code-dependency-row")[0]!);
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
      await screen.findByTestId("code-dependencies-major");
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
    await screen.findByTestId("code-dependencies-unknown");
    fireEvent.click(screen.getAllByTestId("code-dependency-row")[1]!);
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
      expect(screen.queryByTestId("code-dependencies-summary")).toBeNull();
      cleanup();
      await alepha!.stop();
    }
  });

  it("says nothing is behind", async ({ expect }) => {
    await mount({ packages: [dependency("zod")] });
    expect(
      (await screen.findByTestId("code-dependencies-summary")).textContent,
    ).toContain("Nothing behind");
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
    await screen.findByTestId("code-dependencies-major");
    fireEvent.click(screen.getByTestId("code-dependencies-check"));
    await waitFor(() =>
      expect(
        screen.getByTestId("code-dependencies-summary").textContent,
      ).toContain("Checking"),
    );
    expect(checks).toBe(1);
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
    await screen.findByTestId("code-dependencies-major");
    fireEvent.click(screen.getByTestId("code-dependencies-check"));
    await waitFor(() => expect(checks).toBe(1));
    fireEvent.click(screen.getByTestId("code-dependencies-check"));
    answer();
    await waitFor(() => expect(checks).toBe(1));
  });

  it("follows a check until it ends, and forgets a workspace that went with it", async ({
    expect,
  }) => {
    let reads = 0;
    answers.getCodeDependencies = async () => {
      reads += 1;
      return {
        state: "ok",
        checking: reads < 3,
        packages:
          reads < 3
            ? PACKAGES
            : PACKAGES.filter((it) => it.name === "react").map((it) => ({
                ...it,
                usedIn: [
                  it.usedIn[0],
                  { ...it.usedIn[1]!, manifest: "apps/site/package.json" },
                ],
              })),
      };
    };
    await mount();
    await screen.findByTestId("code-dependencies-major");
    fireEvent.click(screen.getByRole("radio", { name: /^apps\/web/ }));
    const clock = alepha!.inject(DateTimeProvider);
    for (let i = 0; i < 2; i++) {
      const before = reads;
      await waitFor(async () => {
        await clock.travel([3, "seconds"]);
        expect(reads).toBeGreaterThan(before);
      });
    }
    await waitFor(() =>
      expect(screen.queryByRole("radio", { name: /^apps\/web/ })).toBeNull(),
    );
    expect(names()).toEqual(["react"]);
    expect(
      screen.getByTestId("code-dependencies-summary").textContent,
    ).not.toContain("Checking");
    await clock.travel([30, "seconds"]);
    expect(reads).toBe(3);
  });
});
