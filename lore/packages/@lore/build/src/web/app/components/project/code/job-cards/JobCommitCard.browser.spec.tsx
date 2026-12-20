import type { PullRequestState, TraceStepCard } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  type JobChildCardContext,
  JobChildCardRegistry,
  type JobChildCardStep,
  ProjectShellRegistry,
} from "@lore/core/web";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { BuildI18n } from "../../../../services/BuildI18n.ts";
import { BuildShell } from "../../../../shell/BuildShell.ts";
import { JobCommitBranches } from "./JobCommitBranches.ts";
import { useJobCommitCards } from "./useJobCommitCards.tsx";

const SHA_1 = "3f9c2a1".padEnd(40, "0");
const SHA_2 = "8b1d4e2".padEnd(40, "0");
const PARENT = "1a2b3c4".padEnd(40, "0");

let pullRequests: PullRequestState[] = [];
const reads: string[] = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getJob: async () => {
        reads.push("job");
        return { id: "job-1", pullRequests };
      },
      getCodeCommit: async (input: { params: { sha: string } }) => {
        reads.push(`commit:${input.params.sha.slice(0, 7)}`);
        return { sha: input.params.sha, parents: [PARENT] };
      },
      getCodeDiff: async (input: { query: { from?: string; to: string } }) => {
        reads.push(
          `diff:${input.query.from?.slice(0, 7)}..${input.query.to.slice(0, 7)}`,
        );
        return {
          to: input.query.to,
          total: 3,
          files: [
            { path: "a.ts", additions: 40, deletions: 1 },
            { path: "b.ts", additions: 18, deletions: 0 },
            { path: "c.ts" },
          ],
        };
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

const pr = (over: Partial<PullRequestState>): PullRequestState =>
  ({
    number: 12,
    title: "q/6",
    state: "open",
    checks: "pending",
    review: "none",
    headRef: "q/6",
    baseRef: "main",
    url: "https://github.com/acme/app/pull/12",
    ...over,
  }) as PullRequestState;

const git = (
  id: string,
  card: Partial<Extract<TraceStepCard, { type: "git" }>>,
): JobChildCardStep => ({
  id,
  name: "Bash",
  state: "done",
  card: {
    type: "git",
    command: "git push",
    exitCode: 0,
    outputTail: [],
    outputLines: 0,
    commits: [],
    pushed: false,
    ...card,
  },
});

const boot = async (capabilities?: string[]) => {
  const alepha = Alepha.create()
    .with({ provide: LinkProvider, use: FakeLinkProvider })
    .with(AlephaLogger)
    .with(AlephaDateTime)
    .with(AlephaReact)
    .with(AlephaReactI18n)
    .with(AlephaReactRouter)
    .with(StubRoutes);
  alepha.inject(I18n);
  alepha.inject(BuildI18n);
  alepha.inject(ProjectShellRegistry);
  alepha.inject(JobChildCardRegistry);
  alepha.inject(BuildShell);
  await alepha.start();
  await alepha.inject(I18nProvider).setLang("en");
  alepha.store.set(
    currentProjectAtom,
    projectFixture({
      id: 7,
      slug: "acme",
      ...(capabilities ? { capabilities: capabilities as never } : {}),
    }),
  );
  return alepha;
};

const Harness = (props: { context: JobChildCardContext }) => {
  const renderer = useJobCommitCards(props.context);
  return (
    <>
      {props.context.toolSteps.map((step) => (
        <div key={step.id} data-testid={`step-${step.id}`}>
          {renderer.renderForStep(step)}
        </div>
      ))}
    </>
  );
};

const steps = [
  git("c1", {
    command: 'git commit -m "feat: route (#Q6)"',
    commits: [{ sha: SHA_1, message: "feat: route (#Q6)" }],
  }),
  git("p1", { pushed: true, branch: "q/6" }),
  git("c2", {
    command: 'git commit -m "test: spec (#Q6)"',
    commits: [{ sha: SHA_2, message: "test: spec (#Q6)" }],
  }),
  git("p2", { pushed: true, branch: "q/6" }),
];

const draw = (alepha: Alepha, toolSteps = steps) =>
  render(
    <AlephaContext.Provider value={alepha}>
      <Harness
        context={{
          projectId: 7,
          projectSlug: "acme",
          hostJobId: "job-1",
          hostJobIds: ["job-1"],
          running: false,
          toolSteps,
          branch: "q/6",
        }}
      />
    </AlephaContext.Provider>,
  );

const stateOf = (step: string) =>
  screen
    .getAllByTestId("job-commit-step")
    .find((it) => it.getAttribute("data-step") === step)
    ?.getAttribute("data-state");

describe("Commit and branch card (#E245, #Q5770)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
    pullRequests = [];
    reads.length = 0;
  });

  it("groups pushes by branch: one card at the last push, a row for the earlier one", () => {
    const grouped = JobCommitBranches.group(steps, "q/6");
    expect([...grouped.branches.keys()]).toEqual(["p2"]);
    expect(grouped.branches.get("p2")).toMatchObject({
      branch: "q/6",
      pushes: 2,
      commits: [
        { sha: SHA_1, message: "feat: route (#Q6)" },
        { sha: SHA_2, message: "test: spec (#Q6)" },
      ],
    });
    expect(grouped.earlier.get("p1")).toEqual({ branch: "q/6", commits: 1 });
  });

  it("is registered by BuildShell, and shows Pushed only until a pull request exists", async () => {
    const alepha = await boot();
    expect(
      alepha
        .inject(JobChildCardRegistry)
        .entries()
        .some((entry) => entry.key === "build-commit"),
    ).toBe(true);
    draw(alepha);
    expect(screen.getAllByTestId("job-commit-card")).toHaveLength(1);
    expect(screen.getByTestId("step-p1").textContent).toBe(
      "q/6pushed 1 commit",
    );
    const card = screen.getByTestId("step-p2");
    expect(screen.getByTestId("job-commit-sha").textContent).toBe("8b1d4e2");
    expect(screen.getByTestId("job-commit-message").textContent).toBe(
      "test: spec (#Q6)",
    );
    expect(card.textContent).toContain("feat: route (#Q6)");
    await waitFor(() =>
      expect(screen.getByTestId("job-commit-lines").textContent).toBe("+58 -1"),
    );
    expect(screen.getByTestId("job-commit-files").textContent).toBe("3 files");
    expect(reads).toContain("diff:1a2b3c4..8b1d4e2");
    // Two commits: the range the counts cover.
    await waitFor(() =>
      expect(screen.getByTestId("job-commit-diff").getAttribute("href")).toBe(
        `/acme/code/compare/${PARENT}...${SHA_2}`,
      ),
    );
    expect(stateOf("pushed")).toBe("done");
    expect(stateOf("verify")).toBe("waiting");
    expect(stateOf("landed")).toBe("waiting");
    await alepha.stop();
  });

  it("follows the pull request: Verify running, then failed with its run", async () => {
    pullRequests = [pr({ checks: "pending" })];
    const alepha = await boot();
    const view = draw(alepha);
    await waitFor(() => expect(stateOf("verify")).toBe("active"));
    expect(screen.getByTestId("job-commit-diff").textContent).toBe(
      "Pull request #12",
    );
    view.unmount();
    await alepha.stop();

    pullRequests = [
      pr({
        checks: "failing",
        failingChecks: [
          { id: 1, name: "gate (lore)", url: "https://ci.example/run/9" },
        ],
      }),
    ];
    const again = await boot();
    draw(again);
    await waitFor(() => expect(stateOf("verify")).toBe("failed"));
    expect(
      screen.getByTestId("job-commit-failed-run").getAttribute("href"),
    ).toBe("https://ci.example/run/9");
    expect(stateOf("landed")).toBe("waiting");
    await again.stop();
  });

  it("reads Landed once the pull request merged", async () => {
    pullRequests = [
      pr({
        state: "merged",
        checks: "passing",
        mergedAt: "2026-12-20T10:00:00Z",
      }),
    ];
    const alepha = await boot();
    draw(alepha);
    await waitFor(() => expect(stateOf("landed")).toBe("done"));
    expect(stateOf("verify")).toBe("done");
    await alepha.stop();
  });

  it("is invisible on a project without the build capability", async () => {
    const alepha = await boot(["plan", "remember", "chat", "prompts"]);
    draw(alepha);
    expect(screen.queryByTestId("job-commit-card")).toBeNull();
    expect(reads).toEqual([]);
    await alepha.stop();
  });
});
