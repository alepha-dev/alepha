import type { HostJobResource } from "@lore/core/schemas";
import { FakeViewHost } from "@lore/core/testing/view";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, it, vi } from "vitest";

import JobCard from "../../src/view/JobCard.tsx";

const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";
const PAGE = "https://lore.example.app/acme/sessions/1";

const base: HostJobResource = {
  id: FIRST,
  projectId: 1,
  kind: "agent",
  status: "running",
  machineSlug: "machine-1",
  input: { agent: "claude", prompt: "Lore's preamble, then the words" },
  prompt: "review-epic",
  args: [
    {
      name: "epic",
      type: "epic",
      value: "12",
      reference: "#E12",
      title: "A cart that holds",
    },
  ],
  queuedAt: "2027-01-01T09:57:00.000Z",
  startedAt: "2027-01-01T09:58:00.000Z",
} as HostJobResource;

const ended: Partial<HostJobResource> = {
  status: "succeeded",
  endedAt: "2027-01-01T10:00:00.000Z",
};

/**
 * Lore, as far as a card sees it: its jobs by id, as they are now.
 */
let jobs: Record<string, HostJobResource>;
let cancel: (id: string) => unknown;

const set = (change: Partial<HostJobResource>, id = FIRST) => {
  jobs[id] = { ...base, ...jobs[id], id, ...change };
};

const host = () =>
  new FakeViewHost((name, args) => {
    const id = args.id as string;
    return name === "job_cancel" ? cancel(id) : jobs[id];
  });

const open = async (on: FakeViewHost) => {
  cleanup();
  await act(async () => {
    await on.open();
    render(<JobCard />);
  });
};

/**
 * A card whose run was started, and which read its job once.
 */
const started = async (
  change: Partial<HostJobResource> = {},
  result: Record<string, unknown> = { jobId: FIRST, url: PAGE, skipped: [] },
) => {
  set(change);
  const on = host();
  await open(on);
  await act(() => on.result(result));
  return on;
};

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const comeBack = () =>
  act(async () => {
    FakeViewHost.hide();
    FakeViewHost.show();
  });
const shown = () => document.body.textContent ?? "";

beforeEach(() => {
  // alepha-allow no-vi-mock: a view has no container, so no DateTimeProvider to travel
  vi.useFakeTimers({ now: new Date("2027-01-01T10:00:00.000Z") });
  jobs = {};
  cancel = (id) => jobs[id];
});

afterEach(() => {
  cleanup();
  FakeViewHost.show();
  vi.useRealTimers();
});

describe("the job card, from a job's start to its end", () => {
  it("follows the job every 10 seconds to its end, then stops calling Lore", async ({
    expect,
  }) => {
    const on = await started();
    expect(screen.getByText("review-epic on #E12")).toBeTruthy();
    expect(screen.getByText("A cart that holds")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
    expect(screen.getByText("2 min 0 s")).toBeTruthy();
    expect(shown()).toContain("machine-1 · claude");

    await wait(10_000);
    expect(on.calls).toHaveLength(2);
    expect(screen.getByText("2 min 10 s")).toBeTruthy();

    set({
      status: "succeeded",
      endedAt: "2027-01-01T10:00:15.000Z",
      result: "The plan holds.",
    });
    await wait(10_000);
    expect(screen.getByText("succeeded")).toBeTruthy();
    expect(screen.getByText("2 min 15 s")).toBeTruthy();
    expect(screen.getByText("The plan holds.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();

    await wait(3_600_000);
    await comeBack();
    expect(on.calls).toEqual(
      Array.from({ length: 3 }, () => ({
        name: "job_get",
        args: { id: FIRST },
      })),
    );
  });

  it("shows the job as it is now when Claude starts the card again", async ({
    expect,
  }) => {
    const on = await started();
    expect(screen.getByText("running")).toBeTruthy();
    set({ ...ended, result: "The plan holds." });
    await open(on);
    expect(screen.getByText("succeeded")).toBeTruthy();
    expect(screen.queryByText("running")).toBeNull();
  });

  it("names a free-text run by its first words, from the tool's input", async ({
    expect,
  }) => {
    set({ prompt: undefined, args: undefined });
    const on = host();
    await open(on);
    await act(() =>
      on.input({
        text: "Check why the nightly build is slow.\n\nRead the last ten runs first.",
      }),
    );
    await act(() => on.result({ jobId: FIRST, url: PAGE }));
    expect(
      screen.getByText("Check why the nightly build is slow."),
    ).toBeTruthy();
    expect(shown()).not.toContain("preamble");
  });

  it("names a landing by its name today", async ({ expect }) => {
    await started({ prompt: "land-pull-requests", args: [] });
    expect(screen.getByText("land")).toBeTruthy();
  });
});

describe("how far the job is", () => {
  const steps = (
    unit: "quest" | "objective",
  ): NonNullable<HostJobResource["steps"]> => ({
    unit,
    total: 8,
    done: 3,
    quests: [],
    pending: [],
    stepTimes: [],
  });

  it("counts its quests, with the time for those left", async ({ expect }) => {
    await started({
      steps: steps("quest"),
      pace: { left: 5, low: 60, high: 90, warning: false },
    });
    expect(shown()).toContain("3 of 8 quests");
    expect(shown()).toContain("About 60 to 90 min for the 5 quests left");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "38",
    );
  });

  it("counts the objectives of a job that works one quest", async ({
    expect,
  }) => {
    await started({
      steps: steps("objective"),
      pace: { left: 1, low: 150, high: 200, warning: false },
    });
    expect(shown()).toContain("3 of 8 objectives");
    expect(shown()).toContain(
      "About 2 h 30 min to 3 h 20 min for the objective left",
    );
  });

  it("fills a bar against the usual time, holds it at 90%, and says when it is longer", async ({
    expect,
  }) => {
    await started({ usual: { runs: 20, low: 300, high: 420, p90: 480 } });
    const bar = () =>
      Number(screen.getByRole("progressbar").getAttribute("aria-valuenow"));
    expect(shown()).toContain("Usually 5 to 7 min");
    expect(bar()).toBe(23);
    expect(shown()).not.toContain("longer than usual");

    await wait(600_000);
    expect(bar()).toBe(90);
    expect(shown()).toContain("longer than usual");
  });

  it("writes a short usual time in seconds", async ({ expect }) => {
    await started({ usual: { runs: 20, low: 45, high: 90, p90: 120 } });
    expect(shown()).toContain("Usually 45 s to 1.5 min");
  });

  it("writes a long usual time in whole hours and minutes", async ({
    expect,
  }) => {
    await started({
      usual: { runs: 20, low: 7_200, high: 10_776, p90: 12_000 },
    });
    expect(shown()).toContain("Usually 2 h to 3 h");
    expect(shown()).not.toContain("60 min");
  });

  it("shows the time spent only when it knows neither", async ({ expect }) => {
    await started();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(shown()).not.toContain("Usually");
    expect(screen.getByText("2 min 0 s")).toBeTruthy();
  });
});

describe("a job that waits, or did not go well", () => {
  it("says why a queued job waits, and since when", async ({ expect }) => {
    await started({
      status: "queued",
      startedAt: undefined,
      machineSlug: undefined,
      waitReason: "Every machine that fits is full",
    });
    expect(screen.getByText("queued")).toBeTruthy();
    expect(screen.getByText("Every machine that fits is full")).toBeTruthy();
    expect(screen.getByText("3 min 0 s")).toBeTruthy();
  });

  it("says a job its machine has not picked up waits for it, not that it runs", async ({
    expect,
  }) => {
    await started({
      awaitsMachine: true,
      startedAt: undefined,
      usual: { runs: 20, low: 300, high: 420, p90: 480 },
    });
    expect(screen.getByText("waiting for its machine")).toBeTruthy();
    expect(screen.queryByText("running")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("goes on refreshing a job that waits on a person while it runs, and rests once it has ended", async ({
    expect,
  }) => {
    const on = await started({ waiting: true });
    expect(screen.getByText("waiting on a person")).toBeTruthy();
    await wait(10_000);
    expect(on.calls).toHaveLength(2);

    set({ ...ended, waiting: true });
    await wait(10_000);
    expect(screen.getByText("waiting on a person")).toBeTruthy();
    expect(shown()).toContain("Answer its question in Lore");
    await wait(3_600_000);
    expect(on.calls).toHaveLength(3);
    await comeBack();
    expect(on.calls).toHaveLength(4);
  });

  it.for([
    ["failed", "Exit code 1"],
    ["timed_out", "It ran past its 4 h"],
    ["cancelled", "Stopped by Ada"],
  ] as const)(
    "says why a job reads %s, before its reply",
    async ([status, reason], { expect }) => {
      await started({
        ...ended,
        status,
        reason,
        result: "What I had so far.",
      });
      expect(screen.getByText(status)).toBeTruthy();
      expect(shown().indexOf(reason)).toBeGreaterThan(0);
      expect(shown().indexOf(reason)).toBeLessThan(
        shown().indexOf("What I had so far."),
      );
    },
  );
});

describe("the agent's reply", () => {
  const long = [
    "## Findings",
    "",
    "The plan **holds**. See [the run](https://ci.example.app/1), [a page](/acme/quests/1).",
    "",
    "| quest | state |",
    "| --- | --- |",
    "| one | done |",
    "",
    "![a chart of the runs](https://img.example.app/runs.png)",
    "",
    "<b onclick='alert(1)'>raw</b>",
    "",
    "- first",
    "- second",
  ].join("\n");

  it("is formatted text, folded until asked for", async ({ expect }) => {
    await started({ ...ended, result: long });
    expect(screen.getByText("holds").tagName).toBe("STRONG");
    expect(screen.getByRole("table")).toBeTruthy();
    const reply = screen.getByTestId("job-reply");
    expect(reply.getAttribute("data-folded")).toBe("true");
    await click("Show all");
    expect(reply.getAttribute("data-folded")).toBe("false");
    await click("Show less");
    expect(reply.getAttribute("data-folded")).toBe("true");
  });

  it("is not folded when it is short", async ({ expect }) => {
    await started({ ...ended, result: "All good." });
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    expect(screen.getByTestId("job-reply").getAttribute("data-folded")).toBe(
      "false",
    );
  });

  it("opens its web links through Claude, and shows an address Claude did not open", async ({
    expect,
  }) => {
    const on = await started({ ...ended, result: long });
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "the run" }));
    });
    expect(on.links).toEqual(["https://ci.example.app/1"]);
    expect(screen.queryByText("https://ci.example.app/1")).toBeNull();
    // A path of an app is no address a host can open.
    expect(screen.queryByRole("link", { name: "a page" })).toBeNull();
    expect(document.querySelector("a")).toBeNull();

    on.refuses = true;
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "the run" }));
    });
    expect(screen.getByText("https://ci.example.app/1")).toBeTruthy();
  });

  it("draws no image and no raw HTML", async ({ expect }) => {
    await started({ ...ended, result: long });
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("a chart of the runs")).toBeTruthy();
    expect(document.querySelector("b")).toBeNull();
    expect(document.querySelector("[onclick]")).toBeNull();
  });

  it("says when it was cut", async ({ expect }) => {
    await started({ ...ended, result: "All good.", resultTruncated: true });
    expect(screen.getByText(/reply was cut/)).toBeTruthy();
  });
});

describe("Stop", () => {
  it("asks first, then reads Stopping until the job has ended", async ({
    expect,
  }) => {
    const on = await started();
    await click("Stop");
    expect(on.calls.filter((it) => it.name === "job_cancel")).toHaveLength(0);

    await click("Stop it");
    expect(on.calls.slice(1)).toEqual([
      { name: "job_cancel", args: { id: FIRST } },
      { name: "job_get", args: { id: FIRST } },
    ]);
    expect(screen.getByText("Stopping")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();

    await wait(10_000);
    expect(screen.getByText("Stopping")).toBeTruthy();

    set({ ...ended, status: "cancelled", reason: "Stopped by Ada" });
    await wait(10_000);
    expect(screen.queryByText("Stopping")).toBeNull();
    expect(screen.getByText("cancelled")).toBeTruthy();
  });

  it("shows Lore's sentence when it refused, and can be asked again", async ({
    expect,
  }) => {
    cancel = () => {
      throw new Error("You may not stop this job");
    };
    await started();
    await click("Stop");
    await click("Stop it");
    expect(screen.getByText("You may not stop this job")).toBeTruthy();
    expect(screen.queryByText("Stopping")).toBeNull();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });
});

describe("a run that did not start by itself", () => {
  it("follows the running job it waits behind, with no Stop", async ({
    expect,
  }) => {
    const on = await started(
      {},
      { queuedBehind: FIRST, url: PAGE, skipped: [] },
    );
    expect(on.calls[0]).toEqual({ name: "job_get", args: { id: FIRST } });
    expect(shown()).toContain("Your run starts when this one ends");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open in Lore" })).toBeTruthy();

    set({ ...ended, result: "Done." });
    await wait(10_000);
    expect(shown()).toContain("This run has ended, and yours starts after it");
    await wait(3_600_000);
    expect(on.calls).toHaveLength(2);
  });

  it("shows Lore's sentence for a run Lore refused to start, and calls nothing", async ({
    expect,
  }) => {
    const on = host();
    await open(on);
    await act(() =>
      on.refuse("A run of work-quest for #Q7 is already running: job 1"),
    );
    expect(
      screen.getByText("A run of work-quest for #Q7 is already running: job 1"),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    await wait(60_000);
    expect(on.calls).toEqual([]);
  });
});

describe("a job Lore continues in another one", () => {
  it("goes on with the new job within a minute of a failure, marked Continued", async ({
    expect,
  }) => {
    const on = await started();
    set({ ...ended, status: "failed", reason: "context_limit: too long" });
    await wait(10_000);
    expect(screen.getByText("failed")).toBeTruthy();
    expect(screen.queryByText("Continued")).toBeNull();

    set({ latestJobId: SECOND });
    set({ machineSlug: "machine-2" }, SECOND);
    await wait(10_000);
    expect(screen.getByText("running")).toBeTruthy();
    expect(screen.getByText("Continued")).toBeTruthy();
    expect(shown()).toContain("machine-2");

    // Everything is about the new job from here, Stop included.
    await wait(10_000);
    expect(on.calls.at(-1)).toEqual({
      name: "job_get",
      args: { id: SECOND },
    });
    await click("Stop");
    await click("Stop it");
    expect(on.calls.find((it) => it.name === "job_cancel")?.args).toEqual({
      id: SECOND,
    });
    // The session, and so its page, is the same.
    await click("Open in Lore");
    expect(on.links).toEqual([PAGE]);
  });

  it("stops reading a minute after a failure, and looks again when it is visible", async ({
    expect,
  }) => {
    const on = await started({
      ...ended,
      status: "failed",
      reason: "quota_exceeded: no credit left",
    });
    await wait(60_000);
    const read = on.calls.length;
    expect(read).toBe(7);
    await wait(3_600_000);
    expect(on.calls).toHaveLength(read);

    set({ latestJobId: SECOND });
    set({}, SECOND);
    await comeBack();
    expect(screen.getByText("Continued")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
  });

  it("goes on with the job an answered question started", async ({
    expect,
  }) => {
    await started({ ...ended, waiting: true });
    set({ waiting: undefined, latestJobId: SECOND });
    set({}, SECOND);
    await comeBack();
    expect(screen.getByText("Continued")).toBeTruthy();
    expect(screen.queryByText("waiting on a person")).toBeNull();
  });

  it("is led to the latest job by one read when Claude starts it again", async ({
    expect,
  }) => {
    const on = await started({ ...ended, status: "failed" });
    set({ latestJobId: SECOND });
    set({}, SECOND);
    await open(on);
    expect(screen.getByText("Continued")).toBeTruthy();
    expect(on.calls.slice(-2).map((it) => it.args.id)).toEqual([FIRST, SECOND]);
  });
});
