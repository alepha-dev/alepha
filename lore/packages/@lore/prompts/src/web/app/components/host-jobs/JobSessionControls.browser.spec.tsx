import { DialogProvider } from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  BotConsent,
  BrowserDownload,
  currentProjectAtom,
  I18n,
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
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import JobSessionActions from "./JobSessionActions.tsx";
import JobSessionOperationalSection from "./JobSessionOperationalSection.tsx";
import JobStatusBadge from "./JobStatusBadge.tsx";
import ProjectJobRedirect from "./ProjectJobRedirect.tsx";

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const ROOM_ID = "22222222-2222-4222-8222-222222222222";
const NEW_ROOM_ID = "33333333-3333-4333-8333-333333333333";
const CI_RUN_ID = "44444444-4444-4444-8444-444444444444";

let currentJob: HostJobResource;
const runPromptCalls: Array<{ name: string; body: unknown }> = [];

const makeJob = (over: Partial<HostJobResource> = {}): HostJobResource => ({
  id: JOB_ID,
  projectId: 7,
  machineSlug: "vps-1",
  kind: "agent",
  status: "failed",
  queuedAt: "2026-12-18T12:00:00.000Z",
  startedAt: "2026-12-18T12:00:05.000Z",
  endedAt: "2026-12-18T12:01:05.000Z",
  prompt: "work-quest",
  args: [{ name: "quest", type: "quest", value: "12", reference: "#Q12" }],
  sessionRoomId: ROOM_ID,
  input: {
    lane: "write",
    timeoutSeconds: 3600,
    prompt: "Work on quest #Q12 and verify every objective.",
  },
  ...over,
});

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getJob: async () => currentJob,
      getJobLog: async () => ({
        stdout: "hello stdout",
        stderr: "",
        live: false,
      }),
      listPromptTitles: async () => ({
        items: [
          {
            name: "work-quest",
            title: "Work on quest",
            args: [{ name: "quest", type: "quest" }],
            pins: [],
            permission: "quest:update",
          },
        ],
      }),
      runPrompt: async (input: { params: { name: string }; body: unknown }) => {
        runPromptCalls.push({ name: input.params.name, body: input.body });
        return {
          jobId: "55555555-5555-4555-8555-555555555555",
          roomId: NEW_ROOM_ID,
          skipped: [],
        };
      },
      listMachines: async () => ({ items: [] }),
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
  projectAgents = $page({
    name: "projectAgents",
    path: "/:projectSlug/sessions",
    component: () => null,
  });
  projectAgentConversation = $page({
    name: "projectAgentConversation",
    path: "/:projectSlug/sessions/:conversationId",
    component: () => null,
  });
  projectJob = $page({
    name: "projectJob",
    path: "/:projectSlug/jobs/:jobId",
    component: () => null,
  });
  projectSettingsPromptJobs = $page({
    name: "projectSettingsPromptJobs",
    path: "/:projectSlug/settings/prompts/jobs",
    component: () => null,
  });
  ciRun = $page({
    name: "projectSettingsPipelineRun",
    path: "/:projectSlug/settings/pipelines/runs/:runId",
    component: () => null,
  });
}

describe("JobSessionActions, JobSessionOperationalSection & ProjectJobRedirect (#E236, #Q5600)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    runPromptCalls.length = 0;
  });

  const boot = async (path: `/${string}` = "/") => {
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(BrowserDownload)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(StubRoutes);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, slug: "acme" }),
    );
    const router = alepha.inject(ReactRouter);
    await router.push(path);
    return { alepha, router };
  };

  it("renders Run again, Start fresh, and routes to the new Job session on click", async ({
    expect,
  }) => {
    currentJob = makeJob({ status: "failed" });
    const { alepha: app, router } = await boot();

    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <JobSessionActions
            job={currentJob}
            projectId={7}
            projectSlug="acme"
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const runAgain = await screen.findByTestId("job-run-again");
    expect(screen.getByTestId("job-start-fresh")).toBeTruthy();

    fireEvent.click(runAgain);
    await waitFor(() => expect(runPromptCalls).toHaveLength(1));
    expect(runPromptCalls[0]).toEqual({
      name: "work-quest",
      body: { args: { quest: "12" }, host: "vps-1", continue: JOB_ID },
    });
    await waitFor(() =>
      expect(router.pathname).toBe(`/acme/sessions/${NEW_ROOM_ID}`),
    );
  });

  it("starts fresh on Auto a job Auto placed, and continues it on the machine it ran on (#Q6755)", async ({
    expect,
  }) => {
    currentJob = makeJob({ status: "failed", shared: true });
    const { alepha: app } = await boot();

    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <JobSessionActions
            job={currentJob}
            projectId={7}
            projectSlug="acme"
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    fireEvent.click(await screen.findByTestId("job-start-fresh"));
    await waitFor(() => expect(runPromptCalls).toHaveLength(1));
    expect(runPromptCalls[0]).toEqual({
      name: "work-quest",
      body: { args: { quest: "12" } },
    });

    fireEvent.click(screen.getByTestId("job-run-again"));
    await waitFor(() => expect(runPromptCalls).toHaveLength(2));
    expect(runPromptCalls[1].body).toEqual({
      args: { quest: "12" },
      host: "vps-1",
      continue: JOB_ID,
    });
  });

  it("draws Move to… as an icon-only minimal button with its label as a tooltip, and opens the same menu (#Q5813)", async ({
    expect,
  }) => {
    currentJob = makeJob({
      status: "queued",
      startedAt: undefined,
      endedAt: undefined,
    });
    const { alepha: app } = await boot();

    render(
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <JobSessionActions
            job={currentJob}
            projectId={7}
            projectSlug="acme"
          />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const trigger = await screen.findByTestId("job-move");
    expect(trigger.getAttribute("aria-label")).toBe("Move to…");
    expect(trigger.textContent?.trim()).toBe("");
    expect(trigger.querySelector("svg")).toBeTruthy();

    fireEvent.focus(trigger);
    fireEvent.mouseEnter(trigger);
    fireEvent.pointerEnter(trigger);
    await waitFor(() => expect(screen.getAllByText("Move to…")).toBeTruthy());

    fireEvent.click(trigger);
    expect(await screen.findByTestId("job-move-menu")).toBeTruthy();
    expect(await screen.findByTestId("job-move-none")).toBeTruthy();
  });

  it("offers Move to… on a job its machine has not picked up, and not once it runs (#Q6536)", async ({
    expect,
  }) => {
    const { alepha: app } = await boot();
    const view = (job: HostJobResource) => (
      <AlephaContext.Provider value={app}>
        <DialogProvider>
          <JobSessionActions job={job} projectId={7} projectSlug="acme" />
          <JobStatusBadge
            status={job.status}
            awaitsMachine={job.awaitsMachine}
          />
        </DialogProvider>
      </AlephaContext.Provider>
    );
    const { rerender } = render(
      view(
        makeJob({
          status: "running",
          awaitsMachine: true,
          startedAt: undefined,
          endedAt: undefined,
        }),
      ),
    );
    expect(await screen.findByTestId("job-move")).toBeTruthy();
    expect(screen.getByTestId("job-status").textContent).toBe(
      "waiting for its machine",
    );

    rerender(view(makeJob({ status: "running", endedAt: undefined })));
    expect(screen.queryByTestId("job-move")).toBeNull();
    expect(screen.getByTestId("job-status").textContent).toBe("running");
  });

  it("renders operational rail controls (AgentJobStepper, exit code) inside JobSessionOperationalSection", async ({
    expect,
  }) => {
    currentJob = makeJob({
      status: "failed",
      exitCode: 2,
      steps: {
        unit: "quest",
        done: 1,
        total: 2,
        quests: [
          {
            shortId: 12,
            title: "Demo quest",
            acceptedAt: "2026-12-01T09:05:00.000Z",
            objectives: { done: 2, waived: 0, total: 4 },
          },
        ],
        pending: [],
        stepTimes: [],
      },
    });
    const { alepha: app } = await boot();

    render(
      <AlephaContext.Provider value={app}>
        <JobSessionOperationalSection job={currentJob} projectSlug="acme" />
      </AlephaContext.Provider>,
    );

    expect(screen.getByTestId("job-session-operational")).toBeTruthy();
    expect(screen.getByTestId("job-exit-code").textContent).toBe("2");
  });

  it("redirects /jobs/:jobId to /sessions/:sessionRoomId preserving ?land=<number>, and redirects kind: ci to Code > CI > Run", async ({
    expect,
  }) => {
    currentJob = makeJob({ sessionRoomId: ROOM_ID });
    const first = await boot(`/acme/jobs/${JOB_ID}?land=42`);
    render(
      <AlephaContext.Provider value={first.alepha}>
        <ProjectJobRedirect jobId={JOB_ID} />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(first.router.pathname).toBe(`/acme/sessions/${ROOM_ID}`),
    );
    expect(first.router.query?.land).toBe("42");

    cleanup();
    await first.alepha.stop();
    alepha = undefined;

    currentJob = makeJob({
      kind: "ci",
      sessionRoomId: undefined,
      ciRunTarget: { runId: CI_RUN_ID },
    });
    const second = await boot(`/acme/jobs/${JOB_ID}`);
    render(
      <AlephaContext.Provider value={second.alepha}>
        <ProjectJobRedirect jobId={JOB_ID} />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(second.router.pathname).toBe(
        `/acme/settings/pipelines/runs/${CI_RUN_ID}`,
      ),
    );
  });
});
