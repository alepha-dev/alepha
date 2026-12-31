import { DialogProvider } from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { I18n, currentProjectAtom, MemberFeedHub } from "@lore/core/web";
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
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import ProjectSettingsPromptJobsPage from "./ProjectSettingsPromptJobsPage.tsx";

const job = (id: number, over: Partial<HostJobResource>): HostJobResource =>
  ({
    id: `00000000-0000-4000-8000-00000000000${id}`,
    projectId: 1,
    machineId: "00000000-0000-4000-8000-0000000000aa",
    machineSlug: "desktop",
    kind: "agent",
    status: "succeeded",
    input: { profile: "read" },
    queuedAt: `2026-11-2${id}T10:00:00.000Z`,
    ...over,
  }) as HostJobResource;

// Longer than any column should grow to: the args line that set the Prompt
// column's width and pushed Tokens off the page (#Q4571).
const LONG_TITLE = "a long quest title that goes on ".repeat(8).trim();

const JOBS = [
  job(1, {
    prompt: "triage",
    status: "succeeded",
    costUsd: 0.5,
    inputTokens: 530_412,
    outputTokens: 8_150,
  }),
  job(2, {
    prompt: "triage-errors",
    status: "failed",
    machineSlug: "laptop",
    costUsd: 2.25,
    inputTokens: 1_234_000,
    outputTokens: 950,
  }),
  job(3, {
    prompt: "work-quest",
    status: "succeeded",
    args: [
      {
        name: "quest",
        type: "quest",
        value: "992",
        reference: "#Q992",
        title: LONG_TITLE,
      },
    ],
  }),
];

class FakeLinkProvider extends LinkProvider {
  /**
   * What `listProjectJobs` answers, and the promise it waits on first: a spec
   * holds the read in flight to see what the table draws meanwhile (#Q4806).
   */
  static jobs: HostJobResource[] = JOBS;
  static gate: Promise<void> = Promise.resolve();
  static calls = 0;
  /** The project's freeze (#Q4917), and every one sent. */
  static frozenAt: string | undefined;
  static freezes: boolean[] = [];
  /** Every job cancelled (#Q4916). */
  static cancelled: string[] = [];

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      listProjectJobs: async () => {
        FakeLinkProvider.calls += 1;
        await FakeLinkProvider.gate;
        return {
          items: FakeLinkProvider.jobs,
          ...(FakeLinkProvider.frozenAt
            ? { frozenAt: FakeLinkProvider.frozenAt }
            : {}),
        };
      },
      cancelJob: async (input: { params: { jobId: string } }) => {
        FakeLinkProvider.cancelled.push(input.params.jobId);
        FakeLinkProvider.jobs = FakeLinkProvider.jobs.map((it) =>
          it.id === input.params.jobId ? { ...it, status: "cancelled" } : it,
        );
        return FakeLinkProvider.jobs.find((it) => it.id === input.params.jobId);
      },
      setJobsFrozen: async (input: { body: { frozen: boolean } }) => {
        FakeLinkProvider.freezes.push(input.body.frozen);
        FakeLinkProvider.frozenAt = input.body.frozen
          ? "2026-12-10T08:00:00.000Z"
          : undefined;
        return {
          ...(FakeLinkProvider.frozenAt
            ? { frozenAt: FakeLinkProvider.frozenAt }
            : {}),
          cancelled: input.body.frozen ? 1 : 0,
        };
      },
      listPromptTitles: async () => ({
        items: [
          { name: "triage", title: "Triage feedback" },
          { name: "triage-errors", title: "Triage errors" },
          { name: "work-quest", title: "Work on quest" },
        ],
      }),
    });
  }
}

class Routes {
  jobs = $page({
    name: "projectSettingsPromptJobs",
    path: "/:projectSlug/settings/prompts/jobs",
    component: () => null,
  });
}

/**
 * Settings > Prompts > Jobs (#Q4305): Prompt, Status and Host are the
 * table's own filters, on its filter bar, and `?prompt=` opens it narrowed.
 */
describe("ProjectSettingsPromptJobsPage", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    window.history.replaceState({}, "", "/");
    FakeLinkProvider.jobs = JOBS;
    FakeLinkProvider.gate = Promise.resolve();
    FakeLinkProvider.calls = 0;
    FakeLinkProvider.frozenAt = undefined;
    FakeLinkProvider.freezes = [];
    FakeLinkProvider.cancelled = [];
    await alepha?.stop();
    alepha = undefined;
  });

  const show = async (query: Record<string, string> = {}) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      // The job lists listen to the member feed (#Q4760).
      .with(MemberFeedHub);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
    } as never);
    await alepha
      .inject(ReactRouter)
      .push("/acme/settings/prompts/jobs", { query });
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectSettingsPromptJobsPage />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const prompts = () =>
    screen.queryAllByTestId("job-prompt").map((it) => it.textContent);

  const skeletons = () =>
    document.querySelectorAll('[data-slot="skeleton"]').length;

  it("draws skeleton rows, not the empty state, until the first read settles (#Q4806)", async ({
    expect,
  }) => {
    let open = () => {};
    FakeLinkProvider.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    await show();
    await waitFor(() => expect(skeletons()).toBeGreaterThan(0));
    expect(screen.queryByText("No job has run here yet")).toBeNull();

    open();
    await waitFor(() => expect(prompts()).toHaveLength(3));
    expect(skeletons()).toBe(0);
  });

  it("draws the empty state once a first read finds no job, and a refresh keeps it (#Q4806)", async ({
    expect,
  }) => {
    FakeLinkProvider.jobs = [];
    await show();
    await waitFor(() =>
      expect(screen.getByText("No job has run here yet")).toBeTruthy(),
    );
    expect(skeletons()).toBe(0);

    // A refresh in flight (a job.changed frame, the safety poll) keeps the
    // answer it has: no skeleton over it.
    let open = () => {};
    FakeLinkProvider.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const project = alepha?.store.get(currentProjectAtom);
    void alepha
      ?.inject(MemberFeedHub)
      .refresh(["host-jobs", project?.id as number]);
    await waitFor(() => expect(FakeLinkProvider.calls).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(skeletons()).toBe(0);
    expect(screen.getByText("No job has run here yet")).toBeTruthy();
    open();
  });

  it("freezes the jobs from an icon-only toolbar button with a still, tinted frozen state and tooltip, and no banner (#Q4917, #Q4919, #Q5124)", async ({
    expect,
  }) => {
    FakeLinkProvider.jobs = [...JOBS, job(4, { status: "queued" })];
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(4));
    expect(screen.queryByTestId("jobs-frozen")).toBeNull();

    const freezeBtn = screen.getByRole("button", { name: "Freeze jobs" });
    // Icon-only toolbar button matching columns / filter / refresh.
    expect(freezeBtn.textContent?.trim()).toBe("");
    expect(
      freezeBtn.querySelector("svg")?.getAttribute("class") ?? "",
    ).not.toContain("animate-spin");

    fireEvent.click(freezeBtn);
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("1 waiting jobs are cancelled");
    const buttons = [...confirm.querySelectorAll("button")];
    fireEvent.click(buttons.find((it) => it.textContent === "Freeze jobs")!);

    await waitFor(() => expect(FakeLinkProvider.freezes).toEqual([true]));
    // No banner above the table while frozen.
    expect(screen.queryByTestId("jobs-frozen")).toBeNull();

    const unfreezeBtn = await screen.findByRole("button", {
      name: "Unfreeze jobs",
    });
    expect(unfreezeBtn.textContent?.trim()).toBe("");
    expect(unfreezeBtn.className).toContain("text-sky-500");
    // Frozen reads from its tint and tooltip: nothing on it moves.
    expect(
      unfreezeBtn.querySelector("svg")?.getAttribute("class") ?? "",
    ).not.toContain("animate-spin");

    // Hovering / focusing shows the tooltip with "Jobs frozen <time ago>".
    fireEvent.focus(unfreezeBtn);
    fireEvent.pointerMove(unfreezeBtn);
    fireEvent.mouseEnter(unfreezeBtn);
    await waitFor(() => {
      const tooltip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tooltip?.textContent).toContain("Jobs frozen");
    });

    fireEvent.click(unfreezeBtn);
    await waitFor(() =>
      expect(FakeLinkProvider.freezes).toEqual([true, false]),
    );
    expect(screen.queryByTestId("jobs-frozen")).toBeNull();
    const restored = await screen.findByRole("button", { name: "Freeze jobs" });
    expect(
      restored.querySelector("svg")?.getAttribute("class") ?? "",
    ).not.toContain("animate-spin");
  });

  it("cancels a queued or running job from its row's Actions, once confirmed, and offers nothing on an ended one (#Q4916)", async ({
    expect,
  }) => {
    const running = job(4, { prompt: "triage", status: "running" });
    const queued = job(5, { prompt: "triage", status: "queued" });
    FakeLinkProvider.jobs = [...JOBS, running, queued];
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(5));
    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeTruthy();
    const cancels = () => screen.queryAllByTestId("job-row-cancel");
    // The two in flight, not the three that ended.
    expect(cancels()).toHaveLength(2);
    const rowOf = (button: HTMLElement) => button.closest("tr");
    const statusOf = (row: Element | null | undefined) =>
      row
        ?.querySelector('[data-testid="job-status"]')
        ?.getAttribute("data-status");
    expect(
      cancels()
        .map((it) => statusOf(rowOf(it)) ?? "")
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(["queued", "running"]);

    // Dismissed: nothing is cancelled.
    fireEvent.click(cancels()[0]!);
    let confirm = await screen.findByRole("alertdialog");
    fireEvent.click(
      [...confirm.querySelectorAll("button")].find(
        (it) => it.textContent === "Keep it running",
      )!,
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(FakeLinkProvider.cancelled).toEqual([]);

    const row = rowOf(cancels()[0]!)!;
    fireEvent.click(cancels()[0]!);
    confirm = await screen.findByRole("alertdialog");
    fireEvent.click(
      [...confirm.querySelectorAll("button")].find(
        (it) => it.textContent === "Cancel the job",
      )!,
    );
    await waitFor(() => expect(FakeLinkProvider.cancelled).toHaveLength(1));
    // The page stays, and the row reads Cancelled without a reload.
    expect(window.location.pathname).toBe("/acme/settings/prompts/jobs");
    await waitFor(() => expect(statusOf(row)).toBe("cancelled"));
    expect(cancels()).toHaveLength(1);
  });

  it("draws no form of its own above the table, and lists every job", async ({
    expect,
  }) => {
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(3));
    expect(document.querySelector("form.chrome")).toBeNull();
  });

  it("opens on ?prompt= narrowed to that prompt exactly, its title on the filter", async ({
    expect,
  }) => {
    await show({ prompt: "triage" });
    await waitFor(() => expect(prompts()).toEqual(["Triage feedback"]));
    // Not `triage-errors`, which a substring match would keep.
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("combobox")
          .some((el) => el.textContent?.includes("Triage feedback")),
      ).toBe(true),
    );
  });

  /**
   * Adds a filter from the Filter menu, which opens its list, and answers its
   * trigger.
   */
  const addFilter = async (label: string) => {
    fireEvent.keyDown(screen.getByRole("button", { name: "Filter" }), {
      key: "ArrowDown",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: new RegExp(`^${label}`) }),
    );
    return await waitFor(() => {
      const trigger = screen
        .getAllByRole("combobox")
        .find(
          (el) =>
            el.tagName === "BUTTON" && el.getAttribute("aria-label") === label,
        );
      if (!trigger) throw new Error(`${label} is not on the bar yet`);
      return trigger;
    });
  };

  it("names what an empty filter lists, never a bare All (#Q4356)", async ({
    expect,
  }) => {
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(3));

    const status = await addFilter("Status");

    expect(status.textContent?.trim()).toBe("All statuses");
  });

  it("narrows to a status picked from the Filter menu", async ({ expect }) => {
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(3));

    await addFilter("Status");
    fireEvent.click(await screen.findByRole("option", { name: "failed" }));

    await waitFor(() => expect(prompts()).toEqual(["Triage errors"]));
  });

  it("searches what a row says, alone and with a filter set (#Q6604)", async ({
    expect,
  }) => {
    FakeLinkProvider.jobs = [
      ...JOBS,
      job(4, {
        prompt: "triage",
        status: "failed",
        cause: { kind: "event", event: "feedback.created" },
      }),
    ];
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(4));
    const search = screen.getByPlaceholderText("Search");
    const type = (value: string) =>
      fireEvent.change(search, { target: { value } });

    for (const [typed, titles] of [
      // The title, whatever the case, and the name behind it.
      [" TRIAGE feed ", ["Triage feedback", "Triage feedback"]],
      ["triage-errors", ["Triage errors"]],
      // The args, the cause, the host.
      ["#q992", ["Work on quest"]],
      ["feedback.created", ["Triage feedback"]],
      ["laptop", ["Triage errors"]],
      ["nothing like it", []],
    ] as Array<[string, string[]]>) {
      type(typed);
      await waitFor(() => expect(prompts()).toEqual(titles));
    }

    type("triage");
    await waitFor(() => expect(prompts()).toHaveLength(3));
    await addFilter("Status");
    fireEvent.click(await screen.findByRole("option", { name: "failed" }));
    await waitFor(() =>
      expect(prompts().sort((x, y) => x!.localeCompare(y!))).toEqual([
        "Triage errors",
        "Triage feedback",
      ]),
    );
  });

  it("shows each job's tokens compactly, blank when Bay sent none, and sorts by input (#Q4502)", async ({
    expect,
  }) => {
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(3));
    const tokens = () =>
      screen.getAllByTestId("job-tokens").map((it) => it.textContent);
    expect(tokens()).toEqual(
      expect.arrayContaining(["530k / 8.2k", "1.2M / 950", ""]),
    );

    const header = screen.getByRole("columnheader", { name: /Tokens/ });
    fireEvent.click(header.querySelector("button") ?? header);
    await waitFor(() =>
      expect(tokens().filter(Boolean)).toEqual(["530k / 8.2k", "1.2M / 950"]),
    );
  });

  it("hides the cost by default, an estimate at API prices (#Q4502)", async ({
    expect,
  }) => {
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(3));
    expect(screen.queryAllByTestId("job-cost")).toHaveLength(0);
    expect(screen.queryByRole("columnheader", { name: /Cost/ })).toBeNull();
  });

  it("ellipsises a long args line in a Prompt column that takes the width left, its whole text in the title (#Q4571)", async ({
    expect,
  }) => {
    await show();
    await waitFor(() => expect(prompts()).toHaveLength(3));
    const long = screen
      .getAllByTestId("job-args")
      .find((it) => it.textContent?.includes("#Q992")) as HTMLElement;
    expect(long).toBeDefined();
    expect(long.className).toContain("truncate");
    expect(long.getAttribute("title")).toBe(long.textContent);
    // `max-w-0` on the cell and its header: the column fills what the
    // others leave instead of sizing itself on its longest line.
    const header = screen.getByRole("columnheader", { name: /Prompt/ });
    expect(header.className).toContain("max-w-0");
    expect(long.closest("td")?.className).toContain("max-w-0");
  });
});
