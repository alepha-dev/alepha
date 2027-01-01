import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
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
import { AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
} from "vitest";

import type { CodeBranch } from "../../../../../api/schemas/codeBranchSchema.ts";
import type { CodeLogEntry } from "../../../../../api/schemas/codeLogEntrySchema.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import { BuildShell } from "../../../shell/BuildShell.ts";
import CodeBranchesPage from "./CodeBranchesPage.tsx";
import CodeRevisionMenu from "./CodeRevisionMenu.tsx";
import CodeTagsPage from "./CodeTagsPage.tsx";

/**
 * Branches under what they are for, the landed ones deleted together after
 * one confirmation; tags with what each brought, a line per quest, under what
 * is not released (#Q6152).
 */
const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const answers: Record<string, any> = {};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake(answers);
  }
}

class NearObserver {
  protected readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }

  observe(target: Element) {
    this.callback(
      [{ isIntersecting: true, target } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }

  unobserve() {}

  disconnect() {}
}

describe("code browser: branches and tags", () => {
  let real: typeof IntersectionObserver;

  beforeAll(() => {
    setupJsdomMocks();
    real = window.IntersectionObserver;
  });

  beforeEach(() => {
    window.IntersectionObserver = NearObserver as never;
  });

  afterAll(() => {
    window.IntersectionObserver = real;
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
    tags: Array<{ name: string; sha: string }> = [],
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
      branches: [{ name: "main", sha: SHA }],
      tags,
      indexing: false,
    });
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>{node}</DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const branch = (
    name: string,
    more: Partial<CodeBranch> = {},
  ): CodeBranch => ({
    name,
    sha: SHA,
    isDefault: false,
    ahead: 1,
    behind: 2,
    aheadCapped: false,
    behindCapped: false,
    indexing: false,
    quests: [],
    landed: false,
    ...more,
  });

  it("names each branch's work and deletes the landed ones together", async ({
    expect,
  }) => {
    const deleted: unknown[] = [];
    let branches = [
      branch("main", { isDefault: true }),
      branch("e/3", {
        owner: {
          kind: "epic",
          number: 3,
          title: "The logbook",
          status: "in_progress",
          done: false,
          progress: { done: 4, total: 7 },
        },
        job: {
          jobId: "11111111-1111-4111-8111-111111111111",
          status: "running",
          bot: { name: "Ada" },
        },
        aheadCapped: true,
        ahead: 100,
      }),
      branch("q/1", { landed: true }),
      branch("q/2", { landed: true }),
    ];
    answers.listCodeBranches = async () => ({ branches });
    answers.deleteLandedCodeBranches = async (input: {
      body: { names: string[] };
    }) => {
      deleted.push(input.body.names);
      branches = branches.filter((it) => !it.landed);
      return { deleted: input.body.names, kept: [] };
    };
    await mount(<CodeBranchesPage />);
    const epic = await screen.findByTestId("code-branches-epics");
    // What the Branches tab counts follows the list, in place of what the
    // repository was opened with (#Q6834).
    const held = () =>
      alepha!.store.get(currentCodeRepoAtom)?.branches.map((it) => it.name);
    expect(held()).toEqual(["e/3", "main", "q/1", "q/2"]);
    expect(epic.textContent).toContain("#E3 The logbook");
    expect(epic.textContent).toContain("4 of 7 quests");
    expect(
      within(epic).getByTestId("code-branch-job").getAttribute("href"),
    ).toBe("/acme/jobs/11111111-1111-4111-8111-111111111111");
    expect(
      within(epic).getByTestId("code-branch-counts").getAttribute("aria-label"),
    ).toBe("100+ ahead, 2 behind");

    fireEvent.click(screen.getByTestId("code-branches-clean"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("q/1, q/2");
    expect(deleted).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleted).toEqual([["q/1", "q/2"]]));
    await waitFor(() => expect(screen.queryByText("q/1")).toBeNull());
    expect(screen.queryByTestId("code-branches-clean")).toBeNull();
    expect(held()).toEqual(["e/3", "main"]);

    fireEvent.change(screen.getByLabelText("Find a branch or a quest"), {
      target: { value: "#e3" },
    });
    expect(screen.getAllByTestId("code-branch-row")).toHaveLength(1);
  });

  it("keeps the list while it is read again after a deletion (#Q6820)", async ({
    expect,
  }) => {
    let branches = [
      branch("main", { isDefault: true }),
      branch("q/1", { landed: true }),
      branch("q/2"),
    ];
    let hold = false;
    let reads = 0;
    let answer = () => {};
    const drop = (names: string[]) => {
      branches = branches.filter((it) => !names.includes(it.name));
      hold = true;
    };
    answers.listCodeBranches = async () => {
      reads += 1;
      if (hold) {
        await new Promise<void>((resolve) => {
          answer = resolve;
        });
      }
      return { branches };
    };
    answers.deleteCodeBranch = async (input: { query: { name: string } }) => {
      drop([input.query.name]);
      return { ok: true };
    };
    answers.deleteLandedCodeBranches = async (input: {
      body: { names: string[] };
    }) => {
      drop(input.body.names);
      return { deleted: input.body.names, kept: [] };
    };
    await mount(<CodeBranchesPage />);
    await screen.findByText("q/1");
    const rows = () => screen.queryAllByTestId("code-branch-row").length;
    expect(rows()).toBe(3);

    const confirmed = async (before: number) => {
      const asked = reads;
      const dialog = await screen.findByRole("alertdialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
      await waitFor(() => expect(reads).toBe(asked + 1));
      expect(rows()).toBe(before);
      await act(async () => answer());
      await waitFor(() => expect(rows()).toBe(before - 1));
    };
    fireEvent.click(screen.getByTestId("code-branches-clean"));
    await confirmed(3);
    fireEvent.click(screen.getByRole("button", { name: "Actions on q/2" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /q\/2/ }));
    await confirmed(2);
  });

  it("lists what a tag brought, a line per quest, under what is not released", async ({
    expect,
  }) => {
    const entry = (sha: string, subject: string, quest?: number) =>
      ({
        sha: sha.repeat(40),
        subject,
        authorName: "Ada",
        authorEmail: "ada@example.com",
        authoredAt: 1,
        committedAt: 1,
        parents: [],
        quests: quest
          ? [{ number: quest, title: `Quest ${quest}`, status: "completed" }]
          : [],
      }) satisfies CodeLogEntry;
    const compared: string[] = [];
    const asked: unknown[] = [];
    const tag = (name: string, sha: string, committedAt: number) => ({
      name,
      sha,
      commit: { sha, subject: name, authorName: "Ada", committedAt },
    });
    const newest = {
      ...tag("1.1.0", SHA, 2),
      release: { title: "1.1.0", released: true },
    };
    answers.listCodeTags = async () => ({
      tags: [tag("1.0.0", OLD, 1), newest],
    });
    answers.listCodeDeployments = async () => ({
      deployments: [
        { app: "web", env: "production", commitSha: SHA, dirty: false, at: "" },
      ],
    });
    answers.getCodeSinceTag = async () => ({ tag: newest, commits: 1 });
    answers.getCodeCompare = async (input: {
      query: { base: string; head: string };
    }) => {
      const { base, head } = input.query;
      compared.push(`${base}...${head}`);
      return { commits: [entry("c", "feat: soon", 9)], ahead: 1 };
    };
    answers.listCodeTagCommits = async (input: unknown) => {
      asked.push(input);
      return {
        tags: [
          {
            tag: "1.1.0",
            commits: [
              entry("d", "feat: a part (#Q8)", 8),
              entry("e", "feat: the rest (#Q8)", 8),
              entry("f", "chore: a bump"),
            ],
            count: 3,
            countCapped: false,
          },
          { tag: "1.0.0", commits: [entry("1", "first")], countCapped: false },
        ],
      };
    };
    await mount(<CodeTagsPage />);
    await waitFor(() =>
      expect(screen.getAllByTestId("code-tag-line")).toHaveLength(4),
    );
    const [unreleased, latest, first] = screen.getAllByTestId("code-tag");
    expect(unreleased!.textContent).toContain("Unreleased");
    expect(
      within(latest!)
        .getAllByTestId("code-tag-line")
        .map((it) => it.querySelector("a")!.textContent),
    ).toEqual(["Quest 8", "a bump"]);
    expect(latest!.textContent).toContain("production");
    expect(
      within(latest!).getByTestId("code-tag-notes").getAttribute("href"),
    ).toBe("/acme/releases/1.1.0");
    expect(within(first!).queryByTestId("code-tag-notes")).toBeNull();
    expect(compared).toEqual(["1.1.0...main"]);
    expect(asked).toHaveLength(1);
  });

  it("draws the tags once the first screen is known, and asks nothing about a tagged head", async ({
    expect,
  }) => {
    let asked = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    answers.listCodeTags = async () => ({
      tags: [{ name: "1.0.0", sha: SHA }],
    });
    answers.listCodeDeployments = async () => ({ deployments: [] });
    answers.getCodeSinceTag = async () => {
      asked += 1;
      return { commits: 0 };
    };
    answers.listCodeTagCommits = async () => {
      await held;
      return { tags: [{ tag: "1.0.0", commits: [], countCapped: false }] };
    };
    await mount(<CodeTagsPage />, [{ name: "1.0.0", sha: SHA }]);
    expect(await screen.findByTestId("code-tags-loading")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("code-tag")).toBeNull();
    release();
    expect(await screen.findByTestId("code-tag")).toBeTruthy();
    expect(screen.queryByTestId("code-tags-loading")).toBeNull();
    expect(asked).toBe(0);
  });

  it("waits for the index under each tag, and stops asking once it has them (#Q6833)", async ({
    expect,
  }) => {
    const entry = (sha: string, subject: string) =>
      ({
        sha: sha.repeat(40),
        subject,
        authorName: "Ada",
        authorEmail: "ada@example.com",
        authoredAt: 1,
        committedAt: 1,
        parents: [],
        quests: [],
      }) satisfies CodeLogEntry;
    // Seven tags: the page reads the first five, the group under them its own.
    const names = [7, 6, 5, 4, 3, 2, 1].map((it) => `1.${it}.0`);
    const asked = { first: 0, rest: 0 };
    const indexed = new Set<string>();
    answers.listCodeTags = async () => ({
      tags: names.map((name, index) => ({
        name,
        sha: String(index + 1).repeat(40),
        commit: {
          sha: String(index + 1).repeat(40),
          subject: name,
          authorName: "Ada",
          committedAt: 100 - index,
        },
      })),
    });
    answers.listCodeDeployments = async () => ({ deployments: [] });
    answers.listCodeTagCommits = async (input: {
      query: { from?: string; limit: number };
    }) => {
      const { from, limit } = input.query;
      asked[from ? "rest" : "first"] += 1;
      const start = from ? names.indexOf(from) : 0;
      return {
        tags: names.slice(start, start + limit).map((tag) => ({
          tag,
          commits: indexed.has(tag) ? [entry("c", `feat: in ${tag}`)] : [],
          count: indexed.has(tag) ? 1 : undefined,
          countCapped: false,
          indexing: !indexed.has(tag),
        })),
      };
    };
    // What no tag has waits the same way.
    answers.getCodeSinceTag = async () => ({
      tag: { name: "1.7.0", sha: SHA },
      commits: 1,
    });
    answers.getCodeCompare = async () => {
      const indexing = !indexed.has("main");
      return { commits: indexing ? [] : [entry("d", "feat: soon")], indexing };
    };
    await mount(<CodeTagsPage />);
    await waitFor(() => expect(asked).toEqual({ first: 1, rest: 1 }));
    const waiting = () => screen.queryAllByTestId("code-tag-loading").length;
    await waitFor(() => expect(waiting()).toBe(8));
    const clock = alepha!.inject(DateTimeProvider);
    const tick = () =>
      act(async () => {
        await clock.travel([3, "seconds"]);
      });

    // The newest is indexed first, and the others keep waiting.
    indexed.add("1.7.0");
    await tick();
    await waitFor(() => expect(screen.getByText("in 1.7.0")).toBeTruthy());
    expect(waiting()).toBe(7);

    // Nobody looks: nothing is asked.
    let hidden = true;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hidden,
    });
    try {
      const before = { ...asked };
      await tick();
      await tick();
      expect(asked).toEqual(before);
      hidden = false;

      for (const name of ["main", ...names]) indexed.add(name);
      // More than once: a poll that stops during `travel` can make it skip
      // the next one.
      await waitFor(async () => {
        await tick();
        expect(waiting()).toBe(0);
      });
      expect(screen.getAllByTestId("code-tag-line")).toHaveLength(8);

      const done = { ...asked };
      await act(async () => {
        await clock.travel([30, "seconds"]);
      });
      expect(asked).toEqual(done);
    } finally {
      delete (document as unknown as Record<string, unknown>).hidden;
    }
  });

  it("reads what a tag brought when the first answer was older than the tag", async ({
    expect,
  }) => {
    const tag = (name: string, sha: string) => ({ name, sha });
    const asked: unknown[] = [];
    answers.listCodeTags = async () => ({
      tags: [tag("1.1.0", SHA), tag("1.0.0", OLD)],
    });
    answers.listCodeDeployments = async () => ({ deployments: [] });
    answers.listCodeTagCommits = async (input: {
      query: { from?: string };
    }) => {
      asked.push(input.query.from);
      const old = { tag: "1.0.0", commits: [], count: 4, countCapped: false };
      return {
        tags: input.query.from
          ? [{ tag: "1.1.0", commits: [], count: 7, countCapped: false }, old]
          : [old],
      };
    };
    await mount(<CodeTagsPage />, [tag("1.1.0", SHA)]);
    await waitFor(() =>
      expect(screen.getAllByTestId("code-tag")[0]!.textContent).toContain("7"),
    );
    expect(asked).toEqual([undefined, "1.1.0"]);
  });

  it("opens the branch and tag menu on a desktop, and goes to the one picked", async ({
    expect,
  }) => {
    const visited: string[] = [];
    await mount(
      <CodeRevisionMenu
        projectSlug="acme"
        revision={{ name: "main", kind: "branch", sha: SHA }}
      />,
    );
    const detail = alepha!.store.get(currentCodeRepoAtom)!;
    alepha!.store.set(currentCodeRepoAtom, {
      ...detail,
      branches: [...detail.branches, { name: "e/3", sha: OLD }],
      tags: [{ name: "1.0.0", sha: OLD }],
    });
    alepha!.inject(ReactRouter).push = async (path: string) => {
      visited.push(path);
    };
    const pick = async (name: string) => {
      fireEvent.click(screen.getByTestId("code-revision-menu"));
      fireEvent.click(await screen.findByRole("menuitem", { name }));
    };

    fireEvent.click(screen.getByTestId("code-revision-menu"));
    expect(
      within(await screen.findByRole("group", { name: "Branches" }))
        .getAllByRole("menuitem")
        .map((it) => it.textContent),
    ).toEqual(["main", "e/3"]);
    expect(
      within(screen.getByRole("group", { name: "Tags" }))
        .getAllByRole("menuitem")
        .map((it) => it.textContent),
    ).toEqual(["1.0.0"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "e/3" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await pick("1.0.0");
    expect(visited).toEqual(["/acme/code/tree/e/3", "/acme/code/tree/1.0.0"]);
  });
});
