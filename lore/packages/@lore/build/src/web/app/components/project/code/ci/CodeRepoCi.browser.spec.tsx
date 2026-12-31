import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n, ResourceRailRegistry } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactAuth } from "alepha/react/auth";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { CiPipeline } from "../../../../../../api/schemas/ciPipelineSchema.ts";
import type { CiRunDetail } from "../../../../../../api/schemas/ciRunDetailSchema.ts";
import { currentCodeRepoAtom } from "../../../../atoms/currentCodeRepoAtom.ts";
import { BuildI18n } from "../../../../services/BuildI18n.ts";
import { CiDefaultMachineCard } from "../../settings/CiDefaultMachineCard.tsx";
import { CiSecretsCard } from "../../settings/CiSecretsCard.tsx";
import ProjectSettingsPipelineEditorPage from "../../settings/ProjectSettingsPipelineEditorPage.tsx";
import ProjectSettingsPipelineRunsPage from "../../settings/ProjectSettingsPipelineRunsPage.tsx";
import ProjectSettingsPipelinesPage from "../../settings/ProjectSettingsPipelinesPage.tsx";
import CodeRepoCiRunPage from "./CodeRepoCiRunPage.tsx";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const JOB_BUILD_ID = "22222222-2222-4222-8222-222222222222";
const JOB_TEST_ID = "33333333-3333-4333-8333-333333333333";
const MACHINE_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_MACHINE_ID = "66666666-6666-4666-8666-666666666666";

const samplePipeline: CiPipeline = {
  id: "55555555-5555-4555-8555-555555555555",
  projectId: 7,
  repositoryId: 3,
  slug: "verify",
  name: "Verify",
  enabled: true,
  triggers: {
    pull_request: {},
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

const samplePreset = {
  id: "node",
  label: "Node",
  description: "Install and test",
  slug: "node",
  name: "Node",
  triggers: { pull_request: {} },
  jobs: { test: { name: "Test", steps: [{ name: "Test", run: "npm ci" }] } },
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
let logOverride: string | undefined;
let createGate: Promise<void> | undefined;

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getGitRepository: async () => ({
        repository: {
          id: 3,
          projectId: 7,
          slug: "api",
          defaultBranch: "main",
          backend: "local",
          cloneUrl: "http://localhost/acme.git",
          createdAt: "2026-12-18T12:00:00.000Z",
        },
        branches: [],
        tags: [],
        indexing: false,
      }),
      listCiPipelines: async () => ({
        pipelines: [{ ...samplePipeline, lastRun: sampleRun }],
      }),
      listCiPipelinePresets: async () => ({ presets: [samplePreset] }),
      listCiSecrets: async () => ({
        secrets: [
          {
            id: "77777777-7777-4777-8777-777777777777",
            name: "SENTRY_DSN",
            protectedOnly: false,
            updatedAt: "2026-12-18T12:00:00.000Z",
          },
        ],
      }),
      setCiSecret: async (input: unknown) => {
        calls.push(["setCiSecret", input]);
        return {};
      },
      createCiPipeline: async (input: unknown) => {
        calls.push(["createCiPipeline", input]);
        await createGate;
        return samplePipeline;
      },
      updateCiPipeline: async (input: unknown) => {
        calls.push(["updateCiPipeline", input]);
        return samplePipeline;
      },
      deleteCiPipeline: async (input: unknown) => {
        calls.push(["deleteCiPipeline", input]);
        return { ok: true };
      },
      listCiRuns: async (input: unknown) => {
        calls.push(["listCiRuns", input]);
        return { runs: [activeRunOverride ?? sampleRun], total: 1 };
      },
      getCiRun: async () => activeRunOverride ?? sampleRun,
      getCiJobLogs: async () => ({
        job: sampleRun.jobs[1]!,
        stdout:
          logOverride ??
          [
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
        items: [
          { id: MACHINE_ID, slug: "vps-runner-1", label: "Primary" },
          { id: OTHER_MACHINE_ID, slug: "vps-runner-2" },
        ],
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
  projectSettingsPipelineCreate = $page({
    path: "/:projectSlug/settings/pipelines/new",
    component: () => null,
  });
  projectSettingsPipelineEdit = $page({
    path: "/:projectSlug/settings/pipelines/edit/:pipelineSlug",
    component: () => null,
  });
  projectSettingsPipelineRuns = $page({
    path: "/:projectSlug/settings/pipelines/runs",
    component: () => null,
  });
  projectSettingsPipelineRun = $page({
    path: "/:projectSlug/settings/pipelines/runs/:runId",
    component: () => null,
  });
}

async function bootHarness(permissions: string[] = ["*"]) {
  calls = [];
  activeRunOverride = undefined;
  logOverride = undefined;
  createGate = undefined;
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
    projectFixture({ id: 7, slug: "acme", permissions }),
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
      expect(screen.getByRole("button", { name: "New pipeline" })).toBeTruthy();
      // Its last run, with the way to it (#Q6206).
      expect(
        screen.getByRole("link", { name: "#12" }).getAttribute("href"),
      ).toBe(`/acme/settings/pipelines/runs/${RUN_ID}`);
      expect(screen.getByText("Failed")).toBeTruthy();
      expect(screen.getByText("1m 5s")).toBeTruthy();

      cleanup();

      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelineRunsPage />
          </DialogProvider>
        </AlephaContext.Provider>,
      );

      await waitFor(() => {
        expect(screen.getByRole("link", { name: "#12 Verify" })).toBeTruthy();
      });
      expect(screen.getByText("feat/ci-ui")).toBeTruthy();
      expect(screen.getByText("PR #4")).toBeTruthy();
      expect(calls.find(([name]) => name === "listCiRuns")?.[1]).toMatchObject({
        query: { page: 0 },
      });

      // A preset of the rail sets whole filters (#Q6206).
      const query = () =>
        (calls.findLast(([name]) => name === "listCiRuns")![1] as any).query;
      fireEvent.click(screen.getByRole("button", { name: /^Active/ }));
      await waitFor(() => {
        expect(query()).toMatchObject({ status: "queued,running" });
      });
      fireEvent.click(screen.getByRole("button", { name: /^Default/ }));
      await waitFor(() => {
        expect(query()).toMatchObject({ ref: "main" });
      });
      expect(query().status).toBeUndefined();
    } finally {
      await alepha.stop();
    }
  });

  it("offers no way to change a pipeline without code:admin (#Q6129)", async ({
    expect,
  }) => {
    const alepha = await bootHarness(["code:read"]);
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
      expect(screen.queryByRole("button", { name: "New pipeline" })).toBeNull();
      expect(screen.queryByRole("link", { name: "Verify" })).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
    } finally {
      await alepha.stop();
    }
  });

  it("creates a pipeline from its own page (#Q6129)", async ({ expect }) => {
    const alepha = await bootHarness();
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelineEditorPage projectId={7} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
        target: { value: "Nightly" },
      });
      fireEvent.change(screen.getByRole("textbox", { name: "Script" }), {
        target: { value: "yarn nightly" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Create pipeline" }));
      await waitFor(() => {
        expect(
          calls.find(([name]) => name === "createCiPipeline")?.[1],
        ).toEqual({
          params: { projectId: 7 },
          body: {
            slug: "verify",
            name: "Nightly",
            enabled: true,
            triggers: { pull_request: {}, dispatch: {} },
            jobs: {
              verify: {
                name: "Verify",
                steps: [{ name: "Test", run: "yarn nightly" }],
              },
            },
          },
        });
      });
    } finally {
      await alepha.stop();
    }
  });

  it("takes no edit while it creates a pipeline, and takes them again when that fails (#Q6260)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      const gate = Promise.withResolvers<void>();
      createGate = gate.promise;
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelineEditorPage projectId={7} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      const script = screen.getByRole("textbox", { name: "Script" });
      const locked = () => script.matches(":disabled");
      expect(locked()).toBe(false);
      script.focus();

      fireEvent.click(screen.getByRole("button", { name: "Create pipeline" }));
      await waitFor(() => expect(locked()).toBe(true));
      // jsdom keeps the focus in a disabled field; a browser drops it.
      script.blur();

      gate.reject(new AlephaError("This slug is taken"));
      await waitFor(() => expect(locked()).toBe(false));
      expect(document.activeElement).toBe(script);

      // Created: locked until its own page replaces this one.
      createGate = undefined;
      const submits: string[] = [];
      alepha.events.on("form:submit:end", ({ id }) => void submits.push(id));
      fireEvent.click(screen.getByRole("button", { name: "Create pipeline" }));
      await waitFor(() => expect(submits).toHaveLength(1));
      expect(locked()).toBe(true);
    } finally {
      await alepha.stop();
    }
  });

  it("keeps the other jobs of a pipeline it edits, and never sends its slug (#Q6129)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelineEditorPage
              projectId={7}
              pipeline={samplePipeline}
            />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      fireEvent.click(screen.getByRole("button", { name: /^1 ?Test$/ }));
      await waitFor(() => {
        expect(
          screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Script" })
            .value,
        ).toBe("yarn test");
      });
      fireEvent.change(screen.getByRole("textbox", { name: "Script" }), {
        target: { value: "yarn test --run" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(
          calls.find(([name]) => name === "updateCiPipeline")?.[1],
        ).toEqual({
          params: { projectId: 7, pipelineSlug: "verify" },
          body: {
            name: "Verify",
            enabled: true,
            triggers: samplePipeline.triggers,
            jobs: {
              build: samplePipeline.jobs.build,
              test: {
                ...samplePipeline.jobs.test,
                steps: [{ name: "Test", run: "yarn test --run" }],
              },
            },
          },
        });
      });
    } finally {
      await alepha.stop();
    }
  });

  it("shows and saves a preset applied a second time over edits (#Q6129)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    const command = () =>
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Script" })
        .value;
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelineEditorPage projectId={7} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      fireEvent.click(await screen.findByRole("button", { name: "Presets" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Node" }));
      await waitFor(() => expect(command()).toBe("npm ci"));
      fireEvent.change(screen.getByRole("textbox", { name: "Script" }), {
        target: { value: "EDITED" },
      });

      fireEvent.click(screen.getByRole("button", { name: "Presets" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "Node" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Discard changes" }),
      );
      await waitFor(() => expect(command()).toBe("npm ci"));
      fireEvent.click(screen.getByRole("button", { name: "Create pipeline" }));
      await waitFor(() =>
        expect(
          calls.find(([name]) => name === "createCiPipeline")?.[1],
        ).toMatchObject({ body: { slug: "node", jobs: samplePreset.jobs } }),
      );
    } finally {
      await alepha.stop();
    }
  });

  const renderEditor = (alepha: Alepha, pipeline: CiPipeline) => {
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsPipelineEditorPage
            projectId={7}
            pipeline={pipeline}
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const outline = within(screen.getByRole("navigation", { name: "Outline" }));
    return {
      open: (name: string | RegExp) =>
        fireEvent.click(outline.getByRole("button", { name })),
      press: (name: string) =>
        fireEvent.click(screen.getByRole("button", { name })),
      type: (name: string, value: string) =>
        fireEvent.change(screen.getByRole("textbox", { name }), {
          target: { value },
        }),
      rows: () =>
        outline
          .getAllByRole("button")
          .map((it) => it.textContent)
          .filter((it) => !it?.startsWith("Add")),
      shown: () =>
        outline
          .getAllByRole("button")
          .find((it) => it.getAttribute("aria-current"))?.textContent,
      saved: () =>
        calls.findLast(([name]) => name === "updateCiPipeline")?.[1] as
          | { body: Pick<CiPipeline, "jobs" | "triggers"> }
          | undefined,
    };
  };

  const twoSteps: CiPipeline = {
    ...samplePipeline,
    jobs: {
      build: {
        steps: [
          { name: "Install", run: "yarn" },
          { name: "Pack", run: "yarn pack", workingDirectory: "web" },
        ],
      },
      test: { needs: ["build"], steps: [{ name: "Test", run: "yarn test" }] },
    },
  };

  it("moves, duplicates, adds and deletes steps, and saves them in order (#Q6208)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      const editor = renderEditor(alepha, twoSteps);
      editor.open(/^2 ?Pack/);
      editor.press("Move up");
      expect(editor.shown()).toBe("1Pack");
      editor.press("Duplicate");
      expect(editor.shown()).toBe("2Pack");
      editor.type("Script", "yarn pack --dry-run");
      editor.press("Move down");
      editor.open(/^2 ?Install/);
      editor.press("Delete");
      fireEvent.click(screen.getAllByRole("button", { name: "Add step" })[0]!);
      expect(editor.shown()).toBe("3Unnamed");
      editor.type("Step name", "Sign");
      editor.type("Script", "yarn sign");
      editor.press("Save");
      await waitFor(() =>
        expect(editor.saved()?.body.jobs.build!.steps).toEqual([
          { name: "Pack", run: "yarn pack", workingDirectory: "web" },
          { name: "Pack", run: "yarn pack --dry-run", workingDirectory: "web" },
          { name: "Sign", run: "yarn sign" },
        ]),
      );
    } finally {
      await alepha.stop();
    }
  });

  it("keeps a renamed job needed by the others, and one deleted by none (#Q6208)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      const editor = renderEditor(alepha, twoSteps);
      editor.open("build");
      const key = screen.getByRole("textbox", { name: "Job key" });
      fireEvent.focus(key);
      fireEvent.change(key, { target: { value: "assemble" } });
      fireEvent.blur(key);
      editor.press("Save");
      await waitFor(() =>
        expect(editor.saved()?.body.jobs.test?.needs).toEqual(["assemble"]),
      );
      await waitFor(() => expect(screen.queryByText("Unsaved")).toBeNull());

      editor.press("Delete");
      expect(editor.rows()).not.toContain("assemble");
      editor.press("Save");
      await waitFor(() =>
        expect(editor.saved()?.body.jobs).toEqual({
          test: { steps: [{ name: "Test", run: "yarn test" }] },
        }),
      );
    } finally {
      await alepha.stop();
    }
  });

  it("opens the item a refused save is about, and marks it (#Q6208)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      const editor = renderEditor(alepha, twoSteps);
      editor.open(/^1 ?Test/);
      editor.type("Script", "");
      editor.open(/^1 ?Install/);
      editor.press("Save");
      await waitFor(() => expect(editor.shown()).toContain("Test"));
      expect(screen.getByRole("img", { name: "Has an error" })).toBeTruthy();
      expect(
        screen
          .getByRole("textbox", { name: "Script" })
          .getAttribute("aria-invalid"),
      ).toBe("true");
      expect(editor.saved()).toBeUndefined();
    } finally {
      await alepha.stop();
    }
  });

  it("edits the inputs of a manual run (#Q6208)", async ({ expect }) => {
    const alepha = await bootHarness();
    try {
      const editor = renderEditor(alepha, {
        ...twoSteps,
        triggers: {
          dispatch: {
            inputs: {
              version: { type: "string", required: true },
              dry: { type: "boolean", default: true },
            },
          },
        },
      });
      fireEvent.click(screen.getByRole("button", { name: /^Triggers/ }));
      // The first is the pipeline's own.
      const names = screen.getAllByRole("textbox", { name: "Name" });
      fireEvent.change(names[1]!, { target: { value: "tag" } });
      editor.press("Add input");
      fireEvent.change(screen.getAllByRole("textbox", { name: "Name" })[3]!, {
        target: { value: "notes" },
      });
      editor.press("Save");
      await waitFor(() =>
        expect(editor.saved()?.body.triggers).toEqual({
          dispatch: {
            inputs: {
              tag: { type: "string", required: true },
              dry: { type: "boolean", default: true },
              notes: { type: "string" },
            },
          },
        }),
      );
    } finally {
      await alepha.stop();
    }
  });

  it("keeps the edits when two navigations meet the unsaved question (#Q6129)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <ProjectSettingsPipelineEditorPage projectId={7} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
        target: { value: "Nightly" },
      });
      const leave = (pathname: string) => {
        const navigation = { passed: false, done: Promise.resolve() };
        navigation.done = (async () => {
          await alepha.events.emit("react:transition:begin", {
            previous: {
              url: new URL("http://localhost/acme/settings/pipelines/new"),
            },
            state: { url: new URL(`http://localhost${pathname}`) },
          } as any);
          navigation.passed = true;
        })();
        return navigation;
      };
      const first = leave("/acme/settings/pipelines/runs");
      await screen.findByText("Discard your changes?");
      const second = leave("/acme/settings/pipelines");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect([first.passed, second.passed]).toEqual([false, false]);
      expect(screen.getAllByText("Discard your changes?")).toHaveLength(1);

      fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
      await Promise.all([first.done, second.done]);
      expect(
        screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value,
      ).toBe("Nightly");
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

  it.each([
    [
      "succeeded",
      "No output recorded for this job.",
      "Waiting for job output…",
    ],
    ["running", "Waiting for job output…", "No output recorded for this job."],
  ] as const)(
    "says what an empty log means for a %s job (#Q6205)",
    async (status, shown, hidden) => {
      const alepha = await bootHarness();
      logOverride = "";
      activeRunOverride = {
        ...sampleRun,
        status,
        jobs: sampleRun.jobs.map((job) => ({ ...job, status })),
      };
      try {
        render(
          <AlephaContext.Provider value={alepha}>
            <DialogProvider>
              <CodeRepoCiRunPage runId={RUN_ID} initialJobId={JOB_TEST_ID} />
            </DialogProvider>
          </AlephaContext.Provider>,
        );
        await screen.findByText(shown);
        expect(screen.queryByText(hidden)).toBeNull();
      } finally {
        await alepha.stop();
      }
    },
  );

  it("saves the default CI machine as it is picked (#Q6207)", async ({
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
      expect(calls.some(([name]) => name === "setDefaultCiMachine")).toBe(
        false,
      );
      fireEvent.click(screen.getByLabelText("Default CI machine"));
      fireEvent.click(await screen.findByText("vps-runner-2"));
      await waitFor(() => {
        expect(
          calls.find(([name]) => name === "setDefaultCiMachine")?.[1],
        ).toEqual({
          params: { projectId: 7 },
          body: { machineId: OTHER_MACHINE_ID },
        });
      });
    } finally {
      await alepha.stop();
    }
  });

  it("adds a secret and replaces one in the same dialog (#Q6207)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <CiSecretsCard />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      await waitFor(() => {
        expect(screen.getByText("SENTRY_DSN")).toBeTruthy();
      });
      const sent = () =>
        calls.filter(([name]) => name === "setCiSecret").map(([, it]) => it);

      // The name and the protection of a replaced secret are kept.
      fireEvent.click(
        screen.getByRole("button", { name: "Replace SENTRY_DSN" }),
      );
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.queryByLabelText(/^Name/)).toBeNull();
      const value = dialog.getByLabelText(/^Value/);
      expect(value.className).toContain("-webkit-text-security");
      fireEvent.change(value, { target: { value: "new-value" } });
      fireEvent.click(dialog.getByRole("button", { name: "Replace" }));
      await waitFor(() => {
        expect(sent()).toEqual([
          {
            params: { projectId: 7, name: "SENTRY_DSN" },
            body: { value: "new-value", protectedOnly: false },
          },
        ]);
      });
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });

      fireEvent.click(screen.getByRole("button", { name: "Add secret" }));
      const added = within(await screen.findByRole("dialog"));
      fireEvent.change(added.getByLabelText(/^Name/), {
        target: { value: "NPM_TOKEN" },
      });
      fireEvent.change(added.getByLabelText(/^Value/), {
        target: { value: "abc" },
      });
      fireEvent.click(added.getByRole("button", { name: "Add secret" }));
      await waitFor(() => {
        expect(sent()[1]).toEqual({
          params: { projectId: 7, name: "NPM_TOKEN" },
          body: { value: "abc", protectedOnly: true },
        });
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
            <CodeRepoCiRunPage runId={RUN_ID} />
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

  it("says on a waiting job of a run already going what it waits for (#Q6725)", async ({
    expect,
  }) => {
    const alepha = await bootHarness();
    const [first] = sampleRun.jobs;
    activeRunOverride = {
      ...sampleRun,
      status: "running",
      jobs: [
        first!,
        {
          ...first!,
          id: "0193f000-0000-7000-8000-0000000000aa",
          jobKey: "image",
          name: "Image",
          needs: [],
          status: "queued",
          machineId: null,
          machineSlug: null,
          queueReason: "Waits for its machine: builder (offline).",
        },
      ],
    };
    try {
      render(
        <AlephaContext.Provider value={alepha}>
          <DialogProvider>
            <CodeRepoCiRunPage runId={RUN_ID} />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      const reason = await screen.findByTestId("ci-job-queue-reason");
      expect(reason.textContent).toBe(
        "Waits for its machine: builder (offline).",
      );
      expect(reason.closest("button")!.textContent).toContain("Image");
      expect(screen.queryByTestId("ci-run-queue-reason")).toBeNull();
    } finally {
      await alepha.stop();
    }
  });
});
