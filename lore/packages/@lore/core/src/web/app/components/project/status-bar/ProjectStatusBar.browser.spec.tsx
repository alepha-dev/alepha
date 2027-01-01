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
};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getProjectStatusBar: async () => apiState.payload,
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
        side: "left",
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

  it("renders agent quota, machines, coverage, and registered segments, and no landing segment (#Q5846)", async ({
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
      expect(screen.getByTestId("status-bar-quota").textContent).toContain(
        "42%",
      );
    });
    // Release then coverage on the left, quota then machines on the right
    // (#Q6832).
    const side = (name: string) =>
      [
        ...document.querySelectorAll(
          `.lore-project-status-bar-${name} [data-status-bar-item]`,
        ),
      ].map((el) => el.getAttribute("data-testid"));
    expect(side("left")).toEqual([
      "status-bar-custom-release",
      "status-bar-coverage",
    ]);
    expect(side("right")).toEqual(["status-bar-quota", "status-bar-machines"]);
    // What is landing shows in the jobs popover now, not as a segment.
    expect(screen.queryByTestId("status-bar-landing")).toBeNull();
    expect(screen.getByTestId("status-bar-machines").textContent).toContain(
      "2/3",
    );
    expect(screen.getByTestId("status-bar-coverage").textContent).toContain(
      "84.5%",
    );
    expect(
      screen.getByTestId("status-bar-custom-release").textContent,
    ).toContain("v1.2.0");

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

  it("shows a measure the run does not have as missing, not as 0% (#Q6715)", async ({
    expect,
  }) => {
    apiState.payload = {
      coverage: {
        lines: 84.5,
        functions: 79,
        testsTotal: 10,
        testsPassed: 10,
        testsFailed: 0,
        testsSkipped: 0,
        branch: "main",
        commitSha: "abcdef1234567",
        day: "2026-12-17",
      },
    };

    await mount();
    await waitFor(() =>
      expect(screen.getByTestId("status-bar-coverage")).toBeTruthy(),
    );
    fireEvent.click(screen.getByTestId("status-bar-coverage"));
    await waitFor(() =>
      expect(screen.getByTestId("status-bar-coverage-popover")).toBeTruthy(),
    );

    const text = screen.getByTestId("status-bar-coverage-popover").textContent;
    expect(text).toContain("Branches-");
    expect(text).toContain("Statements-");
    expect(text).toContain("Functions79%");
  });

  it("renders on mobile too, its left part hidden and its segments compact (#Q5842)", async ({
    expect,
  }) => {
    apiState.payload = {
      machines: {
        online: 1,
        offline: 0,
        total: 1,
        upgradable: 0,
        items: [],
      },
      coverage: {
        lines: 84.5,
        statements: 82,
        functions: 79,
        branches: 73,
        testsTotal: 10,
        testsPassed: 10,
        testsFailed: 0,
        testsSkipped: 0,
        branch: "main",
        commitSha: "abcdef1234567",
        day: "2026-12-17",
      },
    };

    await mount({ mobile: true });

    // Fetched and rendered on a phone: the right part shows.
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-machines").textContent).toContain(
        "1/1",
      );
    });
    // The left part is desktop only: not mounted on a phone, so coverage
    // alone cannot keep an empty bar showing.
    expect(document.querySelector(".lore-project-status-bar-left")).toBeNull();
    expect(screen.queryByTestId("status-bar-coverage")).toBeNull();
    // The machines segment drops its server icon below md.
    expect(
      screen
        .getByTestId("status-bar-machines")
        .querySelector("svg")
        ?.getAttribute("class"),
    ).toContain("max-md:hidden");
  });

  it("interleaves registered right segments with core right segments by order (#Q5581)", async ({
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
      side: "right",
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
      expect(screen.getByTestId("jobs-header-button")).toBeTruthy();
      expect(screen.getByTestId("status-bar-machines")).toBeTruthy();
    });

    const rightContainer = document.querySelector(
      ".lore-project-status-bar-right",
    )!;
    const order = [
      ...rightContainer.querySelectorAll("[data-status-bar-item]"),
    ].map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual(["jobs-header-button", "status-bar-machines"]);
  });
});
