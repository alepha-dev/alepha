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
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import { BuildShell } from "../../../shell/BuildShell.ts";
import CodeRepoLayout from "./CodeRepoLayout.tsx";

/**
 * The Code shell (#Q6153): tabs with a count each, Go to file by its button
 * and its shortcut, and Clone.
 */
const SHA = "a".repeat(40);

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getCodePaths: async () => ({
        revision: { name: "main", kind: "branch", sha: SHA },
        paths: ["package.json", "src/tree/TreeView.tsx", "src/index.ts"],
        truncated: false,
        recent: ["src/index.ts"],
      }),
      getCodeLog: async () => ({
        commits: [
          {
            sha: SHA,
            quests: [{ number: 8, title: "A tree", status: "todo" }],
          },
          {
            sha: "b".repeat(40),
            quests: [{ number: 8, title: "A tree", status: "todo" }],
          },
        ],
      }),
    });
  }
}

class Routes {
  tags = $page({
    name: "codeRepoTags",
    path: "/acme/code/tags",
    component: () => null,
  });
  blob = $page({ path: "/acme/code/blob/*", component: () => null });
}

describe("code browser: the shell", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    pushed: boolean,
    dependencies?: { state: "ok" | "pending"; behind: number },
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(BuildShell);
    alepha.inject(Routes);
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
      head: pushed
        ? {
            sha: SHA,
            subject: "a tree",
            authorName: "Ada",
            authorEmail: "ada@example.com",
            authoredAt: 1,
            committedAt: 1,
            parents: [],
          }
        : undefined,
      counts: pushed ? { files: 3, commits: 145 } : undefined,
      branches: pushed ? [{ name: "main", sha: SHA }] : [],
      tags: [],
      indexing: false,
      dependencies,
    });
    await alepha.inject(ReactRouter).push("/acme/code/tags");
    render(
      <AlephaContext.Provider value={alepha}>
        <CodeRepoLayout />
      </AlephaContext.Provider>,
    );
  };

  it("counts its tabs, and says nothing before the first push", async ({
    expect,
  }) => {
    await mount(true);
    expect(screen.getByTestId("code-repo-tabs").textContent).toBe(
      "Files3Commits145Branches1Tags0",
    );
    cleanup();
    await alepha?.stop();
    await mount(false);
    expect(screen.getByTestId("code-repo-tabs").textContent).toBe(
      "FilesCommitsBranchesTags",
    );
    expect(screen.queryByTestId("code-go-to-file")).toBeNull();
  });

  it("shows Dependencies for a repository with a package.json, counted when something is behind", async ({
    expect,
  }) => {
    for (const [dependencies, label] of [
      [{ state: "ok", behind: 24 }, "Dependencies24"],
      [{ state: "ok", behind: 0 }, "Dependencies"],
      [{ state: "pending", behind: 0 }, "Dependencies"],
    ] as const) {
      await mount(true, dependencies);
      expect(screen.getByTestId("code-repo-tabs").textContent).toBe(
        `Files3Commits145Branches1Tags0${label}`,
      );
      cleanup();
      await alepha?.stop();
    }
  });

  it("goes to a file by shortcut and scattered letters, and to a quest's commit", async ({
    expect,
  }) => {
    await mount(true);
    fireEvent.keyDown(window, { key: "p", metaKey: true });
    const items = () =>
      screen.queryAllByTestId("code-palette-item").map((it) => it.textContent);
    await waitFor(() => expect(items()).toEqual(["index.tssrc", "#Q8A tree"]));
    const input = screen.getByPlaceholderText("Go to a file, or #quest");
    fireEvent.change(input, { target: { value: "#8" } });
    await waitFor(() => expect(items()).toEqual(["#Q8A tree"]));
    fireEvent.change(input, { target: { value: "tvw" } });
    await waitFor(() => expect(items()).toEqual(["TreeView.tsxsrc/tree"]));
    fireEvent.click(screen.getByTestId("code-palette-item"));
    await waitFor(() =>
      expect(alepha!.inject(ReactRouter).pathname).toBe(
        "/acme/code/blob/main/src/tree/TreeView.tsx",
      ),
    );
  });

  it("clones over HTTPS, with the CLI, or as a zip", async ({ expect }) => {
    await mount(true);
    fireEvent.click(screen.getByTestId("code-clone"));
    const value = async (label: string) =>
      ((await screen.findByLabelText(label)) as HTMLInputElement).value;
    expect(await value("HTTPS")).toBe("https://lore.test/acme/api.git");
    expect(await value("Lore CLI")).toBe("lore clone acme");
    expect(
      screen.getByText("Download as zip").closest("a")?.getAttribute("href"),
    ).toBe("/api/projects/7/code/archive?at=main");
  });
});
