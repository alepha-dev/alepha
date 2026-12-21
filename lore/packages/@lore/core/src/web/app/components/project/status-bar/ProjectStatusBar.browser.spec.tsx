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

import type { ProjectStatusBar as ProjectStatusBarData } from "../../../../../api/schemas/projectStatusBarSchema.ts";
import { projectFixture } from "../../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { ProjectStatusBarRegistry } from "../../../registries/ProjectStatusBarRegistry.ts";
import { I18n } from "../../../services/I18n.ts";
import { MemberFeedHub } from "../../../services/MemberFeedHub.ts";
import ProjectStatusBar from "./ProjectStatusBar.tsx";
import ProjectStatusBarButton from "./ProjectStatusBarButton.tsx";

const apiState = {
  payload: {} as ProjectStatusBarData,
  landNowCalls: 0,
};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getProjectStatusBar: async () => apiState.payload,
      landNow: async () => {
        apiState.landNowCalls++;
        return {
          outcome: "landing",
          jobId: "00000000-0000-0000-0000-000000000002",
        };
      },
    });
  }
}

class Routes {
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
}

describe("ProjectStatusBar", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    apiState.payload = {};
    apiState.landNowCalls = 0;
  });

  const mount = async (options?: {
    mobile?: boolean;
    registerRelease?: boolean;
  }) => {
    const mobile = options?.mobile ?? false;
    window.matchMedia = (query: string) =>
      ({
        matches: mobile && query.includes("max-width: 767px"),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(MemberFeedHub)
      .with(ProjectStatusBarRegistry);
    alepha.inject(Routes);
    alepha.inject(I18n);

    if (options?.registerRelease) {
      alepha.inject(ProjectStatusBarRegistry).register({
        key: "test-release",
        side: "right",
        order: 10,
        component: () => (
          <ProjectStatusBarButton data-testid="status-bar-custom-release">
            v1.2.0 · 92%
          </ProjectStatusBarButton>
        ),
      });
    }

    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 7, slug: "acme" }),
    );

    return render(
      <AlephaContext.Provider value={alepha}>
        <ProjectStatusBar />
      </AlephaContext.Provider>,
    );
  };

  it("renders landing branches (with Land now), agent quota, machines, coverage, and registered segments", async ({
    expect,
  }) => {
    apiState.payload = {
      landing: {
        branches: [
          {
            branch: "e/4",
            quests: [{ shortId: 40, title: "Bar" }],
            epic: { number: 4, title: "Status bar" },
          },
          {
            branch: "q/12",
            quests: [{ shortId: 12, title: "Fix links" }],
          },
          {
            branch: "b/28ae8ade",
            quests: [
              { shortId: 21, title: "First of the run" },
              { shortId: 22, title: "Second of the run" },
            ],
          },
        ],
        canLand: true,
      },
      agentQuota: {
        name: "claude-team",
        provider: "claude",
        source: "account",
        windows: [{ label: "5h", status: "allowed", usedPercent: 42 }],
      },
      machines: {
        online: 2,
        offline: 1,
        total: 3,
        upgradable: 0,
        items: [
          {
            id: "00000000-0000-0000-0000-000000000011",
            slug: "vps-1",
            online: true,
            default: true,
            upgradable: false,
            cpu: 24,
            memory: 58,
            disk: 40,
            runningJobs: 1,
            maxJobs: 4,
            queuedJobs: 0,
          },
          {
            id: "00000000-0000-0000-0000-000000000012",
            slug: "vps-2",
            online: false,
            upgradable: false,
            runningJobs: 0,
            maxJobs: 2,
            queuedJobs: 0,
          },
        ],
      },
      coverage: {
        lines: 84.5,
        statements: 82,
        functions: 79,
        branches: 73,
        deltaLines: 0.5,
        testsTotal: 200,
        testsPassed: 200,
        testsFailed: 0,
        testsSkipped: 0,
        branch: "main",
        commitSha: "abcdef1234567",
        day: "2026-12-17",
      },
    };

    await mount({ registerRelease: true });

    await waitFor(() => {
      expect(screen.getByTestId("status-bar-landing").textContent).toContain(
        "3 to land",
      );
    });
    expect(screen.getByTestId("status-bar-quota").textContent).toContain("42%");
    expect(screen.getByTestId("status-bar-machines").textContent).toContain(
      "2/3",
    );
    expect(screen.getByTestId("status-bar-coverage").textContent).toContain(
      "84.5%",
    );
    expect(
      screen.getByTestId("status-bar-custom-release").textContent,
    ).toContain("v1.2.0");

    // Open the landing popover: each branch links to its epic or quest, and
    // Land now starts the landing job.
    fireEvent.click(screen.getByTestId("status-bar-landing"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-landing-popover")).toBeTruthy();
    });
    expect(
      screen
        .getByTestId("status-bar-landing-popover")
        .querySelector('[data-slot="popover-arrow"]'),
    ).toBeTruthy();
    expect(
      screen
        .getByTestId("status-bar-landing-e/4")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/acme/epics/4");
    expect(
      screen
        .getByTestId("status-bar-landing-q/12")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/acme/quests/12");
    // A run's branch holding several quests links each of them (#Q5815).
    expect(
      [
        ...screen
          .getByTestId("status-bar-landing-b/28ae8ade")
          .querySelectorAll("a"),
      ].map((it) => it.getAttribute("href")),
    ).toEqual(["/acme/quests/21", "/acme/quests/22"]);
    fireEvent.click(screen.getByTestId("status-bar-landing-now"));
    await waitFor(() => {
      expect(apiState.landNowCalls).toBe(1);
    });

    // Open Machines popover.
    fireEvent.click(screen.getByTestId("status-bar-machines"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-machines-popover")).toBeTruthy();
    });
    expect(
      screen
        .getByTestId("status-bar-machines-popover")
        .querySelector('[data-slot="popover-arrow"]'),
    ).toBeTruthy();
    expect(screen.getByTestId("status-bar-machine-vps-1")).toBeTruthy();
    expect(screen.getByTestId("status-bar-machine-vps-2")).toBeTruthy();

    // Open Coverage popover.
    fireEvent.click(screen.getByTestId("status-bar-coverage"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-coverage-popover")).toBeTruthy();
    });
    expect(
      screen
        .getByTestId("status-bar-coverage-popover")
        .querySelector('[data-slot="popover-arrow"]'),
    ).toBeTruthy();
    expect(
      screen.getByTestId("status-bar-coverage-popover").textContent,
    ).toContain("200/200 tests passed");
  });

  it("hides Land now when canLand is false, and links the running landing job (#Q5777)", async ({
    expect,
  }) => {
    apiState.payload = {
      landing: {
        branches: [
          { branch: "q/9", quests: [{ shortId: 9, title: "Small fix" }] },
        ],
        job: {
          id: "00000000-0000-0000-0000-000000000009",
          status: "running",
          sessionRoomId: "room-9",
        },
        canLand: false,
      },
    };

    await mount();

    await waitFor(() => {
      expect(screen.getByTestId("status-bar-landing").textContent).toContain(
        "Landing…",
      );
    });
    fireEvent.click(screen.getByTestId("status-bar-landing"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-landing-popover")).toBeTruthy();
    });
    expect(screen.queryByTestId("status-bar-landing-now")).toBeNull();
    expect(
      screen.getByTestId("status-bar-landing-job").getAttribute("href"),
    ).toBe("/acme/agents/room-9");
  });

  it("does not render at all on mobile viewports", async ({ expect }) => {
    apiState.payload = {
      machines: {
        online: 1,
        offline: 0,
        total: 1,
        upgradable: 0,
        items: [],
      },
    };

    await mount({ mobile: true });

    expect(screen.queryByTestId("project-status-bar")).toBeNull();
  });

  it("interleaves registered left segments with core left segments by order (#Q5581)", async ({
    expect,
  }) => {
    apiState.payload = {
      landing: {
        branches: [
          { branch: "q/3", quests: [{ shortId: 3, title: "Land me" }] },
        ],
        canLand: false,
      },
      machines: {
        online: 1,
        offline: 0,
        total: 1,
        upgradable: 0,
        items: [],
      },
    };

    window.matchMedia = () =>
      ({
        matches: false,
        media: "",
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(MemberFeedHub)
      .with(ProjectStatusBarRegistry);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(ProjectStatusBarRegistry).register({
      key: "prompt-jobs",
      side: "left",
      order: 20,
      component: () => (
        <ProjectStatusBarButton data-testid="jobs-header-button">
          0 jobs
        </ProjectStatusBarButton>
      ),
    });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture());

    render(
      <AlephaContext.Provider value={alepha}>
        <ProjectStatusBar />
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("status-bar-landing")).toBeTruthy();
      expect(screen.getByTestId("jobs-header-button")).toBeTruthy();
      expect(screen.getByTestId("status-bar-machines")).toBeTruthy();
    });

    const leftContainer = document.querySelector(
      ".lore-project-status-bar-left",
    )!;
    const order = [
      ...leftContainer.querySelectorAll("[data-status-bar-item]"),
    ].map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual([
      "status-bar-landing",
      "jobs-header-button",
      "status-bar-machines",
    ]);
  });
});
