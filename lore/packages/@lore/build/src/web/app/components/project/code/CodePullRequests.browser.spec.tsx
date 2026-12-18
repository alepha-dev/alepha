import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n, ResourceRailRegistry } from "@lore/core/web";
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
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { ListChecks } from "lucide-react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { CodePullRequestDetail } from "../../../../../api/schemas/codePullRequestDetailSchema.ts";
import { currentCodeRepoAtom } from "../../../atoms/currentCodeRepoAtom.ts";
import { BuildI18n } from "../../../services/BuildI18n.ts";
import CodePullRequestPage from "./CodePullRequestPage.tsx";
import CodePullRequestsPage from "./CodePullRequestsPage.tsx";

const HEAD_SHA = "b".repeat(40);
const OLD_SHA = "a".repeat(40);
const JOB_ID = "11111111-1111-4111-8111-111111111111";

const samplePr: CodePullRequestDetail = {
  id: "22222222-2222-4222-8222-222222222222",
  projectId: 7,
  repositoryId: 3,
  repositorySlug: "api",
  number: 4,
  title: "Add Lore PR web UI (#Q5445)",
  body: "Implements **native pull requests**.",
  headRef: "feat/lore-pr",
  baseRef: "main",
  headSha: HEAD_SHA,
  state: "open",
  checks: "failing",
  review: "approved",
  mergeableState: "clean",
  authorId: "33333333-3333-4333-8333-333333333333",
  author: {
    id: "33333333-3333-4333-8333-333333333333",
    name: "Alice",
    username: "alice",
  },
  commentCount: 2,
  url: "https://lore.example.app/acme/code/api/pulls/4",
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:10:00.000Z",
  comments: [
    {
      id: "44444444-4444-4444-8444-444444444444",
      pullRequestId: "22222222-2222-4222-8222-222222222222",
      authorId: "55555555-5555-4555-8555-555555555555",
      author: {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Bob",
        username: "bob",
      },
      body: "Outdated inline note on old commit",
      path: "src/app.ts",
      side: "new",
      line: 1,
      commitSha: OLD_SHA,
      outdated: true,
      createdAt: "2026-12-18T12:02:00.000Z",
      updatedAt: "2026-12-18T12:02:00.000Z",
    },
    {
      id: "66666666-6666-4666-8666-666666666666",
      pullRequestId: "22222222-2222-4222-8222-222222222222",
      authorId: "55555555-5555-4555-8555-555555555555",
      author: {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Bob",
        username: "bob",
      },
      body: "Looks good on this line",
      path: "src/app.ts",
      side: "new",
      line: 2,
      commitSha: HEAD_SHA,
      outdated: false,
      createdAt: "2026-12-18T12:05:00.000Z",
      updatedAt: "2026-12-18T12:05:00.000Z",
    },
  ],
  reviews: [
    {
      id: "77777777-7777-4777-8777-777777777777",
      pullRequestId: "22222222-2222-4222-8222-222222222222",
      authorId: "55555555-5555-4555-8555-555555555555",
      author: {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Bob",
        username: "bob",
      },
      state: "approved",
      body: "Ship it!",
      commitSha: HEAD_SHA,
      createdAt: "2026-12-18T12:08:00.000Z",
    },
  ],
  statuses: [
    {
      id: "88888888-8888-4888-8888-888888888888",
      repositoryId: 3,
      sha: HEAD_SHA,
      context: "ci/verify",
      state: "failing",
      description: "1 spec failed",
      createdAt: "2026-12-18T12:09:00.000Z",
      updatedAt: "2026-12-18T12:09:00.000Z",
    },
  ],
  failingChecks: [{ id: 1, name: "ci/verify" }],
};

const calls: Array<[string, unknown]> = [];

class TestRoutes {
  projectJob = $page({
    name: "projectJob",
    path: "/:projectSlug/jobs/:jobId",
  });
}

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listCodePullRequests: async (input: unknown) => {
        calls.push(["listCodePullRequests", input]);
        return { pullRequests: [samplePr], total: 1 };
      },
      getCodePullRequest: async (input: unknown) => {
        calls.push(["getCodePullRequest", input]);
        return samplePr;
      },
      listCodeBranches: async () => ({
        branches: [
          {
            name: "main",
            sha: OLD_SHA,
            isDefault: true,
            ahead: 0,
            aheadCapped: false,
            behind: 0,
            behindCapped: false,
            indexing: false,
          },
          {
            name: "feat/lore-pr",
            sha: HEAD_SHA,
            isDefault: false,
            ahead: 1,
            aheadCapped: false,
            behind: 0,
            behindCapped: false,
            indexing: false,
          },
        ],
      }),
      getPullRequestCarriers: async () => ({
        items: [
          {
            url: samplePr.url,
            quests: [
              { number: 5445, title: "Lore PR web UI", status: "in_progress" },
            ],
            epics: [{ number: 225, title: "Lore PR", status: "in_progress" }],
          },
        ],
      }),
      listPullRequestJobs: async () => ({
        items: [
          {
            id: JOB_ID,
            status: "succeeded",
            prompt: "work-quest",
            turns: 12,
            inputTokens: 45000,
            outputTokens: 3200,
            costUsd: 0.42,
            queuedAt: "2026-12-18T11:50:00.000Z",
          },
        ],
      }),
      getLanding: async () => ({ open: false }),
      landProjectPullRequest: async (input: unknown) => {
        calls.push(["landProjectPullRequest", input]);
        return { status: "started", jobId: JOB_ID };
      },
      createCodePullRequestComment: async (input: unknown) => {
        calls.push(["createCodePullRequestComment", input]);
        return samplePr.comments[1];
      },
      resolveCodePullRequestComment: async (input: unknown) => {
        calls.push(["resolveCodePullRequestComment", input]);
        return { ...samplePr.comments[1], resolvedAt: "2026-12-18T12:20:00Z" };
      },
      getCodeCompare: async () => ({
        base: { name: "main", sha: OLD_SHA, kind: "branch" },
        head: { name: "feat/lore-pr", sha: HEAD_SHA, kind: "branch" },
        mergeBase: OLD_SHA,
        mergeBaseCapped: false,
        ahead: 1,
        aheadCapped: false,
        behind: 0,
        behindCapped: false,
        indexing: false,
        commits: [
          {
            sha: HEAD_SHA,
            subject: "feat: add PR page (#Q5445)",
            authorName: "Alice",
            authorEmail: "alice@example.app",
            committedAt: 1_766_060_000,
            quests: [
              { number: 5445, title: "Lore PR web UI", status: "in_progress" },
            ],
          },
        ],
      }),
      getCodeDiff: async () => ({
        from: OLD_SHA,
        to: HEAD_SHA,
        total: 1,
        page: 0,
        pageSize: 50,
        partial: false,
        files: [
          {
            path: "src/app.ts",
            kind: "modified",
            oldSha: OLD_SHA,
            newSha: HEAD_SHA,
            generated: false,
            submodule: false,
            status: "loaded",
            additions: 1,
            deletions: 0,
            newLineCount: 2,
            hunks: [
              {
                oldStart: 1,
                oldLines: 1,
                newStart: 1,
                newLines: 2,
                lines: [
                  {
                    kind: "context",
                    oldLine: 1,
                    newLine: 1,
                    text: "export const ok = true;",
                    anchor: "src/app.ts:new:1",
                  },
                  {
                    kind: "add",
                    newLine: 2,
                    text: "export const pr = 4;",
                    anchor: "src/app.ts:new:2",
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
  }
}

const bootApp = async (): Promise<Alepha> => {
  const alepha = Alepha.create()
    .with(AlephaLogger)
    .with(AlephaDateTime)
    .with({ provide: LinkProvider, use: FakeLinkProvider })
    .with(AlephaReact)
    .with(AlephaReactAuth)
    .with(AlephaReactRouter)
    .with(AlephaReactI18n)
    .with(TestRoutes);
  alepha.inject(I18n);
  alepha.inject(BuildI18n);
  alepha.inject(ResourceRailRegistry).register({
    resource: "pull-request",
    key: "requirements",
    order: 40,
    labelKey: "code.pr.rail.linked",
    icon: ListChecks,
    useValue: (subject) =>
      subject.epicNumbers?.includes(225) ? (
        <span data-testid="pr-rail-req-slot">#S12</span>
      ) : undefined,
  });
  await alepha.start();
  await alepha.inject(I18nProvider).setLang("en");
  alepha.store.set(currentProjectAtom, {
    ...projectFixture({
      id: 7,
      slug: "acme",
      title: "Acme",
      permissions: ["code:read", "code:write", "machine:read", "project:read"],
      capabilities: ["build", "prompts"],
    }),
    jobMergePolicy: "lore",
  });
  alepha.store.set(currentCodeRepoAtom, {
    repository: {
      id: 3,
      slug: "api",
      defaultBranch: "main",
      projectId: 7,
      backend: "local",
      cloneUrl: "https://lore.example.app/acme/api.git",
      createdAt: "2026-12-18T10:00:00.000Z",
    },
    branches: [
      { name: "main", sha: OLD_SHA },
      { name: "feat/lore-pr", sha: HEAD_SHA },
    ],
    tags: [],
    indexing: false,
  });
  return alepha;
};

describe("Lore PR web UI (#Q5445)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    document.documentElement.classList.remove("dark");
    calls.length = 0;
    await alepha?.stop();
    alepha = undefined;
  });

  it("renders PR list with linked quest/epic pills, badges, and New PR sheet in light and dark themes", async ({
    expect,
  }) => {
    alepha = await bootApp();
    for (const dark of [false, true]) {
      document.documentElement.classList.toggle("dark", dark);
      const { unmount } = render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <CodePullRequestsPage />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      expect(
        await screen.findByText("Add Lore PR web UI (#Q5445)"),
      ).toBeTruthy();
      expect(await screen.findByText("#Q5445")).toBeTruthy();
      expect(screen.getByText("#E225")).toBeTruthy();
      expect(screen.getByTestId("pr-checks-badge")).toBeTruthy();
      expect(screen.getByTestId("pr-review-badge")).toBeTruthy();
      expect(screen.getByTestId("pr-list-new")).toBeTruthy();
      unmount();
    }
  });

  it("renders PR detail tabs, inline comments, agent-native rail, Land this PR, and merge warning", async ({
    expect,
  }) => {
    alepha = await bootApp();
    document.documentElement.classList.add("dark");
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <CodePullRequestPage pullRequest={samplePr} />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    // Overview tab & agent-native rail
    expect(await screen.findByTestId("pr-overview-tab")).toBeTruthy();
    expect(screen.getByTestId("pr-comment-outdated")).toBeTruthy();
    expect(await screen.findByTestId("pr-rail-linked")).toBeTruthy();
    expect(await screen.findByTestId("pr-rail-jobs")).toBeTruthy();
    expect(await screen.findByTestId("pr-rail-req-slot")).toBeTruthy();
    expect(screen.getByTestId("pr-rail-statuses")).toBeTruthy();

    // Land this PR trigger
    fireEvent.click(await screen.findByTestId("pr-rail-land"));
    await waitFor(() => {
      expect(calls.some(([name]) => name === "landProjectPullRequest")).toBe(
        true,
      );
    });

    // Merge dialog shows checks warning banner when failing
    fireEvent.click(screen.getByTestId("pr-action-merge"));
    expect(await screen.findByTestId("pr-merge-checks-warning")).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel"));

    // Switch to Files changed tab -> inline thread + resolve + add comment composer
    fireEvent.click(screen.getByText("Files changed"));
    expect(await screen.findByTestId("pr-files-tab")).toBeTruthy();
    expect(await screen.findByText("Looks good on this line")).toBeTruthy();

    fireEvent.click(screen.getAllByTestId("pr-thread-resolve")[0]!);
    await waitFor(() => {
      expect(
        calls.some(([name]) => name === "resolveCodePullRequestComment"),
      ).toBe(true);
    });

    fireEvent.click(screen.getByTestId("diff-add-comment-src/app.ts:new:2"));
    const input = await screen.findByTestId("pr-inline-composer-input");
    fireEvent.change(input, { target: { value: "Nice clean change" } });
    fireEvent.click(screen.getByTestId("pr-inline-composer-submit"));
    await waitFor(() => {
      expect(
        calls.some(([name]) => name === "createCodePullRequestComment"),
      ).toBe(true);
    });
  });
});
