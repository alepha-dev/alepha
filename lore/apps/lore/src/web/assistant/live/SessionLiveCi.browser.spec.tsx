import { ChatFeedHub } from "@lore/chat/web";
import type { JobCiRun } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n, jobCiRunsAtom } from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { act } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import JobCiFeed from "./JobCiFeed.tsx";
import { SessionLive } from "./SessionLive.ts";
import SessionLiveHeader from "./SessionLiveHeader.tsx";
import SessionLiveStrip from "./SessionLiveStrip.tsx";
import SessionRunningNow from "./SessionRunningNow.tsx";

const START = Date.parse("2026-12-30T10:00:00.000Z");
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

const ci = (over: Partial<JobCiRun> = {}): JobCiRun => ({
  ci: "github",
  id: "run",
  jobId: "job",
  name: "Release (dry run)",
  ref: "main",
  status: "running",
  requestedAt: at(0),
  startedAt: at(10),
  usualMs: 200_000,
  jobs: [
    {
      id: "1",
      name: "release",
      state: "running",
      steps: [
        { name: "Set up", state: "passed" },
        { name: "Build", state: "running" },
      ],
    },
  ],
  ...over,
});

const many = (failed: boolean): JobCiRun =>
  ci({
    name: "Nightly",
    jobs: [
      { id: "1", name: "a", state: failed ? "failed" : "passed", steps: [] },
      { id: "2", name: "b", state: "running", steps: [] },
      { id: "3", name: "c", state: "running", steps: [] },
    ],
  });

let runs: JobCiRun[] = [];
let asked = 0;

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listJobCiRuns: async () => {
        asked += 1;
        return { runs };
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

/**
 * What the page says of a job that waits on a CI run (#Q6574).
 */
describe("A job that waits on a CI run", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    runs = [];
    asked = 0;
  });

  const show = async (node: ReactNode) => {
    const app = Alepha.create()
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(StubRoutes);
    alepha = app;
    app.inject(I18n);
    app.inject(AppI18n);
    app.inject(ChatFeedHub);
    const time = app.inject(DateTimeProvider);
    time.pause();
    await app.start();
    await app.inject(I18nProvider).setLang("en");
    await time.travel(START + 110_000 - time.nowMillis());
    app.store.set(currentProjectAtom, projectFixture({ id: 7, slug: "acme" }));
    render(<AlephaContext.Provider value={app}>{node}</AlephaContext.Provider>);
    return { app, time };
  };

  it("says which run, its step, how far and for how long, above the box", async ({
    expect,
  }) => {
    await show(
      <SessionLiveStrip live={SessionLive.withCi(undefined, [ci()])!} />,
    );
    const strip = screen.getByTestId("session-live-strip");
    expect(strip.textContent).toBe("Waiting on ReleaseBuild1m 40s");
    expect(
      (screen.getByTestId("live-progress").firstChild as HTMLElement).style
        .width,
    ).toBe("50%");
  });

  it("says how a run stands before it has a step", async ({ expect }) => {
    await show(
      <SessionLiveStrip
        live={SessionLive.withCi(undefined, [
          ci({ status: "starting", startedAt: undefined, jobs: [] }),
        ])!}
      />,
    );
    expect(screen.getByTestId("session-live-strip").textContent).toBe(
      "Waiting on ReleaseStarting on GitHub1m 50s",
    );
  });

  it("names the step in the top bar, or what failed, in red", async ({
    expect,
  }) => {
    await show(
      <>
        <SessionLiveHeader live={SessionLive.withCi(undefined, [ci()])!} />
        <SessionLiveHeader
          live={SessionLive.withCi(undefined, [many(true)])!}
        />
        <SessionLiveHeader
          live={SessionLive.withCi(undefined, [many(false)])!}
        />
      </>,
    );
    const bars = screen.getAllByTestId("session-live-header");
    expect(bars.map((it) => [it.dataset.tone, it.textContent])).toEqual([
      ["live", "Release · Build1m 40s"],
      ["bad", "Nightly · 1 failed1m 40s"],
      ["live", "Nightly · 1 / 31m 40s"],
    ]);
  });

  it("says a quest is being written, and which one is updated", async ({
    expect,
  }) => {
    const live = (tool: string, quest?: number) => ({
      phase: "running" as const,
      steps: [],
      main: {
        tool,
        topic: "tool" as const,
        background: false,
        ...(quest ? { quest } : {}),
      },
    });
    await show(
      <>
        <SessionLiveHeader live={live("quest_create")} />
        <SessionLiveHeader live={live("quest_update", 12)} />
      </>,
    );
    expect(
      screen
        .getAllByTestId("session-live-header")
        .map((it) => it.querySelector("[aria-live]")?.textContent),
    ).toEqual(["Writing a quest", "Updating #Q12"]);
  });

  it("lists the run in Running now, leading to the call that started it", async ({
    expect,
  }) => {
    const focused: string[] = [];
    await show(
      <SessionRunningNow
        steps={[]}
        ciRuns={[{ run: ci(), stepId: "call" }]}
        onFocusStep={(id) => focused.push(id)}
      />,
    );
    const row = screen.getByTestId("session-running-ci");
    expect(row.textContent).toBe("Release · Build1m 40s");
    fireEvent.click(row);
    expect(focused).toEqual(["call"]);
  });

  it("asks nothing while no run moves, and again once an answer starts one", async ({
    expect,
  }) => {
    const { app, time } = await show(<JobCiFeed />);
    await waitFor(() => expect(asked).toBe(1));
    await act(async () => {
      await time.travel(60_000);
    });
    expect(asked).toBe(1);
    expect(app.store.get(jobCiRunsAtom)).toEqual([]);

    const emit = (projectId: number, state: string) =>
      act(async () => {
        const frame = {
          type: "message.updated",
          projectId,
          message: {
            id: "m",
            roomId: "r",
            agentRun: {
              status: "running",
              tools: [{ name: "mcp__lore__workflow_run", state }],
            },
          },
        };
        for (const listener of app.inject(ChatFeedHub)["frames"]) {
          listener(frame as never);
        }
      });
    runs = [ci()];
    await emit(8, "done");
    expect(asked).toBe(1);
    await emit(7, "done");
    await waitFor(() =>
      expect(app.store.get(jobCiRunsAtom).map((it) => it.id)).toEqual(["run"]),
    );
    expect(asked).toBe(2);
    await emit(7, "done");
    expect(asked).toBe(2);

    // It moves: read every five seconds, until it ends.
    runs = [];
    await act(async () => {
      await time.travel(5_500);
    });
    await waitFor(() => expect(app.store.get(jobCiRunsAtom)).toEqual([]));
    expect(asked).toBe(3);
    await act(async () => {
      await time.travel(60_000);
    });
    expect(asked).toBe(3);
  });
});
