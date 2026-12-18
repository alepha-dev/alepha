import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  JobChildCardRegistry,
  ProjectShellRegistry,
} from "@lore/core/web";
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
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { CiChildRun } from "../../../../../../api/schemas/ciChildRunSchema.ts";
import { BuildI18n } from "../../../../services/BuildI18n.ts";
import { BuildShell } from "../../../../shell/BuildShell.ts";
import JobChildCiCard from "./JobChildCiCard.tsx";
import { jobChildStepKey, matchChildCiRuns } from "./matchChildCiRuns.ts";

const PARENT_JOB_ID = "00000000-0000-4000-8000-000000000001";
const RUN_1_ID = "11111111-1111-4111-8111-111111111111";
const RUN_2_ID = "22222222-2222-4222-8222-222222222222";
const JOB_BUILD_ID = "33333333-3333-4333-8333-333333333333";
const JOB_TEST_ID = "44444444-4444-4444-8444-444444444444";

const makeRun = (over: Partial<CiChildRun> = {}): CiChildRun => ({
  id: RUN_1_ID,
  projectId: 7,
  repositoryId: 3,
  repoSlug: "web",
  pipelineId: "55555555-5555-4555-8555-555555555555",
  runNumber: 14,
  pipelineSlug: "verify",
  pipelineName: "Verify",
  event: "child",
  ref: "lore/job-abc",
  sha: "a".repeat(40),
  pullRequestNumber: null,
  parentJobId: PARENT_JOB_ID,
  status: "failed",
  startedAt: "2026-12-18T12:00:00.000Z",
  endedAt: "2026-12-18T12:00:45.000Z",
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:45.000Z",
  jobs: [
    {
      id: JOB_BUILD_ID,
      runId: RUN_1_ID,
      jobKey: "build",
      name: "Build",
      needs: [],
      status: "succeeded",
      machineId: null,
      machineSlug: "vps-1",
      hostJobId: null,
      startedAt: "2026-12-18T12:00:00.000Z",
      endedAt: "2026-12-18T12:00:15.000Z",
      exitCode: 0,
      stepsSummary: null,
      createdAt: "2026-12-18T12:00:00.000Z",
      updatedAt: "2026-12-18T12:00:15.000Z",
    },
    {
      id: JOB_TEST_ID,
      runId: RUN_1_ID,
      jobKey: "test",
      name: "Test",
      needs: ["build"],
      status: "failed",
      machineId: null,
      machineSlug: "vps-1",
      hostJobId: null,
      startedAt: "2026-12-18T12:00:15.000Z",
      endedAt: "2026-12-18T12:00:45.000Z",
      exitCode: 1,
      stepsSummary: null,
      createdAt: "2026-12-18T12:00:00.000Z",
      updatedAt: "2026-12-18T12:00:45.000Z",
    },
  ],
  ...over,
});

const logRequests: string[] = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getCiJobLogs: async (input: { params: { jobId: string } }) => {
        logRequests.push(input.params.jobId);
        if (input.params.jobId === JOB_BUILD_ID) {
          return {
            job: makeRun().jobs[0]!,
            stdout: [
              "::group::0:Compile",
              "compiled ok",
              "::endgroup::0:0:800",
            ].join("\n"),
            stderr: "",
            next: { stdout: 60, stderr: 0 },
          };
        }
        return {
          job: makeRun().jobs[1]!,
          stdout: [
            "::group::0:Install",
            "packages ready",
            "::endgroup::0:0:500",
            "::group::1:Unit tests",
            "FAIL test/math.spec.ts",
            "::endgroup::1:1:1400",
          ].join("\n"),
          stderr: "",
          next: { stdout: 100, stderr: 0 },
        };
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

describe("JobChildCiCard & matchChildCiRuns (#E236, #Q5599)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
    logRequests.length = 0;
  });

  it("matches child CI runs to ci_run steps by run ID / pipelineSlug and puts unmatched runs in timestamp-ordered fallback", ({
    expect,
  }) => {
    const run1 = makeRun({
      id: RUN_1_ID,
      runNumber: 14,
      pipelineSlug: "verify",
      createdAt: "2026-12-18T12:00:00.000Z",
    });
    const run2 = makeRun({
      id: RUN_2_ID,
      runNumber: 15,
      pipelineSlug: "lint",
      pipelineName: "Lint",
      createdAt: "2026-12-18T12:02:00.000Z",
    });

    const step1 = {
      id: "step-ci-1",
      name: "mcp__lore__ci_run",
      state: "done" as const,
      result: `Started run #14 (${RUN_1_ID})`,
    };
    const readStep = {
      id: "step-read-1",
      name: "Read",
      state: "done" as const,
    };

    const matched = matchChildCiRuns([run2, run1], [readStep, step1]);
    expect(
      matched.byStepKey.get(jobChildStepKey(step1))?.map((r) => r.id),
    ).toEqual([RUN_1_ID]);
    expect(matched.fallback.map((r) => r.id)).toEqual([RUN_2_ID]);
  });

  it("renders compact card with pipeline, #runNumber, status, duration, deep link, and expandable per-step logs", async ({
    expect,
  }) => {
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
    const registry = alepha.inject(JobChildCardRegistry);
    alepha.inject(BuildShell);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, slug: "acme" }),
    );

    // Verify BuildShell registered `build-ci` in `JobChildCardRegistry`.
    expect(registry.entries().some((entry) => entry.key === "build-ci")).toBe(
      true,
    );

    const run = makeRun();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobChildCiCard projectId={7} projectSlug="acme" run={run} />
      </AlephaContext.Provider>,
    );

    expect(screen.getByTestId("job-child-ci-card").textContent).toContain(
      "Verify",
    );
    expect(screen.getByTestId("job-child-ci-card").textContent).toContain(
      "#14",
    );
    expect(screen.getByTestId("job-child-ci-duration").textContent).toBe(
      "45.0s",
    );
    const link = screen.getByTestId("job-child-ci-link") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(
      `/acme/code/web/ci/runs/${RUN_1_ID}`,
    );

    // Collapsed initially — no logs fetched yet.
    expect(screen.queryByTestId("job-child-ci-body")).toBeNull();
    expect(logRequests).toEqual([]);

    // Expand card -> loads failed `Test` job logs first and auto-opens failed step.
    fireEvent.click(screen.getByTestId("job-child-ci-toggle"));
    await waitFor(() =>
      expect(screen.getByTestId("job-child-ci-body").textContent).toContain(
        "FAIL test/math.spec.ts",
      ),
    );
    expect(logRequests).toEqual([JOB_TEST_ID]);

    // Switching to the `Build` job tab fetches its logs.
    const tabs = screen.getAllByTestId("job-child-ci-job-tab");
    expect(tabs).toHaveLength(2);
    fireEvent.click(tabs[0]!);
    await waitFor(() =>
      expect(logRequests).toEqual([JOB_TEST_ID, JOB_BUILD_ID]),
    );

    await alepha.stop();
  });
});
