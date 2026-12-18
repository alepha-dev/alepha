import type { HostJobResource, PullRequestState } from "@lore/core/schemas";
import { I18n } from "@lore/core/web";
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
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import ProjectJobPullRequests from "./ProjectJobPullRequests.tsx";

/**
 * Answers `getJob` with the job as given. Substitution, not `vi.mock`.
 */
class JobLinkProvider extends LinkProvider {
  public static job: HostJobResource;
  /**
   * Each Land the PR call, and what it answers: a refusal throws.
   */
  public static landed: unknown[] = [];
  public static fixed: unknown[] = [];
  public static refusal?: string;
  override client(): any {
    return new Proxy(
      {},
      {
        get: (_target, name) =>
          Object.assign(
            name === "landJobPullRequest"
              ? async (input: unknown) => {
                  if (JobLinkProvider.refusal) {
                    throw new Error(JobLinkProvider.refusal);
                  }
                  JobLinkProvider.landed.push(input);
                  return { jobId: "5c1d1e0f-9d8a-4f5e-9a51-4b1f0c330a13" };
                }
              : name === "fixProjectPullRequest"
                ? async (input: {
                    params: { projectId: number; number: number };
                  }) => {
                    if (JobLinkProvider.refusal) {
                      throw new Error(JobLinkProvider.refusal);
                    }
                    JobLinkProvider.fixed.push(input);
                    const jobId = "6d2e2f10-9d8a-4f5e-9a51-4b1f0c330a99";
                    JobLinkProvider.job = {
                      ...JobLinkProvider.job,
                      fixing: [{ number: input.params.number, jobId }],
                    };
                    return { jobId };
                  }
                : async () => JobLinkProvider.job,
            { can: () => true },
          ),
      },
    );
  }
}

const pr = (over: Partial<PullRequestState> = {}): PullRequestState => ({
  url: "https://github.com/acme/web/pull/118",
  number: 118,
  title: "Fix the login redirect",
  state: "open",
  checks: "failing",
  review: "approved",
  headRef: "lore/q5",
  baseRef: "main",
  failingChecks: [
    { id: 1, name: "test", url: "https://github.com/acme/web/actions/runs/1" },
  ],
  mergeableState: "behind",
  ...over,
});

const job = (
  pullRequests: PullRequestState[],
  over: Partial<HostJobResource> = {},
): HostJobResource =>
  ({
    id: "4b1f0c33-9d8a-4f5e-9a51-5c1d1e0f0a11",
    projectId: 1,
    machineId: "4b1f0c33-9d8a-4f5e-9a51-5c1d1e0f0a12",
    kind: "agent",
    status: "succeeded",
    input: { source: { mode: "write", branch: "lore/q5" } },
    queuedAt: "2026-11-28T10:00:00.000Z",
    pullRequests,
    ...over,
  }) as unknown as HostJobResource;

/**
 * The job page's pull request section (#Q4369): state, checks by name,
 * review, behind or in conflict, and a pull request shared by a quest's jobs.
 */
describe("ProjectJobPullRequests", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });
  let alepha: Alepha | undefined;
  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (
    resource: HostJobResource,
    land?: number,
    polled?: HostJobResource,
  ) => {
    JobLinkProvider.job = polled ?? resource;
    JobLinkProvider.landed = [];
    JobLinkProvider.fixed = [];
    JobLinkProvider.refusal = undefined;
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: JobLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <ProjectJobPullRequests
          job={resource}
          projectSlug="acme"
          {...(land ? { land } : {})}
        />
      </AlephaContext.Provider>,
    );
  };

  it("shows an open pull request with its failing checks by name, its review and that it is behind", async ({
    expect,
  }) => {
    await show(job([pr()]));
    const section = screen.getByTestId("job-pull-requests");
    expect(section.textContent).toContain("#118 Fix the login redirect");
    expect(section.textContent).toContain("lore/q5 → main");
    expect(screen.getByTestId("job-pull-request-state").textContent).toBe(
      "Open",
    );
    expect(section.textContent).toContain("Checks failing");
    expect(section.textContent).toContain("Approved");
    expect(section.textContent).toContain("Behind its base");
    const failing = screen.getByTestId("job-pull-request-failing");
    expect(failing.querySelector("a")?.getAttribute("href")).toBe(
      "https://github.com/acme/web/actions/runs/1",
    );
    // A lore/q<n> branch is every write job's of the quest.
    expect(section.textContent).toContain("Shared by every job of the quest");
  });

  it("keeps the number whole beside a long title, with the full title on hover, and names each failing check once (#Q4695)", async ({
    expect,
  }) => {
    const title =
      "Supprimer the cancellation fee tiers, and name the epic once (#E137) in every message the shop sends";
    await show(
      job([
        pr({
          number: 72,
          title,
          failingChecks: [
            { id: 1, name: "test", url: "https://github.com/acme/web/runs/1" },
            { id: 2, name: "gate", url: "https://github.com/acme/web/runs/2" },
            { id: 3, name: "test", url: "https://github.com/acme/web/runs/3" },
            { id: 4, name: "gate", url: "https://github.com/acme/web/runs/4" },
          ],
        }),
      ]),
    );
    const link = screen.getByTestId("job-pull-request-title");
    expect(link.getAttribute("title")).toBe(`#72 ${title}`);
    const [number, text] = Array.from(link.querySelectorAll("span"));
    expect(number?.textContent).toBe("#72");
    expect(number?.className).toContain("shrink-0");
    // The title truncates in its own block, so the ellipsis lands on its
    // right and never clips the number.
    expect(text?.textContent).toBe(title);
    expect(text?.className).toContain("truncate");
    expect(text?.className).toContain("min-w-0");

    const failing = screen.getByTestId("job-pull-request-failing");
    expect(failing.textContent).toBe("Failing: test, gate");
    expect(
      Array.from(failing.querySelectorAll("a")).map((it) =>
        it.getAttribute("href"),
      ),
    ).toEqual([
      "https://github.com/acme/web/runs/3",
      "https://github.com/acme/web/runs/4",
    ]);
  });

  it("shows a merged one without its checks or conflict", async ({
    expect,
  }) => {
    await show(job([pr({ state: "merged", checks: "passing" })]));
    expect(screen.getByTestId("job-pull-request-state").textContent).toBe(
      "Merged",
    );
    expect(screen.queryByTestId("job-pull-request-failing")).toBeNull();
    expect(screen.getByTestId("job-pull-requests").textContent).not.toContain(
      "Behind its base",
    );
  });

  it("shows nothing for a job with no pull request", async ({ expect }) => {
    await show(job([]));
    expect(screen.queryByTestId("job-pull-requests")).toBeNull();
  });

  it("offers Land the PR on an open pull request once the job ended, and starts the follow-up with the member's note (#Q4696)", async ({
    expect,
  }) => {
    await show(job([pr()]));
    fireEvent.click(screen.getByTestId("job-pull-request-land"));
    const dialog = await screen.findByTestId("job-land-dialog");
    expect(dialog.textContent).toContain("Land pull request #118");
    fireEvent.change(screen.getByTestId("job-land-note"), {
      target: { value: "ignore test, it is red on main too" },
    });
    fireEvent.click(screen.getByTestId("job-land-start"));
    await waitFor(() => expect(JobLinkProvider.landed).toHaveLength(1));
    expect(JobLinkProvider.landed[0]).toEqual({
      params: { jobId: "4b1f0c33-9d8a-4f5e-9a51-5c1d1e0f0a11", number: 118 },
      body: { note: "ignore test, it is red on main too" },
    });
    await waitFor(() =>
      expect(screen.queryByTestId("job-land-dialog")).toBeNull(),
    );
  });

  it("opens the dialog with the page for Needs you's link, and says a refusal in it", async ({
    expect,
  }) => {
    await show(job([pr()]), 118);
    await screen.findByTestId("job-land-dialog");
    JobLinkProvider.refusal =
      "This project has no Agent host: make one of its hosts an Agent host first";
    fireEvent.click(screen.getByTestId("job-land-start"));
    const refusal = await screen.findByTestId("job-land-refusal");
    expect(refusal.textContent).toContain("no Agent host");
    expect(screen.getByTestId("job-land-dialog")).toBeTruthy();
  });

  it("links to the follow-up at work instead, and offers nothing while the job runs or once it merged", async ({
    expect,
  }) => {
    // Needs you's `?land=118`, reloaded once a follow-up started: the row's
    // link, not the dialog.
    await show(
      job([pr()], {
        landing: [
          { number: 118, jobId: "5c1d1e0f-9d8a-4f5e-9a51-4b1f0c330a13" },
        ],
      }),
      118,
    );
    expect(screen.queryByTestId("job-land-dialog")).toBeNull();
    expect(screen.queryByTestId("job-pull-request-land")).toBeNull();
    expect(
      screen
        .getByTestId("job-pull-request-landing")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/acme/jobs/5c1d1e0f-9d8a-4f5e-9a51-4b1f0c330a13");
    cleanup();
    await alepha?.stop();

    await show(job([pr()], { status: "running" }), 118);
    expect(screen.queryByTestId("job-pull-request-land")).toBeNull();
    expect(screen.queryByTestId("job-land-dialog")).toBeNull();
    cleanup();
    await alepha?.stop();

    await show(job([pr({ state: "merged", checks: "passing" })]));
    expect(screen.queryByTestId("job-pull-request-land")).toBeNull();
  });

  it("offers Fix PR alongside Land the PR on failing, dirty, or skipped PRs and links active fix-pr jobs (#Q5545)", async ({
    expect,
  }) => {
    // Failing PR shows both Land the PR and Fix PR, and clicking Fix PR starts the job.
    await show(job([pr({ checks: "failing", skipped: true })]));
    expect(screen.getByTestId("job-pull-requests").textContent).toContain(
      "Skipped by lander",
    );
    expect(screen.getByTestId("job-pull-request-land")).toBeTruthy();
    fireEvent.click(screen.getByTestId("job-pull-request-fix"));
    await waitFor(() => expect(JobLinkProvider.fixed).toHaveLength(1));
    expect(JobLinkProvider.fixed[0]).toEqual({
      params: { projectId: 1, number: 118 },
    });
    const fixing = await screen.findByTestId("job-pull-request-fixing");
    expect(fixing.querySelector("a")?.getAttribute("href")).toBe(
      "/acme/jobs/6d2e2f10-9d8a-4f5e-9a51-4b1f0c330a99",
    );
    cleanup();
    await alepha?.stop();

    // Active fixing job from the server links directly instead of buttons,
    // and suppresses `?land=` dialog opening while fix-pr runs.
    await show(
      job([pr({ checks: "passing", mergeableState: "dirty" })], {
        fixing: [
          { number: 118, jobId: "7e3f3021-9d8a-4f5e-9a51-4b1f0c330a88" },
        ],
      }),
      118,
    );
    expect(screen.queryByTestId("job-land-dialog")).toBeNull();
    expect(screen.queryByTestId("job-pull-request-fix")).toBeNull();
    expect(screen.queryByTestId("job-pull-request-land")).toBeNull();
    expect(
      screen
        .getByTestId("job-pull-request-fixing")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/acme/jobs/7e3f3021-9d8a-4f5e-9a51-4b1f0c330a88");
    cleanup();
    await alepha?.stop();

    // Non-default-base PR does not offer Fix PR.
    await show(
      job([pr({ checks: "failing", baseRef: "release/1.x" })], {
        defaultBranch: "main",
      }),
    );
    expect(screen.queryByTestId("job-pull-request-fix")).toBeNull();
    cleanup();
    await alepha?.stop();

    // Clean passing non-skipped PR offers Land the PR only (no Fix PR).
    await show(
      job([
        pr({ checks: "passing", mergeableState: "clean", failingChecks: [] }),
      ]),
    );
    expect(screen.getByTestId("job-pull-request-land")).toBeTruthy();
    expect(screen.queryByTestId("job-pull-request-fix")).toBeNull();
    cleanup();
    await alepha?.stop();

    // Workflow-modifying failing PR allows Fix PR when the installation grants
    // workflows: write (workflowsBlocked absent), and disables Fix PR with an
    // explanation when the installation lacks it (workflowsBlocked: true).
    await show(job([pr({ checks: "failing", workflows: true })]));
    const enabledWorkflowFix = screen.getByTestId(
      "job-pull-request-fix",
    ) as HTMLButtonElement;
    expect(enabledWorkflowFix.disabled).toBe(false);
    cleanup();
    await alepha?.stop();

    await show(
      job([pr({ checks: "failing", workflows: true })], {
        workflowsBlocked: true,
      }),
    );
    const disabledFix = screen.getByTestId(
      "job-pull-request-fix",
    ) as HTMLButtonElement;
    expect(disabledFix.disabled).toBe(true);
    expect(disabledFix.getAttribute("aria-label")).toContain(
      ".github/workflows/",
    );
    cleanup();
    await alepha?.stop();

    // Polled getJob updates workflowsBlocked both ways (#Q5570):
    // 1. Initial prop had workflowsBlocked=undefined, poll reports true -> disables.
    await show(
      job([pr({ checks: "failing" })]),
      undefined,
      job([pr({ checks: "failing", workflows: true })], {
        workflowsBlocked: true,
      }),
    );
    await waitFor(() => {
      expect(
        (screen.getByTestId("job-pull-request-fix") as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    });
    cleanup();
    await alepha?.stop();

    // 2. Initial prop had workflowsBlocked=true, poll clears it -> enables.
    await show(
      job([pr({ checks: "failing", workflows: true })], {
        workflowsBlocked: true,
      }),
      undefined,
      job([pr({ checks: "failing", workflows: true })]),
    );
    await waitFor(() => {
      expect(
        (screen.getByTestId("job-pull-request-fix") as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });
  });
});
