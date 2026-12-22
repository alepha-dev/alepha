import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { HOST_JOB_CHANGED } from "../../../../api/schemas/hostJobValues.ts";
import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { I18n } from "../../services/I18n.ts";
import { MemberFeedHub } from "../../services/MemberFeedHub.ts";
import { HomeJobs } from "./HomeJobs.tsx";

const jobApi = {
  items: [] as object[],
  listMyRunningJobs: async () => ({ items: jobApi.items }),
};

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({ listMyRunningJobs: jobApi.listMyRunningJobs });
  }
}

const job = (over: object) => ({
  id: "0f0e0d0c-0000-4000-8000-000000000001",
  projectId: 1,
  kind: "agent",
  status: "running",
  prompt: "work-quest",
  input: { agent: "claude", timeoutSeconds: 60, about: { title: "Work" } },
  queuedAt: new Date().toISOString(),
  ...over,
});

describe("HomeJobs", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async () => {
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaDateTime)
      .with(AlephaLogger)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(MemberFeedHub);
    await alepha.start();
    const project = projectFixture({ id: 1, slug: "acme", title: "Acme" });
    return render(
      <AlephaContext.Provider value={alepha}>
        <HomeJobs projects={[project] as never} />
      </AlephaContext.Provider>,
    );
  };

  it("names a job by the quest in hand, and links to its session", async () => {
    jobApi.items = [
      job({
        sessionRoomId: "room-1",
        steps: {
          unit: "quest",
          done: 1,
          total: 3,
          current: 12,
          pending: [],
          quests: [
            {
              shortId: 12,
              title: "Fix the checkout",
              objectives: { done: 0, total: 2, waived: 0 },
            },
          ],
        },
      }),
      job({ id: "0f0e0d0c-0000-4000-8000-000000000002" }),
      job({ id: "0f0e0d0c-0000-4000-8000-000000000003", projectId: 9 }),
    ];
    await mount();

    const link = await screen.findByRole("link", {
      name: "#12 Fix the checkout",
    });
    expect(link.getAttribute("href")).toBe("/acme/agents/room-1");
    expect(screen.getByRole("link", { name: "Work" })).toBeTruthy();
    // A project the page does not hold has no row.
    expect(screen.getAllByTestId("home-job-row")).toHaveLength(2);
  });

  it("draws nothing while no job runs, and shows one as it starts", async () => {
    jobApi.items = [];
    await mount();
    expect(screen.queryByTestId("home-jobs")).toBeNull();

    jobApi.items = [job({})];
    // Again until the first read has settled: a refresh during it is dropped.
    await waitFor(() => {
      alepha!
        .inject(MemberFeedHub)
        .publish({ kind: HOST_JOB_CHANGED, data: {} } as never);
      expect(screen.getAllByTestId("home-job-row")).toHaveLength(1);
    });
  });
});
