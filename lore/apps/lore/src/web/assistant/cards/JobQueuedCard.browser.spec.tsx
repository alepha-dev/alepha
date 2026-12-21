import type { HostJobResource } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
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

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      listMachines: async () => ({ items: machines }),
      listProjectJobs: async () => ({ items: inFlight }),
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
    expect(screen.getByTestId("job-queued-waited").textContent).toMatch(
      /^queued \d+/,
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
});
