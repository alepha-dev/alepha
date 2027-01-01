import type { HostJobResource } from "@lore/core/schemas";
import { HOST_JOB_CHANGED } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n, MemberFeedHub } from "@lore/core/web";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import JobQueuedCard from "./JobQueuedCard.tsx";

const MACHINE = "00000000-0000-4000-8000-00000000a001";
const OTHER = "00000000-0000-4000-8000-00000000a002";

const job = (
  id: string,
  queuedAt: string,
  over: Partial<HostJobResource> = {},
): HostJobResource =>
  ({
    id,
    projectId: 7,
    machineId: MACHINE,
    machineSlug: "server-1",
    kind: "agent",
    status: "queued",
    input: { source: { mode: "write" } },
    queuedAt,
    ...over,
  }) as HostJobResource;

const machine = (over: Record<string, unknown> = {}) => ({
  id: MACHINE,
  slug: "server-1",
  online: true,
  modules: ["runners"],
  summary: {
    jobs: {
      width: { write: 1, read: 2, chat: 4 },
      running: { write: 1, read: 0, chat: 0 },
      queued: 3,
    },
  },
  ...over,
});

let machines: unknown[] = [];
let inFlight: HostJobResource[] = [];
let calls = { machines: 0, jobs: 0 };

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listMachines: async () => {
        calls.machines += 1;
        return { items: machines };
      },
      listProjectJobs: async () => {
        calls.jobs += 1;
        return { items: inFlight };
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

const boot = async () => {
  const alepha = Alepha.create()
    .with({ provide: LinkProvider, use: FakeLinkProvider })
    .with(AlephaLogger)
    .with(AlephaDateTime)
    .with(AlephaReact)
    .with(AlephaReactI18n)
    .with(AlephaReactRouter)
    .with(MemberFeedHub)
    .with(StubRoutes);
  alepha.inject(I18n);
  alepha.inject(AppI18n);
  await alepha.start();
  await alepha.inject(I18nProvider).setLang("en");
  alepha.store.set(
    currentProjectAtom,
    projectFixture({ id: 7, slug: "acme", permissions: ["machine:read"] }),
  );
  return alepha;
};

describe("JobQueuedCard (#Q5812)", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    calls = { machines: 0, jobs: 0 };
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  it("names the machine whose lane is full, how long the job waited and the project's jobs ahead of it, with Move to…", async () => {
    const mine = job("job-3", "2026-12-21T10:05:00.000Z");
    machines = [
      machine(),
      { ...machine({ id: OTHER, slug: "laptop" }), summary: null },
    ];
    inFlight = [
      job("job-1", "2026-12-21T10:00:00.000Z"),
      job("job-2", "2026-12-21T10:01:00.000Z"),
      // Another lane, and a job queued after this one: neither is ahead.
      job("job-r", "2026-12-21T10:02:00.000Z", {
        input: { source: { mode: "read" } },
      } as Partial<HostJobResource>),
      job("job-4", "2026-12-21T10:09:00.000Z"),
      job("job-run", "2026-12-21T09:00:00.000Z", { status: "running" }),
      mine,
    ];
    alepha = await boot();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );

    expect(screen.getByTestId("job-queued-card").textContent).toContain(
      "Waiting for a slot",
    );
    await waitFor(() =>
      expect(screen.getByTestId("job-queued-reason").textContent).toBe(
        "On server-1, whose write lane is full (1 of 1 running): it starts when one ends.",
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("job-queued-ahead").textContent).toBe(
        "2 of the project's jobs wait ahead of it.",
      ),
    );
    // The fixture's time is fixed and the clock is not: under a minute (or
    // ahead of the clock) reads "just now", later in minutes.
    expect(screen.getByTestId("job-queued-waited").textContent).toMatch(
      /^queued (just now|\d+)/,
    );
    expect(screen.getByTestId("job-move")).toBeTruthy();
  });

  it("says the machine is offline, and nothing about a queue it heads", async () => {
    const mine = job("job-1", "2026-12-21T10:00:00.000Z", {
      input: { source: { mode: "read" } },
    } as Partial<HostJobResource>);
    machines = [machine({ online: false })];
    inFlight = [mine];
    alepha = await boot();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("job-queued-reason").textContent).toBe(
        "On server-1, which is offline: it starts once the machine is back.",
      ),
    );
    expect(screen.queryByTestId("job-queued-ahead")).toBeNull();
  });

  it("says a job sent to a machine waits for that machine, not for a slot, and still moves (#Q6536)", async () => {
    const mine = job("job-1", "2026-12-21T10:05:00.000Z", {
      status: "running",
      awaitsMachine: true,
    });
    // The job holds its slot already: the lane reads full with it alone.
    machines = [machine()];
    inFlight = [mine, job("job-0", "2026-12-21T10:00:00.000Z")];
    alepha = await boot();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("job-queued-reason").textContent).toBe(
        "Sent to server-1, which has not picked it up yet: it starts once it does.",
      ),
    );
    expect(screen.getByText("Waiting for its machine")).toBeTruthy();
    expect(screen.queryByTestId("job-queued-ahead")).toBeNull();
    expect(screen.getByTestId("job-move")).toBeTruthy();
  });

  it("says a slot is free when the lane has room", async () => {
    const mine = job("job-1", "2026-12-21T10:00:00.000Z", {
      input: { source: { mode: "read" } },
    } as Partial<HostJobResource>);
    machines = [machine()];
    inFlight = [mine];
    alepha = await boot();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("job-queued-reason").textContent).toBe(
        "On server-1, which has a free slot: it starts in a moment.",
      ),
    );
  });
  it("does not call a machine with no lanes, or none of the job's kind, free (#Q5827)", async () => {
    const mine = job("job-1", "2026-12-21T10:00:00.000Z");
    machines = [
      machine({
        summary: {
          jobs: {
            width: { write: 0, read: 2, chat: 4 },
            running: { write: 0, read: 0, chat: 0 },
            queued: 1,
          },
        },
      }),
    ];
    inFlight = [mine];
    alepha = await boot();
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("job-queued-reason").textContent).toBe(
        "On server-1, which runs no write jobs: it cannot start there, move it to another machine.",
      ),
    );
    view.unmount();
    await alepha.stop();

    // Runners that report no lanes at all.
    machines = [machine({ summary: { jobs: null } })];
    alepha = await boot();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("job-queued-reason").textContent).toBe(
        "On server-1, which runs no write jobs: it cannot start there, move it to another machine.",
      ),
    );
  });

  it("says nothing of a machine the list does not hold, and 'no machine' only for a job with none (#Q5827)", async () => {
    const mine = job("job-1", "2026-12-21T10:00:00.000Z", { machineSlug: "" });
    machines = [];
    inFlight = [mine];
    alepha = await boot();
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );
    await waitFor(() => expect(calls.machines).toBe(1));
    await act(async () => {});
    expect(screen.queryByTestId("job-queued-reason")).toBeNull();
    view.unmount();

    const none = job("job-2", "2026-12-21T10:00:00.000Z", {
      machineId: undefined,
      machineSlug: undefined,
    });
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={none} />
      </AlephaContext.Provider>,
    );
    expect(screen.getByTestId("job-queued-reason").textContent).toBe(
      "No machine takes it yet: it starts when one can run the project's jobs.",
    );
  });

  it("says a job in the shared queue waits for a free machine, why, and counts only the shared jobs ahead (#Q6755)", async () => {
    const shared = (id: string, queuedAt: string, waitReason?: string) =>
      job(id, queuedAt, {
        machineId: undefined,
        machineSlug: undefined,
        shared: true,
        ...(waitReason ? { waitReason } : {}),
      } as Partial<HostJobResource>);
    const mine = shared(
      "job-3",
      "2026-12-21T10:00:00.000Z",
      "every Auto machine is busy",
    );
    machines = [machine()];
    inFlight = [
      shared("job-1", "2026-12-21T09:00:00.000Z"),
      // A job sent to a machine is not ahead in the shared queue.
      job("job-2", "2026-12-21T09:30:00.000Z"),
      mine,
    ];
    alepha = await boot();
    const view = render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );
    expect(screen.getByTestId("job-queued-reason").textContent).toBe(
      "Waits for a free machine: every Auto machine is busy",
    );
    await waitFor(() =>
      expect(screen.getByTestId("job-queued-ahead").textContent).toBe(
        "1 of the project's jobs waits ahead of it.",
      ),
    );
    view.unmount();

    const plain = shared("job-4", "2026-12-21T10:00:00.000Z");
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={plain} />
      </AlephaContext.Provider>,
    );
    expect(screen.getByTestId("job-queued-reason").textContent).toBe(
      "Waits for a free machine.",
    );
  });

  it("says a job's machine is kept for an exclusive CI job, never that it is free (#Q6816)", async () => {
    const held = job("job-3", "2026-12-21T10:00:00.000Z", {
      waitReason: "builder is kept for an exclusive CI job of acme",
    } as Partial<HostJobResource>);
    machines = [machine()];
    inFlight = [held];
    alepha = await boot();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={held} />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("job-queued-reason").textContent).toBe(
        "builder is kept for an exclusive CI job of acme.",
      ),
    );
  });

  it("reads the lane and the jobs ahead again on the project's job.changed frames (#Q5827)", async () => {
    const mine = job("job-3", "2026-12-21T10:05:00.000Z");
    machines = [machine()];
    inFlight = [job("job-1", "2026-12-21T10:00:00.000Z"), mine];
    alepha = await boot();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("job-queued-ahead").textContent).toBe(
        "1 of the project's jobs waits ahead of it.",
      ),
    );
    const hub = alepha.inject(MemberFeedHub);

    // Another project's job: nothing to read again.
    await act(async () => {
      hub.publish({
        kind: HOST_JOB_CHANGED,
        data: { projectId: 8, jobId: "elsewhere", status: "running" },
      });
    });
    expect(calls).toEqual({ machines: 1, jobs: 1 });

    // The job ahead started and the lane has room again.
    machines = [
      machine({
        summary: {
          jobs: {
            width: { write: 2, read: 2, chat: 4 },
            running: { write: 1, read: 0, chat: 0 },
            queued: 1,
          },
        },
      }),
    ];
    inFlight = [
      job("job-1", "2026-12-21T10:00:00.000Z", { status: "running" }),
      mine,
    ];
    await act(async () => {
      hub.publish({
        kind: HOST_JOB_CHANGED,
        data: { projectId: 7, jobId: "job-1", status: "running" },
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId("job-queued-reason").textContent).toBe(
        "On server-1, which has a free slot: it starts in a moment.",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("job-queued-ahead")).toBeNull(),
    );
  });

  it("reads 'just now' for its first minute, not '0m' (#Q5827)", async () => {
    const mine = job("job-1", new Date().toISOString());
    machines = [machine()];
    inFlight = [mine];
    alepha = await boot();
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );
    expect(screen.getByTestId("job-queued-waited").textContent).toBe(
      "queued just now",
    );
  });
  it("has the page read its job again once its own read sees the job started, a frame lost (#Q5827)", async () => {
    const mine = job("job-3", "2026-12-21T10:05:00.000Z");
    machines = [machine()];
    inFlight = [{ ...mine, status: "running" } as HostJobResource];
    alepha = await boot();
    const cache = alepha.inject(QueryCache);
    cache.set(["job-session-host-job", "job-3"], mine);
    render(
      <AlephaContext.Provider value={alepha}>
        <JobQueuedCard job={mine} />
      </AlephaContext.Provider>,
    );
    await waitFor(() =>
      expect(cache.get(["job-session-host-job", "job-3"])).toBeUndefined(),
    );
  });
});
