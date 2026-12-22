import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { CommitLink, currentProjectAtom, I18n } from "@lore/core/web";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { CodeLogEntry } from "../../../../../api/schemas/codeLogEntrySchema.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import { BuildShell } from "../../../shell/BuildShell.ts";
import CodeCommitPage from "./CodeCommitPage.tsx";
import CodeCommitsPage, {
  type CodeCommitsPageProps,
} from "./CodeCommitsPage.tsx";
import CodeComparePage from "./CodeComparePage.tsx";

/**
 * Commits (#Q4136): a history row links its commit and its quests, a
 * commit page says its parents (a merge, which one it is diffed against),
 * and a commit anywhere links into the project's own Lore repository
 * through the hook Build registers on core's `CommitLinkRegistry`.
 */
const SHA = "a".repeat(40);
const PARENT = "b".repeat(40);
const OTHER = "c".repeat(40);
const answers: Record<string, any> = {};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake(answers);
  }
}

class Routes {
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
}

describe("code browser: commit pages", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    for (const key of Object.keys(answers)) delete answers[key];
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    node: ReactNode,
    project = projectFixture({ id: 7, slug: "acme" }),
    tags: { name: string; sha: string }[] = [],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(BuildShell);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, project);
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
      branches: [{ name: "main", sha: SHA }],
      tags,
      indexing: false,
    });
    render(
      <AlephaContext.Provider value={alepha}>{node}</AlephaContext.Provider>,
    );
  };

  const entry = (
    sha: string,
    subject: string,
    committedAt: number,
    more: Partial<CodeLogEntry> = {},
  ): CodeLogEntry => ({
    sha,
    subject,
    authorName: "Ada",
    authorEmail: "ada@example.com",
    authoredAt: committedAt,
    committedAt,
    parents: [PARENT],
    quests: [],
    ...more,
  });
  const NOW = Math.floor(Date.now() / 1000);
  const log = (more: Partial<CodeCommitsPageProps["log"]> = {}) => ({
    revision: { name: "main", kind: "branch" as const, sha: SHA },
    path: "",
    page: 0,
    more: false,
    indexing: false,
    commits: [
      entry(SHA, "feat(web): the thing (#Q12)", NOW, {
        quests: [{ number: 12, title: "The thing", status: "completed" }],
        verify: { state: "passing" as const },
      }),
      entry(PARENT, "fix: a bug", NOW - 1),
      entry(OTHER, "first", NOW - 40 * 86_400),
    ],
    types: [
      { type: "feat" as const, count: 1 },
      { type: "fix" as const, count: 1 },
    ],
    ...more,
  });

  it("lists commits by day with their quests, and what landed together", async ({
    expect,
  }) => {
    await mount(<CodeCommitsPage log={log()} />);
    expect(
      screen.getByText("the thing").closest("a")?.getAttribute("href"),
    ).toBe(`/acme/code/commit/${SHA}`);
    expect(screen.getByText("#Q12").closest("a")?.getAttribute("href")).toBe(
      "/acme/quests/12",
    );
    expect(screen.getAllByTestId("code-commits-day").length).toBeGreaterThan(1);
    expect(
      screen
        .getAllByTestId("code-commit-row")
        .map((it) =>
          within(it).getAllByRole("img")[0]?.getAttribute("aria-label"),
        ),
    ).toEqual([
      "Verify passed, landed together",
      "Verify passed, landed together",
      "No status",
    ]);
  });

  it("marks a tag, a deployed commit and what each commit changed", async ({
    expect,
  }) => {
    answers.getCodeCommitStats = async () => ({
      stats: [{ sha: SHA, files: 3, additions: 40, deletions: 2 }],
    });
    answers.listCodeDeployments = async () => ({
      deployments: [
        {
          app: "web",
          env: "production",
          commitSha: PARENT,
          dirty: false,
          at: "2026-12-22T00:00:00.000Z",
        },
      ],
    });
    answers.getCodeSinceTag = async () => ({
      tag: { name: "1.0.0", sha: OTHER },
      commits: 2,
    });
    await mount(<CodeCommitsPage log={log()} />, undefined, [
      { name: "1.0.0", sha: OTHER },
    ]);
    const [first, second] = screen.getAllByTestId("code-commit-row");
    expect(await within(first!).findByText("3 files")).toBeDefined();
    expect(within(first!).getByText("+40")).toBeDefined();
    expect(await within(second!).findByText("production")).toBeDefined();
    const tag = screen.getByTestId("code-commits-tag");
    expect(
      (await within(tag).findByText("2 commits since"))
        .closest("a")
        ?.getAttribute("href"),
    ).toBe("/acme/code/compare/1.0.0...main");
  });

  it("narrows in the URL, and draws no landing nor tag in a narrowed history", async ({
    expect,
  }) => {
    await mount(
      <CodeCommitsPage log={log()} by="people" type="fix" />,
      undefined,
      [{ name: "1.0.0", sha: OTHER }],
    );
    expect(screen.getByTestId("code-type-feat").getAttribute("href")).toBe(
      "/acme/code/commits/main?by=people&type=feat",
    );
    // The one picked lets go.
    const picked = screen.getByTestId("code-type-fix");
    expect(picked.getAttribute("href")).toBe(
      "/acme/code/commits/main?by=people",
    );
    expect(picked.getAttribute("aria-current")).toBe("true");
    expect(screen.queryByTestId("code-commits-tag")).toBeNull();
    expect(document.querySelector("[data-joined]")).toBeNull();
  });

  it("names a merge's parents and the one its diff is against", async ({
    expect,
  }) => {
    await mount(
      <CodeCommitPage
        commit={{
          sha: SHA,
          parents: [PARENT, OTHER],
          subject: "Merge feat/x",
          body: "",
          author: { name: "Ada", email: "ada@example.com", at: 1_700_000_000 },
          committer: {
            name: "Ada",
            email: "ada@example.com",
            at: 1_700_000_000,
          },
          quests: [],
        }}
        diff={{
          from: PARENT,
          to: SHA,
          files: [],
          total: 0,
          page: 0,
          pageSize: 50,
          partial: false,
        }}
      />,
    );
    const parents = screen.getByTestId("code-commit-parents");
    expect(
      [...parents.querySelectorAll("a")].map((it) => it.textContent),
    ).toEqual(["bbbbbbb", "ccccccc"]);
    expect(parents.textContent).toContain("against bbbbbbb, its first parent");
  });

  it("tells a commit's quest, session, place and neighbours", async ({
    expect,
  }) => {
    answers.getCodeCommitContext = async () => ({
      quests: [
        {
          number: 12,
          title: "The thing",
          status: "completed",
          objectives: [
            { title: "It works", state: "done" },
            { title: "It is fast", state: "open" },
          ],
        },
      ],
      bot: { name: "Ada" },
      session: {
        jobId: "11111111-1111-4111-8111-111111111111",
        status: "done",
        turns: 9,
        startedAt: "2026-12-22T10:00:00Z",
        endedAt: "2026-12-22T10:21:00Z",
      },
      verify: { state: "passing", targetUrl: "/acme/ci/1" },
      live: [
        {
          app: "web",
          env: "production",
          url: "https://acme.example",
          commitSha: SHA,
          dirty: false,
          at: "2026-12-22T10:30:00Z",
        },
      ],
      release: { name: "1.4.0", tagged: false },
      newer: { sha: OTHER, subject: "next" },
      sameQuest: [
        { sha: PARENT, subject: "fix(web): a bug (#Q12)", committedAt: NOW },
      ],
    });
    const person = { name: "Ada", email: "ada@example.com", at: NOW };
    await mount(
      <CodeCommitPage
        commit={{
          sha: SHA,
          parents: [PARENT],
          subject: "feat(web): the thing (#Q12)",
          body: "Why it is so.",
          author: person,
          committer: person,
          quests: [{ number: 12, title: "The thing", status: "completed" }],
        }}
        diff={{
          from: PARENT,
          to: SHA,
          files: [],
          total: 0,
          page: 0,
          pageSize: 50,
          partial: false,
        }}
      />,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "the thing",
    );
    expect(screen.getByTestId("code-commit-body").textContent).toBe(
      "Why it is so.",
    );
    const session = await screen.findByTestId("code-commit-session");
    expect(session.textContent).toBe("9 turns, 21 min");
    expect(session.getAttribute("href")).toBe(
      "/acme/jobs/11111111-1111-4111-8111-111111111111",
    );
    const details = within(screen.getByTestId("code-change-details"));
    expect(details.getByText("It is fast")).toBeTruthy();
    expect(screen.getByTestId("code-commit-where").textContent).toBe(
      "VerifyPassedweb productionLiveRelease1.4.0, open",
    );
    expect(details.getByText("a bug").closest("a")?.getAttribute("href")).toBe(
      `/acme/code/commit/${PARENT}`,
    );
    expect(screen.getByTestId("code-commit-newer").getAttribute("href")).toBe(
      `/acme/code/commit/${OTHER}`,
    );
    expect(
      screen.getByTestId("code-commit-older").hasAttribute("disabled"),
    ).toBe(true);
  });

  it("lists what a comparison brings: its quests once, its commits, both sides", async ({
    expect,
  }) => {
    const quests = [{ number: 12, title: "The thing", status: "completed" }];
    await mount(
      <CodeComparePage
        compare={{
          base: { name: "1.0.0", kind: "tag", sha: PARENT },
          head: { name: "main", kind: "branch", sha: SHA },
          mergeBase: PARENT,
          mergeBaseCapped: false,
          indexing: false,
          ahead: 2,
          aheadCapped: false,
          behind: 0,
          behindCapped: false,
          commits: [
            entry(SHA, "feat(web): the thing (#Q12)", NOW, { quests }),
            entry(OTHER, "fix(web): a bug (#Q12)", NOW, { quests }),
          ],
        }}
      />,
    );
    expect(screen.getByTestId("code-compare-counts").textContent).toBe(
      "2 commits",
    );
    const details = within(screen.getByTestId("code-change-details"));
    expect(details.getByText("Quests since 1.0.0")).toBeTruthy();
    expect(details.getAllByText("#Q12")).toHaveLength(1);
    expect(details.getByText("a bug")).toBeTruthy();
    expect(
      screen.getAllByTestId("code-revision-menu").map((it) => it.textContent),
    ).toEqual(["1.0.0", "main"]);
  });

  it("links a commit same-tab into the project's Lore Git repository via repositoryForge (#Q5379)", async ({
    expect,
  }) => {
    await mount(<CommitLink sha={SHA} />, {
      ...projectFixture({ id: 7, slug: "acme" }),
      repositoryUrl: "https://lore.test/acme/api.git",
      repositoryProvider: "lore",
    });
    const link = await screen.findByRole("link");
    expect(link.getAttribute("href")).toBe(
      `https://lore.test/acme/code/commit/${SHA}`,
    );
    expect(link.getAttribute("target")).toBeNull();
    cleanup();
    await alepha?.stop();

    await mount(
      <CommitLink sha={SHA} />,
      projectFixture({ id: 7, slug: "acme" }),
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
});
