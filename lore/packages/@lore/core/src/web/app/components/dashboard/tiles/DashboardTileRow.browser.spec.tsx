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
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { DashboardCardValue } from "../../../../../api/schemas/dashboardCardValueSchema.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { I18n } from "../../../services/I18n.ts";
import DashboardTileRow from "./DashboardTileRow.tsx";

const apiState = {
  fixed: [] as Array<{ projectId: number; number: number }>,
};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      fixProjectPullRequest: async (input: {
        params: { projectId: number; number: number };
      }) => {
        apiState.fixed.push(input.params);
        return { jobId: "00000000-0000-0000-0000-000000000077" };
      },
    });
  }
}

class Routes {
  projectJob = $page({
    name: "projectJob",
    path: "/:projectSlug/jobs/:jobId",
    component: () => null,
  });
}

describe("DashboardTileRow Fix PR action (#Q5545)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    apiState.fixed = [];
  });

  const mountRow = async (
    row: NonNullable<DashboardCardValue["rows"]>[number],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <ul>
          <DashboardTileRow row={row} variant="list" />
        </ul>
      </AlephaContext.Provider>,
    );
  };

  it("renders Fix PR beside a Needs You row link, starts fix-pr, and links to the running job", async ({
    expect,
  }) => {
    await mountRow({
      id: "#118",
      title: "Fix flaky E2E",
      badge: "jobPullRequestSkipped",
      meta: "conflicts · failing · dirty",
      state: "bad",
      link: {
        route: "projectJob",
        params: {
          projectSlug: "acme",
          jobId: "00000000-0000-0000-0000-000000000010",
        },
        query: { land: "118" },
      },
      action: {
        kind: "fixPr",
        projectId: 7,
        number: 118,
        projectSlug: "acme",
      },
    });

    const fixBtn = screen.getByTestId("tile-row-fix-pr-118");
    // Rendered as a sibling, never nested inside the row link button.
    expect(fixBtn.closest("button")).toBe(fixBtn);

    fireEvent.click(fixBtn);
    await waitFor(() => {
      expect(apiState.fixed).toEqual([{ projectId: 7, number: 118 }]);
    });

    const fixingLink = await screen.findByTestId("tile-row-fixing-pr-118");
    expect(fixingLink.getAttribute("href")).toBe(
      "/acme/jobs/00000000-0000-0000-0000-000000000077",
    );
  });

  it("renders the active fix-pr job link directly when action.jobId is present", async ({
    expect,
  }) => {
    await mountRow({
      id: "#119",
      title: "Already being fixed",
      badge: "jobPullRequestSkipped",
      state: "bad",
      action: {
        kind: "fixPr",
        projectId: 7,
        number: 119,
        jobId: "00000000-0000-0000-0000-000000000088",
        projectSlug: "acme",
      },
    });

    expect(screen.queryByTestId("tile-row-fix-pr-119")).toBeNull();
    expect(
      screen.getByTestId("tile-row-fixing-pr-119").getAttribute("href"),
    ).toBe("/acme/jobs/00000000-0000-0000-0000-000000000088");
  });
});
