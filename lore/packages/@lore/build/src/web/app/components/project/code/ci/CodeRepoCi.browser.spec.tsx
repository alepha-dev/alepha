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
import { afterEach, beforeAll, describe, it } from "vitest";

import type { CiPipeline } from "../../../../../../api/schemas/ciPipelineSchema.ts";
import type { CiRunDetail } from "../../../../../../api/schemas/ciRunDetailSchema.ts";
import type { CodePullRequestDetail } from "../../../../../../api/schemas/codePullRequestDetailSchema.ts";
import { currentCodeRepoAtom } from "../../../../atoms/currentCodeRepoAtom.ts";
import { BuildI18n } from "../../../../services/BuildI18n.ts";
import { CiDefaultMachineCard } from "../../settings/CiDefaultMachineCard.tsx";
import ProjectSettingsPipelineRunsPage from "../../settings/ProjectSettingsPipelineRunsPage.tsx";
import ProjectSettingsPipelinesPage from "../../settings/ProjectSettingsPipelinesPage.tsx";
import CodePullRequestRail from "../CodePullRequestRail.tsx";
import CodeRepoCiRunPage from "./CodeRepoCiRunPage.tsx";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const JOB_BUILD_ID = "22222222-2222-4222-8222-222222222222";
const JOB_TEST_ID = "33333333-3333-4333-8333-333333333333";
const MACHINE_ID = "44444444-4444-4444-8444-444444444444";

const samplePipeline: CiPipeline = {
  id: "55555555-5555-4555-8555-555555555555",
  projectId: 7,
  repositoryId: 3,
  slug: "verify",
  name: "Verify",
  enabled: true,
  triggers: {
    pull_request: { branches: ["main"] },
    dispatch: {},
  },
  jobs: {
    build: { name: "Build", steps: [{ name: "Build", run: "yarn build" }] },
    test: {
      name: "Test",
      needs: ["build"],
      steps: [{ name: "Test", run: "yarn test" }],
    },
  },
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:00.000Z",
};

const sampleRun: CiRunDetail = {
  id: RUN_ID,
  projectId: 7,
  repositoryId: 3,
  pipelineId: samplePipeline.id,
  runNumber: 12,
  pipelineSlug: "verify",
  pipelineName: "Verify",
  event: "pull_request",
  ref: "feat/ci-ui",
  sha: "a".repeat(40),
  pullRequestNumber: 4,
  status: "failed",
  startedAt: "2026-12-18T12:00:00.000Z",
  endedAt: "2026-12-18T12:01:05.000Z",
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:01:05.000Z",
  jobs: [
    {
      id: JOB_BUILD_ID,
      runId: RUN_ID,
      jobKey: "build",
      name: "Build",
      needs: [],
      status: "succeeded",
      machineId: MACHINE_ID,
      machineSlug: "vps-runner-1",
      startedAt: "2026-12-18T12:00:00.000Z",
      endedAt: "2026-12-18T12:00:30.000Z",
      exitCode: 0,
      createdAt: "2026-12-18T12:00:00.000Z",
      updatedAt: "2026-12-18T12:00:30.000Z",
    },
    {
      id: JOB_TEST_ID,
      runId: RUN_ID,
      jobKey: "test",
      name: "Test",
      needs: ["build"],
      status: "failed",
      machineId: MACHINE_ID,
      machineSlug: "vps-runner-1",
      startedAt: "2026-12-18T12:00:30.000Z",
      endedAt: "2026-12-18T12:01:05.000Z",
      exitCode: 1,
      createdAt: "2026-12-18T12:00:00.000Z",
      updatedAt: "2026-12-18T12:01:05.000Z",
    },
  ],
};

let calls: Array<[string, unknown]> = [];
let activeRunOverride: CiRunDetail | undefined;

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listGitRepositories: async () => ({
        repositories: [
          {
            id: 3,
            projectId: 7,
            slug: "api",
            defaultBranch: "main",
            backend: "local",
            cloneUrl: "http://localhost/acme/api.git",
            createdAt: "2026-12-18T12:00:00.000Z",
            updatedAt: "2026-12-18T12:00:00.000Z",
          },
        ],
      }),
      listCiPipelines: async () => ({ pipelines: [samplePipeline] }),
      listCiPipelinePresets: async () => ({ presets: [] }),
      listCiRuns: async () => ({ runs: [activeRunOverride ?? sampleRun] }),
      getCiRun: async () => activeRunOverride ?? sampleRun,
      getCiJobLogs: async () => ({
        job: sampleRun.jobs[1]!,
        stdout: [
          "::group::0:Install",
          "packages installed",
          "::endgroup::0:0:500",
          "::group::1:Unit tests",
          "AssertionError: expected 1 to be 2",
          "::endgroup::1:1:1200",
        ].join("\n"),
        stderr: "",
        next: { stdout: 100, stderr: 0 },
      }),
      rerunCiRun: async (input: unknown) => {
        calls.push(["rerunCiRun", input]);
        return {
          ...sampleRun,
          id: "99999999-9999-4999-8999-999999999999",
          runNumber: 13,
        };
      },
      listMachines: async () => ({
        items: [{ id: MACHINE_ID, slug: "vps-runner-1", label: "Primary" }],
      }),
      getDefaultCiMachine: async () => ({ defaultCiMachineId: MACHINE_ID }),
      setDefaultCiMachine: async (input: unknown) => {
        calls.push(["setDefaultCiMachine", input]);
        return { defaultCiMachineId: MACHINE_ID };
      },
      listPullRequestJobs: async () => ({ items: [] }),
    });
  }
}

class StubRouter {
  home = $page({ path: "/", component: () => null });
  projectSettingsPipelines = $page({
    path: "/:projectSlug/settings/pipelines",
    component: () => null,
  });
  projectSettingsPipelineRuns = $page({
    path: "/:projectSlug/settings/pipelines/runs",
    component: () => null,
  });
  projectSettingsPipelineRun = $page({
    path: "/:projectSlug/settings/pipelines/runs/:repoSlug/:runId",
    component: () => null,
  });
}

async function bootHarness() {
  calls = [];
  activeRunOverride = undefined;
  const alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
    .with({ provide: LinkProvider, use: FakeLinkProvider })
    .with(AlephaLogger)
    .with(AlephaDateTime)
    .with(AlephaReact)
    .with(AlephaReactAuth)
    .with(AlephaReactI18n)
    .with(AlephaReactRouter)
    .with(I18n)
    .with(BuildI18n)
    .with(ResourceRailRegistry)
    .with(StubRouter);
  await alepha.start();
  await alepha.inject(I18nProvider).setLang("en");
  alepha.store.set(
    currentProjectAtom,
    projectFixture({ id: 7, slug: "acme", permissions: ["*"] }),
  );
  alepha.store.set(currentCodeRepoAtom, {
    repository: {
      id: 3,
      projectId: 7,
      slug: "api",
      defaultBranch: "main",
      backend: "local",
      cloneUrl: "http://localhost/acme/api.git",
      createdAt: "2026-12-18T12:00:00.000Z",
      updatedAt: "2026-12-18T12:00:00.000Z",
    },
    empty: false,
    indexing: false,
    branchCount: 1,
    tagCount: 0,
    branches: [],
    tags: [],
  } as any);
  return alepha;
}

describe("Lore CI web UI (#Q5508)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders pipelines on ProjectSettingsPipelinesPage and runs on ProjectSettingsPipelineRunsPage", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelinesPage />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      await waitFor(() => {
        expect(screen.getByText("Verify")).toBeTruthy();
      });
      expect(screen.getByText("New pipeline")).toBeTruthy();

      cleanup();

      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelineRunsPage />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      await waitFor(() => {
        expect(screen.getByText("#12 Verify")).toBeTruthy();
      });
      expect(screen.getByText("feat/ci-ui")).toBeTruthy();
    } finally {
      await alepha.stop();
    }
  });

  it("renders DAG jobs, collapsible ::group:: logs, and triggers Rerun failed on CodeRepoCiRunPage", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <CodeRepoCiRunPage runId={RUN_ID} initialJobId={JOB_TEST_ID} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      // Failed step auto-expands so its failure output is immediately visible.
      await waitFor(() => {
        expect(
          screen.getByText("AssertionError: expected 1 to be 2"),
        ).toBeTruthy();
      });
      // Succeeded step is collapsed by default, then opens on click.
      expect(screen.queryByText("packages installed")).toBeNull();
      fireEvent.click(screen.getByText("Install"));
      expect(screen.getByText("packages installed")).toBeTruthy();

      fireEvent.click(screen.getByText("Rerun failed jobs"));
      await waitFor(() => {
        expect(calls.some(([name]) => name === "rerunCiRun")).toBe(true);
      });
    } finally {
      await alepha.stop();
    }
  });

  it("renders relative CI check targetUrls as in-app links and external URLs with target=_blank on CodePullRequestRail", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      const pr: CodePullRequestDetail = {
        id: "66666666-6666-4666-8666-666666666666",
        projectId: 7,
        repositoryId: 3,
        repositorySlug: "api",
        number: 4,
        title: "CI linked PR",
        body: "",
        headRef: "feat/ci-ui",
        baseRef: "main",
        headSha: "a".repeat(40),
        state: "open",
        checks: "failing",
        review: "none",
        mergeableState: "clean",
        authorId: "77777777-7777-4777-8777-777777777777",
        commentCount: 0,
        url: "http://localhost/acme/code/api/pulls/4",
        createdAt: "2026-12-18T12:00:00.000Z",
        updatedAt: "2026-12-18T12:00:00.000Z",
        comments: [],
        reviews: [],
        failingChecks: [],
        statuses: [
          {
            id: "88888888-8888-4888-8888-888888888888",
            repositoryId: 3,
            sha: "a".repeat(40),
            context: "Verify / Test",
            state: "failing",
            targetUrl: `/acme/code/api/ci/runs/${RUN_ID}?job=${JOB_TEST_ID}`,
            createdAt: "2026-12-18T12:00:00.000Z",
            updatedAt: "2026-12-18T12:00:00.000Z",
          },
          {
            id: "88888888-8888-4888-8888-888888888889",
            repositoryId: 3,
            sha: "a".repeat(40),
            context: "External CI",
            state: "passing",
            targetUrl: "https://ci.example.app/runs/99",
            createdAt: "2026-12-18T12:00:00.000Z",
            updatedAt: "2026-12-18T12:00:00.000Z",
          },
        ],
      };

      const { container } = render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <CodePullRequestRail pr={pr} onUpdated={() => {}} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      const inAppLink = container.querySelector(
        `a[href="/acme/code/api/ci/runs/${RUN_ID}?job=${JOB_TEST_ID}"]`,
      );
      expect(inAppLink).toBeTruthy();
      expect(inAppLink?.getAttribute("target")).toBeNull();

      const externalLink = container.querySelector(
        'a[href="https://ci.example.app/runs/99"]',
      );
      expect(externalLink).toBeTruthy();
      expect(externalLink?.getAttribute("target")).toBe("_blank");
    } finally {
      await alepha.stop();
    }
  });

  it("loads and saves the preferred CI machine on CiDefaultMachineCard", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <CiDefaultMachineCard />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      await waitFor(() => {
        expect(screen.getByText("vps-runner-1 (Primary)")).toBeTruthy();
      });
      fireEvent.click(screen.getByText("Save"));
      await waitFor(() => {
        expect(calls.some(([name]) => name === "setDefaultCiMachine")).toBe(
          true,
        );
      });
    } finally {
      await alepha.stop();
    }
  });

  it("renders queue-wait diagnostic reason on queued runs in both list and detail views (#Q5679)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    activeRunOverride = {
      ...sampleRun,
      status: "queued",
      queueReason: "All CI runners busy (3/3 write).",
      startedAt: null,
      endedAt: null,
      jobs: sampleRun.jobs.map((job) => ({
        ...job,
        status: "queued" as const,
        machineId: null,
        machineSlug: null,
        startedAt: null,
        endedAt: null,
      })),
    };
    try {
      const listView = render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelineRunsPage />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      await waitFor(() => {
        const reason = screen.getByTestId("ci-run-queue-reason");
        expect(reason.textContent).toContain(
          "All CI runners busy (3/3 write).",
        );
      });
      listView.unmount();

      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <CodeRepoCiRunPage repoSlug="api" runId={RUN_ID} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      await waitFor(() => {
        const reason = screen.getByTestId("ci-run-queue-reason");
        expect(reason.textContent).toContain("Waiting in queue:");
        expect(reason.textContent).toContain(
          "All CI runners busy (3/3 write).",
        );
      });
    } finally {
      await alepha.stop();
    }
  });
});
