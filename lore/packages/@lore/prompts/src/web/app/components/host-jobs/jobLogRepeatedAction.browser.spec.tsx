import { DialogProvider } from "@alepha/ui";
import { type HostJobResource, hostJobLogSchema } from "@lore/core/schemas";
import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n, MemberFeedHub } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, RuntimeViolationRecorder } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  $page,
  AlephaReactRouter,
  ReactRuntimeRules,
} from "alepha/react/router";
import { HttpClient, MemoryHttpClient } from "alepha/server";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import PromptJobsButton from "../jobs-header/PromptJobsButton.tsx";

class Routes {
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
}

const makeRunningJob = (index: number): HostJobResource =>
  ({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    projectId: 1,
    machineId: "00000000-0000-4000-8000-0000000000aa",
    machineSlug: "desktop",
    kind: "agent",
    prompt: `task-${index}`,
    status: "running",
    input: { agent: "claude" },
    queuedAt: "2026-12-18T12:00:00.000Z",
    startedAt: "2026-12-18T12:00:01.000Z",
  }) as HostJobResource;

describe("GET /api/jobs/:jobId/log ui.repeated-action guard (#Q5626)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("bounds getJobLog fan-out and records zero ui.repeated-action violations when opening PromptJobsButton with 8 running jobs", async ({
    expect,
  }) => {
    const runningJobs = Array.from({ length: 8 }, (_, i) =>
      makeRunningJob(i + 1),
    );
    const tailCalls: string[] = [];

    class HttpBackedLinkProvider extends LinkProvider {
      protected readonly http = this.alepha.inject(HttpClient);

      override client(): any {
        return {
          listProjectJobs: async () => ({ items: runningJobs }),
          listPromptTitles: async () => ({
            items: runningJobs.map((j) => ({
              name: j.prompt,
              title: `Prompt ${j.prompt}`,
            })),
          }),
          getJobLog: async (
            config: {
              params: { jobId: string };
              query?: { tail?: number };
            },
            options?: Record<string, unknown>,
          ) => {
            tailCalls.push(config.params.jobId);
            const res = await this.http.fetchAction({
              host: "http://localhost",
              action: {
                method: "GET",
                path: "/api/jobs/:jobId/log",
                schema: { response: hostJobLogSchema },
              },
              config,
              options,
            });
            return res.data;
          },
        };
      }
    }

    alepha = Alepha.create({ env: { LOG_LEVEL: "error" } })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: HttpClient, use: MemoryHttpClient })
      .with({ provide: LinkProvider, use: HttpBackedLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);

    const http = alepha.inject(HttpClient) as MemoryHttpClient;
    http.on("GET", "http://localhost/api/jobs/:jobId/log", ({ params }) => ({
      stdout: `${JSON.stringify({
        type: "assistant",
        message: {
          content: [{ type: "text", text: `working on ${params.jobId}` }],
        },
      })}\n`,
      stderr: "",
      next: { stdout: 128, stderr: 0 },
      more: false,
      live: true,
    }));

    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(MemberFeedHub);
    alepha.inject(ReactRuntimeRules);
    const recorder = alepha.inject(RuntimeViolationRecorder);

    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 1,
        slug: "acme",
        capabilities: ["prompts"],
        permissions: ["machine:read"],
      }),
    );

    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <PromptJobsButton />
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const trigger = await screen.findByTestId("jobs-header-button");
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(screen.getAllByTestId("jobs-header-row")).toHaveLength(8);
    });

    await waitFor(() => {
      expect(screen.getAllByTestId("jobs-header-last-line")).toHaveLength(
        PromptJobsButton.MAX_LIVE_TAIL_PREVIEWS,
      );
    });

    expect(tailCalls).toHaveLength(PromptJobsButton.MAX_LIVE_TAIL_PREVIEWS);
    expect(recorder.of("ui.repeated-action")).toHaveLength(0);
  });
});
