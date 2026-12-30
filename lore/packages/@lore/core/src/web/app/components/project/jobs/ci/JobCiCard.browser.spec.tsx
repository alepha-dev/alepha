import {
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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type {
  JobCiJob,
  JobCiRun,
} from "../../../../../../api/schemas/jobCiRunSchema.ts";
import type { JobCiStep } from "../../../../../../api/schemas/jobCiStepSchema.ts";
import {
  projectFixture,
  virtualClientFake,
} from "../../../../../../testing/index.ts";
import { currentProjectAtom } from "../../../../atoms/currentProjectAtom.ts";
import type {
  JobChildCardContext,
  JobChildCardStep,
} from "../../../../registries/JobChildCardRegistry.ts";
import { I18n } from "../../../../services/I18n.ts";
import { useJobCiCards } from "./useJobCiCards.tsx";

const START = Date.parse("2026-12-30T10:00:00.000Z");
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const JOB = "00000000-0000-4000-8000-000000000001";

const step = (
  name: string,
  state: JobCiStep["state"],
  over: Partial<JobCiStep> = {},
): JobCiStep => ({ name, state, ...over });

const job = (
  name: string,
  state: JobCiJob["state"],
  steps: JobCiStep[] = [],
  over: Partial<JobCiJob> = {},
): JobCiJob => ({
  id: name,
  name,
  state,
  ...(state === "pending" ? {} : { startedAt: at(0) }),
  ...(state === "passed" || state === "failed" ? { endedAt: at(40) } : {}),
  url: `https://github.com/acme/web/actions/runs/9/job/${name.replace(/\W/g, "")}`,
  steps,
  ...over,
});

const github = (over: Partial<JobCiRun> = {}): JobCiRun => ({
  ci: "github",
  id: "11111111-1111-4111-8111-111111111111",
  jobId: JOB,
  name: "Release (dry run)",
  ref: "main",
  inputs: ["minor"],
  status: "running",
  url: "https://github.com/acme/web/actions/runs/9",
  requestedAt: at(-5),
  startedAt: at(0),
  jobs: [],
  ...over,
});

let runs: JobCiRun[] = [];
const asked: string[] = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listJobCiRuns: async (input: { query: { jobIds: string } }) => {
        asked.push(`runs ${input.query.jobIds}`);
        return { runs };
      },
      getJobCiStepLog: async (input: {
        query: { ciJobId: string; step: number; task?: number };
      }) => {
        const { ciJobId, step, task } = input.query;
        asked.push(`log ${ciJobId} ${step} ${task ?? "-"}`);
        return { lines: [`log of ${step}`] };
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

const Session = (props: { steps: JobChildCardStep[]; running?: boolean }) => {
  const context: JobChildCardContext = {
    projectId: 7,
    projectSlug: "acme",
    hostJobId: JOB,
    hostJobIds: [JOB],
    running: props.running ?? true,
    toolSteps: props.steps,
  };
  const cards = useJobCiCards(context);
  return (
    <>
      {props.steps.map((it) => (
        <div key={it.id} data-testid={`step-${it.id}`}>
          {cards.renderForStep(it, { folded: true })}
        </div>
      ))}
      <div data-testid="rest">{cards.renderFallback()}</div>
    </>
  );
};

describe("The CI run card of an agent job (#Q6573)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    asked.length = 0;
    runs = [];
  });

  const show = async (
    items: JobCiRun[],
    options: { steps?: JobChildCardStep[]; second?: number } = {},
  ) => {
    runs = items;
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(StubRoutes);
    alepha.inject(I18n);
    const time = alepha.inject(DateTimeProvider);
    time.pause();
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    await time.travel(START + (options.second ?? 30) * 1000 - time.nowMillis());
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, slug: "acme" }),
    );
    render(
      <AlephaContext.Provider value={alepha}>
        <Session
          steps={
            options.steps ?? [
              { id: "a", name: "mcp__lore__workflow_run", state: "done" },
            ]
          }
        />
      </AlephaContext.Provider>,
    );
    return { time, card: await screen.findByTestId("job-ci-card") };
  };

  it("says a run was asked for, before the CI has it", async ({ expect }) => {
    const { card } = await show([
      github({ status: "starting", startedAt: undefined, url: undefined }),
    ]);
    expect(
      within(screen.getByTestId("step-a")).getByTestId("job-ci-card"),
    ).toBe(card);
    expect(card.textContent).toContain("Release (dry run)");
    expect(card.textContent).toContain("main · minor");
    expect(card.textContent).toContain("Starting on GitHub");
    expect(screen.getByTestId("live-elapsed").textContent).toBe("35s");
    expect(screen.queryByTestId("job-ci-bar")).toBeNull();
    expect(screen.queryByTestId("job-ci-link")).toBeNull();
  });

  it("shows the steps of a running run's only job, with what is left and what is to come", async ({
    expect,
  }) => {
    const { card } = await show([
      github({
        usualMs: 95_000,
        jobs: [
          job("release", "running", [
            step("Set up", "passed", { ms: 400 }),
            step("Build", "running", { startedAt: at(10), usualMs: 40_000 }),
            step("Publish", "pending"),
          ]),
        ],
      }),
    ]);
    expect(screen.getByTestId("job-ci-status").textContent).toBe("1 of 3");
    expect(screen.getByTestId("job-ci-left").textContent).toBe("~1m 10s left");
    const rows = screen.getAllByTestId("job-ci-step");
    expect(rows.map((it) => it.dataset.state)).toEqual([
      "passed",
      "running",
      "pending",
    ]);
    expect(rows[0]!.textContent).toContain("<1s");
    expect(rows[1]!.textContent).toContain("20s");
    expect(within(card).getByTestId("job-ci-link").getAttribute("href")).toBe(
      "https://github.com/acme/web/actions/runs/9",
    );

    fireEvent.click(screen.getByTestId("job-ci-toggle"));
    expect(screen.queryAllByTestId("job-ci-step")).toEqual([]);
  });

  it("folds what needs no attention in a long job, and links the failed step to its log", async ({
    expect,
  }) => {
    await show([
      github({
        status: "failed",
        endedAt: at(296),
        jobs: [
          job("release", "failed", [
            ...Array.from({ length: 9 }, (_, i) =>
              step(`Check ${i}`, "passed", { ms: 2000 }),
            ),
            step("Build the image", "failed", { ms: 61_000 }),
            ...Array.from({ length: 4 }, (_, i) =>
              step(`Publish ${i}`, "skipped"),
            ),
          ]),
        ],
      }),
    ]);
    expect(screen.getByTestId("job-ci-status").textContent).toBe("Failed");
    expect(
      screen.getAllByTestId("job-ci-fold").map((it) => it.textContent),
    ).toEqual(["9 steps passed18s", "4 steps skipped"]);
    const [failed] = screen.getAllByTestId("job-ci-step");
    expect(failed!.textContent).toContain("Build the image");
    expect(
      within(failed!).getByTestId("job-ci-link").getAttribute("href"),
    ).toBe("https://github.com/acme/web/actions/runs/9/job/release");

    fireEvent.click(screen.getByText("9 steps passed"));
    expect(screen.getAllByTestId("job-ci-step")).toHaveLength(10);
  });

  it("groups a matrix, puts what failed first and holds the running ones to six lines", async ({
    expect,
  }) => {
    await show([
      github({
        name: "Verify",
        jobs: [
          job("checks", "passed"),
          job("test (1)", "passed"),
          job("test (2)", "running"),
          job("e2e (api)", "failed", [
            step("Run them", "failed", { ms: 9000 }),
          ]),
          job("e2e (web)", "passed"),
          ...Array.from({ length: 7 }, (_, i) => job(`build ${i}`, "running")),
          job("gate", "pending"),
        ],
      }),
    ]);
    expect(screen.getByTestId("job-ci-status").textContent).toBe(
      "1 failed · 4 of 13",
    );
    const rows = screen.getAllByTestId("job-ci-job");
    expect(rows).toHaveLength(7);
    expect(rows[0]!.textContent).toContain("e2e");
    expect(screen.getByTestId("job-ci-failed-at").textContent).toContain(
      "(api) › Run them",
    );
    expect(rows[1]!.textContent).toContain("1 / 2");
    expect(
      screen.getAllByTestId("job-ci-fold").map((it) => it.textContent),
    ).toEqual(["1 job passed", "1 job to come"]);
    fireEvent.click(screen.getByText("2 more running"));
    expect(screen.getAllByTestId("job-ci-job")).toHaveLength(9);
  });

  it("opens a Lore CI step on its log, a live one on its last lines", async ({
    expect,
  }) => {
    const { card } = await show(
      [
        github({
          ci: "lore",
          id: "22222222-2222-4222-8222-222222222222",
          name: "Release",
          number: 56,
          url: undefined,
          jobs: [
            job("release", "running", [
              step("Install", "passed", { ms: 2000, log: true }),
              step("Build", "running", {
                startedAt: at(5),
                tasks: [
                  step("client", "passed", { ms: 9000, log: true }),
                  step("server", "running", {
                    startedAt: at(14),
                    log: true,
                    lines: ["bundling"],
                  }),
                ],
              }),
            ]),
          ],
        }),
      ],
      { steps: [{ id: "a", name: "mcp__lore__ci_dispatch", state: "done" }] },
    );
    expect(within(card).getByTestId("job-ci-link").textContent).toBe("Run #56");
    expect(within(card).getByTestId("job-ci-link").getAttribute("href")).toBe(
      "/acme/settings/pipelines/runs/22222222-2222-4222-8222-222222222222",
    );
    expect(screen.getByTestId("job-ci-status").textContent).toBe("2 of 3");
    expect(screen.getByTestId("job-ci-log").textContent).toBe("bundling");
    expect(asked.filter((it) => it.startsWith("log"))).toEqual([]);

    fireEvent.click(screen.getByText("client"));
    await waitFor(() =>
      expect(
        screen.getAllByTestId("job-ci-log").map((it) => it.textContent),
      ).toEqual(["log of 1", "bundling"]),
    );
    expect(asked).toContain("log release 1 0");
  });

  it("reads the runs again while one moves, and no more once all ended", async ({
    expect,
  }) => {
    const { time } = await show([
      github({ jobs: [job("release", "running", [step("Build", "running")])] }),
    ]);
    const before = asked.length;
    runs = [github({ status: "passed", endedAt: at(33), jobs: [] })];
    await time.travel(2_500);
    await waitFor(() =>
      expect(screen.getByTestId("job-ci-status").textContent).toBe("Passed"),
    );
    expect(asked.length).toBe(before + 1);
    expect(screen.queryByTestId("job-ci-bar")).toBeNull();
    await time.travel(20_000);
    expect(asked.length).toBe(before + 1);
  });

  it("puts a run no step is known for at the end", async ({ expect }) => {
    await show([github()], {
      steps: [{ id: "a", name: "Read", state: "done" }],
    });
    expect(
      within(screen.getByTestId("rest")).getByTestId("job-ci-card"),
    ).toBeDefined();
  });
});
