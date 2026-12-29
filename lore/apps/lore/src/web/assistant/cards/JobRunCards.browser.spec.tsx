import type {
  TraceRun,
  TraceRunCheck,
  TraceRunShard,
} from "@lore/core/schemas";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  type JobChildCardContext,
  type JobChildCardStep,
} from "@lore/core/web";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import { useJobCommandCards } from "./useJobCommandCards.tsx";
import { useJobRunCards } from "./useJobRunCards.tsx";

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

/**
 * The cards of a command that says how far it is (#E265, #Q6543).
 */
describe("Job run cards (#E265, #Q6543)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
  });

  const boot = async () => {
    const alepha = Alepha.create()
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(StubRoutes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 7,
        slug: "acme",
        capabilities: ["build"],
        permissions: ["machine:read", "code:read"],
      }),
    );
    alepha.inject(DateTimeProvider).pause();
    const ago = (seconds: number) =>
      new Date(
        alepha.inject(DateTimeProvider).nowMillis() - seconds * 1000,
      ).toISOString();
    return { alepha, ago };
  };

  const Cards = (props: {
    step: JobChildCardStep;
    context: JobChildCardContext;
  }) => {
    const run = useJobRunCards(props.context);
    const command = useJobCommandCards(props.context);
    return (
      <>
        {run.renderForStep(props.step, { folded: true })}
        {command.renderForStep(props.step, { folded: true })}
      </>
    );
  };

  const draw = (
    alepha: Alepha,
    run: TraceRun,
    over: Partial<JobChildCardStep> = {},
  ) => {
    const step: JobChildCardStep = {
      id: "s1",
      name: "Bash",
      state: "running",
      card: {
        type: "shell",
        command: "cd lore && yarn v",
        outputTail: [],
        outputLines: 0,
        run,
      },
      ...over,
    };
    return render(
      <AlephaContext.Provider value={alepha}>
        <Cards
          step={step}
          context={{
            projectId: 7,
            projectSlug: "acme",
            hostJobId: "job-1",
            hostJobIds: ["job-1"],
            running: true,
            toolSteps: [step],
            branch: "q/12",
          }}
        />
      </AlephaContext.Provider>,
    );
  };

  const shard = (over: Partial<TraceRunShard>): TraceRunShard => ({
    run: "w1",
    folder: "lore",
    state: "running",
    startedAt: new Date(0).toISOString(),
    files: 100,
    filesDone: 0,
    filesFailed: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    ...over,
  });

  it("draws a running check's steps, its tests and the time left", async ({
    expect,
  }) => {
    const { alepha, ago } = await boot();
    draw(alepha, {
      checks: [
        {
          run: "v1",
          command: "alepha verify",
          folder: "lore",
          state: "running",
          startedAt: ago(100),
          usualMs: 340_000,
          steps: [
            { name: "yarn lint", state: "passed", ms: 14_000 },
            {
              name: "yarn test",
              state: "running",
              startedAt: ago(83),
              usualMs: 200_000,
              tests: {
                shards: [
                  shard({ filesDone: 43, passed: 1204, startedAt: ago(80) }),
                ],
                failures: [],
              },
            },
            { name: "yarn build", state: "pending", usualMs: 95_000 },
          ],
        },
      ],
    });
    const card = screen.getByTestId("job-check-card");
    expect(card.textContent).toContain("Verify");
    expect(card.textContent).toContain("yarn v");
    expect(screen.getByTestId("job-check-status").textContent).toBe("1 of 3");
    expect(screen.getByTestId("job-check-left").textContent).toBe("~4m left");
    const rows = screen.getAllByTestId("job-check-step");
    expect(rows.map((it) => it.getAttribute("data-state"))).toEqual([
      "passed",
      "running",
      "pending",
    ]);
    expect(rows[1]!.textContent).toBe("test1,204 passed1m 23s");
    expect(rows[2]!.textContent).toBe("build~1m 35s");
    expect(screen.queryByTestId("job-command-card")).toBeNull();
    await alepha.stop();
  });

  it("names a failing test while the others still run", async ({ expect }) => {
    const { alepha, ago } = await boot();
    draw(alepha, {
      checks: [
        {
          run: "v1",
          command: "alepha verify",
          state: "running",
          startedAt: ago(100),
          steps: [
            {
              name: "yarn test",
              state: "running",
              startedAt: ago(83),
              tests: {
                shards: [shard({ filesDone: 43, passed: 900, failed: 1 })],
                failures: [
                  {
                    name: "stops a turn",
                    file: "lore/chat/Wakes.spec.ts",
                    line: 88,
                    message: "Test timed out in 5000ms.",
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const failure = screen.getByTestId("job-run-failure");
    expect(failure.textContent).toBe(
      "Wakes.spec.ts:88 › stops a turnTest timed out in 5000ms.",
    );
    expect(within(failure).getByRole("link").getAttribute("href")).toBe(
      "/acme/code/blob/q/12/lore/chat/Wakes.spec.ts#L88",
    );
    expect(screen.queryByTestId("job-check-left")).toBeNull();
    await alepha.stop();
  });

  it("folds a check that passed, and opens on a click", async ({ expect }) => {
    const { alepha, ago } = await boot();
    draw(
      alepha,
      {
        checks: [
          {
            run: "v1",
            command: "alepha verify",
            state: "passed",
            startedAt: ago(400),
            ms: 333_000,
            steps: [{ name: "lint", state: "passed", ms: 14_000 }],
          },
        ],
      },
      { state: "done" },
    );
    expect(screen.getByTestId("job-check-status").textContent).toBe("Passed");
    expect(screen.queryByTestId("job-check-step")).toBeNull();
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByTestId("job-check-step").textContent).toBe("lint14s");
    await alepha.stop();
  });

  const failedCheck = (ago: (seconds: number) => string): TraceRunCheck => ({
    run: "v1",
    command: "alepha verify",
    state: "failed",
    startedAt: ago(60),
    ms: 9_000,
    steps: [
      { name: "lint", state: "failed", ms: 8_000, output: ["1 error"] },
      { name: "check", state: "stopped", ms: 9_000 },
      { name: "test", state: "pending", usualMs: 200_000 },
    ],
  });

  it("says where a check failed, with what it printed, and nothing twice", async ({
    expect,
  }) => {
    const { alepha, ago } = await boot();
    draw(alepha, { checks: [failedCheck(ago)] }, { state: "failed" });
    expect(screen.getByTestId("job-check-status").textContent).toBe(
      "Failed on lint",
    );
    expect(screen.getByTestId("job-check-output").textContent).toBe("1 error");
    expect(
      screen
        .getAllByTestId("job-check-step")
        .map((it) => it.getAttribute("data-state")),
    ).toEqual(["failed", "stopped", "skipped"]);
    expect(screen.queryByTestId("job-command-card")).toBeNull();
    await alepha.stop();
  });

  it("keeps the command's card when it failed after its check passed", async ({
    expect,
  }) => {
    const { alepha, ago } = await boot();
    draw(
      alepha,
      {
        checks: [
          {
            run: "v1",
            command: "alepha verify",
            state: "passed",
            startedAt: ago(60),
            ms: 9_000,
            steps: [],
          },
        ],
      },
      { state: "failed" },
    );
    expect(screen.getByTestId("job-command-card")).toBeTruthy();
    await alepha.stop();
  });

  it("shows a suite's shards in one card, with the ones to come", async ({
    expect,
  }) => {
    const { alepha, ago } = await boot();
    draw(alepha, {
      tests: {
        shards: [
          shard({
            run: "a",
            shard: "1/3",
            state: "passed",
            filesDone: 100,
            passed: 600,
            startedAt: ago(90),
            ms: 60_000,
          }),
          shard({
            run: "b",
            shard: "2/3",
            filesDone: 50,
            passed: 280,
            failed: 2,
            startedAt: ago(30),
          }),
        ],
        failures: [],
      },
    });
    expect(screen.getByTestId("job-run-counts").textContent).toBe(
      "880 passed2 failed50 files left50%",
    );
    expect(
      screen.getAllByTestId("job-run-shard").map((it) => it.textContent),
    ).toEqual(["Shard 1100 / 1001m", "Shard 250 / 10030s", "Shard 3Queued"]);
    await alepha.stop();
  });
});
