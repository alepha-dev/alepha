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
  landedNumbers: [] as number[],
  fixedNumbers: [] as number[],
  landNowCalls: 0,
};

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getProjectStatusBar: async () => apiState.payload,
      landProjectPullRequest: async (input: {
        params: { projectId: number; number: number };
      }) => {
        apiState.landedNumbers.push(input.params.number);
        return {
          outcome: "started",
          jobId: "00000000-0000-0000-0000-000000000001",
        };
      },
      fixProjectPullRequest: async (input: {
        params: { projectId: number; number: number };
      }) => {
        apiState.fixedNumbers.push(input.params.number);
        return {
          jobId: "00000000-0000-0000-0000-000000000003",
        };
      },
      landNow: async () => {
        apiState.landNowCalls++;
        return {
          outcome: "started",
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
    apiState.landedNumbers = [];
    apiState.fixedNumbers = [];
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

  it("renders PRs (with Land actions), agent quota, machines, coverage, and registered segments", async ({
    expect,
  }) => {
    apiState.payload = {
      pullRequests: {
        source: "github",
        repository: "acme/app",
        repositoryUrl: "https://github.com/acme/app",
        openCount: 2,
        draftCount: 0,
        total: 2,
        failingCount: 1,
        readyCount: 1,
        canLand: true,
        landingBusy: false,
        items: [
          {
            number: 42,
            title: "Ship feature",
            url: "https://github.com/acme/app/pull/42",
            state: "open",
            checks: "passing",
            review: "approved",
            headRef: "feat/ship",
            baseRef: "main",
            authorLogin: "alex",
            canLand: true,
          },
          {
            number: 41,
            title: "Fix lint",
            url: "https://github.com/acme/app/pull/41",
            state: "open",
            checks: "failing",
            review: "none",
            headRef: "fix/lint",
            baseRef: "main",
            authorLogin: "sam",
            canLand: true,
          },
        ],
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
      expect(screen.getByTestId("status-bar-prs").textContent).toContain(
        "2 PRs",
      );
    });
    expect(screen.getByTestId("status-bar-prs").textContent).toContain(
      "1 failing",
    );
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

    // Open PR popover and click Land on PR #42.
    fireEvent.click(screen.getByTestId("status-bar-prs"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs-popover")).toBeTruthy();
    });
    expect(
      screen
        .getByTestId("status-bar-prs-popover")
        .querySelector('[data-slot="popover-arrow"]'),
    ).toBeTruthy();
    expect(screen.getByTestId("status-bar-prs-land-now")).toBeTruthy();
    fireEvent.click(screen.getByTestId("status-bar-pr-land-42"));
    await waitFor(() => {
      expect(apiState.landedNumbers).toEqual([42]);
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

  it("hides Land controls when canLand is false", async ({ expect }) => {
    apiState.payload = {
      pullRequests: {
        source: "github",
        repository: "acme/app",
        openCount: 1,
        draftCount: 0,
        total: 1,
        failingCount: 0,
        readyCount: 0,
        canLand: false,
        landingBusy: false,
        items: [
          {
            number: 9,
            title: "Docs update",
            url: "https://github.com/acme/app/pull/9",
            state: "open",
            checks: "passing",
            review: "none",
            headRef: "docs",
            baseRef: "main",
            canLand: false,
          },
        ],
      },
    };

    await mount();

    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("status-bar-prs"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs-popover")).toBeTruthy();
    });
    expect(screen.queryByTestId("status-bar-prs-land-now")).toBeNull();
    expect(screen.queryByTestId("status-bar-pr-land-9")).toBeNull();
  });

  it("renders Fix PR action, active-job link, and disabled reasons in the PR popover (#Q5545)", async ({
    expect,
  }) => {
    const activeJobId = "00000000-0000-0000-0000-000000000099";
    apiState.payload = {
      pullRequests: {
        source: "github",
        repository: "acme/app",
        openCount: 4,
        draftCount: 0,
        total: 4,
        failingCount: 3,
        readyCount: 0,
        canLand: true,
        landingBusy: false,
        items: [
          {
            number: 51,
            title: "Conflicting skipped PR",
            url: "https://github.com/acme/app/pull/51",
            state: "open",
            checks: "failing",
            review: "none",
            headRef: "lore/q51",
            baseRef: "main",
            mergeableState: "dirty",
            skipped: true,
            canLand: true,
            canFix: true,
          },
          {
            number: 52,
            title: "Active fix-pr job",
            url: "https://github.com/acme/app/pull/52",
            state: "open",
            checks: "failing",
            review: "none",
            headRef: "lore/q52",
            baseRef: "main",
            canLand: true,
            fixJobId: activeJobId,
          },
          {
            number: 53,
            title: "Workflow change",
            url: "https://github.com/acme/app/pull/53",
            state: "open",
            checks: "failing",
            review: "none",
            headRef: "feat/ci",
            baseRef: "main",
            workflows: true,
            canLand: false,
            fixDisabledReason: "workflows",
          },
          {
            number: 54,
            title: "External fork PR",
            url: "https://github.com/acme/app/pull/54",
            state: "open",
            checks: "passing",
            review: "none",
            headRef: "bob:fix",
            baseRef: "main",
            mergeableState: "dirty",
            canLand: false,
            fixDisabledReason: "fork",
          },
        ],
      },
    };

    await mount();

    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("status-bar-prs"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs-popover")).toBeTruthy();
    });

    // PR #51 shows Skipped badge and enabled Fix PR button.
    expect(screen.getByTestId("status-bar-pr-51").textContent).toContain(
      "Skipped by lander",
    );
    fireEvent.click(screen.getByTestId("status-bar-pr-fix-51"));
    await waitFor(() => {
      expect(apiState.fixedNumbers).toEqual([51]);
    });

    // PR #52 shows running-job link to the active fix-pr job and hides Fix/Land.
    const fixingLink = screen.getByTestId("status-bar-pr-fixing-52");
    expect(fixingLink.getAttribute("href")).toBe(`/acme/jobs/${activeJobId}`);
    expect(screen.queryByTestId("status-bar-pr-fix-52")).toBeNull();
    expect(screen.queryByTestId("status-bar-pr-land-52")).toBeNull();

    // PR #53 and #54 show disabled Fix PR buttons with clear explanations.
    const wfBtn = screen.getByTestId(
      "status-bar-pr-fix-53",
    ) as HTMLButtonElement;
    expect(wfBtn.disabled).toBe(true);
    expect(wfBtn.getAttribute("aria-label")).toContain(".github/workflows/");

    const forkBtn = screen.getByTestId(
      "status-bar-pr-fix-54",
    ) as HTMLButtonElement;
    expect(forkBtn.disabled).toBe(true);
    expect(forkBtn.getAttribute("aria-label")).toContain("fork");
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
      pullRequests: {
        source: "github",
        repository: "acme/app",
        openCount: 1,
        draftCount: 0,
        total: 1,
        failingCount: 0,
        readyCount: 1,
        canLand: false,
        landingBusy: false,
        items: [],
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
      expect(screen.getByTestId("status-bar-prs")).toBeTruthy();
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
      "status-bar-prs",
      "jobs-header-button",
      "status-bar-machines",
    ]);
  });

  it("navigates in-app without target=_blank and closes popover for Lore PRs (#Q5689)", async ({
    expect,
  }) => {
    apiState.payload = {
      pullRequests: {
        source: "lore",
        repository: "acme/acme",
        repositoryUrl: "https://lore.alepha.app/acme/code",
        openCount: 1,
        draftCount: 0,
        total: 1,
        failingCount: 0,
        readyCount: 1,
        canLand: true,
        landingBusy: true,
        landingPrNumber: 99,
        landingPrUrl: "https://lore.alepha.app/acme/code/pulls/99",
        items: [
          {
            number: 12,
            title: "In-app PR link",
            url: "https://lore.alepha.app/acme/code/pulls/12",
            state: "open",
            checks: "passing",
            review: "none",
            headRef: "feat/in-app",
            baseRef: "main",
            canLand: true,
          },
        ],
      },
    };

    await mount();

    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("status-bar-prs"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs-popover")).toBeTruthy();
    });

    const landingLink = screen.getByTestId(
      "status-bar-prs-landing-link",
    ) as HTMLAnchorElement;
    expect(landingLink.getAttribute("href")).toBe("/acme/code/pulls/99");
    expect(landingLink.getAttribute("target")).toBeNull();

    const itemRow = screen.getByTestId("status-bar-pr-12");
    const itemLink = itemRow.querySelector("a") as HTMLAnchorElement;
    expect(itemLink.getAttribute("href")).toBe("/acme/code/pulls/12");
    expect(itemLink.getAttribute("target")).toBeNull();

    const allLink = screen.getByTestId(
      "status-bar-prs-all",
    ) as HTMLAnchorElement;
    expect(allLink.getAttribute("href")).toBe("/acme/code/pulls");
    expect(allLink.getAttribute("target")).toBeNull();

    // Clicking an in-app Lore PR link closes the popover.
    fireEvent.click(itemLink);
    await waitFor(() => {
      expect(screen.queryByTestId("status-bar-prs-popover")).toBeNull();
    });
  });

  it("keeps target=_blank and external URLs for GitHub and GitLab PRs (#Q5689)", async ({
    expect,
  }) => {
    apiState.payload = {
      pullRequests: {
        source: "gitlab",
        repository: "acme/app",
        repositoryUrl: "https://gitlab.com/acme/app",
        openCount: 1,
        draftCount: 0,
        total: 1,
        failingCount: 0,
        readyCount: 1,
        canLand: true,
        landingBusy: true,
        landingPrNumber: 77,
        landingPrUrl: "https://gitlab.com/acme/app/-/merge_requests/77",
        items: [
          {
            number: 5,
            title: "External MR link",
            url: "https://gitlab.com/acme/app/-/merge_requests/5",
            state: "open",
            checks: "passing",
            review: "none",
            headRef: "feat/external",
            baseRef: "main",
            canLand: true,
          },
        ],
      },
    };

    await mount();

    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("status-bar-prs"));
    await waitFor(() => {
      expect(screen.getByTestId("status-bar-prs-popover")).toBeTruthy();
    });

    const landingLink = screen.getByTestId(
      "status-bar-prs-landing-link",
    ) as HTMLAnchorElement;
    expect(landingLink.getAttribute("href")).toBe(
      "https://gitlab.com/acme/app/-/merge_requests/77",
    );
    expect(landingLink.getAttribute("target")).toBe("_blank");
    expect(landingLink.getAttribute("rel")).toBe("noopener noreferrer");

    const itemRow = screen.getByTestId("status-bar-pr-5");
    const itemLink = itemRow.querySelector("a") as HTMLAnchorElement;
    expect(itemLink.getAttribute("href")).toBe(
      "https://gitlab.com/acme/app/-/merge_requests/5",
    );
    expect(itemLink.getAttribute("target")).toBe("_blank");
    expect(itemLink.getAttribute("rel")).toBe("noopener noreferrer");

    const allLink = screen.getByTestId(
      "status-bar-prs-all",
    ) as HTMLAnchorElement;
    expect(allLink.getAttribute("href")).toBe(
      "https://gitlab.com/acme/app/-/merge_requests",
    );
    expect(allLink.getAttribute("target")).toBe("_blank");
    expect(allLink.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
