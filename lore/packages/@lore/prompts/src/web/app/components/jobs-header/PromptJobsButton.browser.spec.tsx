import { DialogProvider } from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import { I18n, currentProjectAtom, MemberFeedHub } from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import {
  jobsAnnouncementAtom,
  jobsStartedHereAtom,
} from "./jobsHeaderAtoms.ts";
import PromptJobsButton from "./PromptJobsButton.tsx";

/**
 * The paused clock of the running spec: a job's times are read against it.
 */
const clock = { now: 0 };
const ago = (seconds: number) =>
  new Date(clock.now - seconds * 1000).toISOString();

const job = (id: number, over: Partial<HostJobResource>): HostJobResource =>
  ({
    id: `00000000-0000-4000-8000-00000000000${id}`,
    projectId: 1,
    machineId: "00000000-0000-4000-8000-0000000000aa",
    machineSlug: "desktop",
    kind: "agent",
    status: "queued",
    input: { agent: "claude" },
    queuedAt: ago(60),
    ...over,
  }) as HostJobResource;

const STEPS: NonNullable<HostJobResource["steps"]> = {
  unit: "quest",
  total: 3,
  done: 1,
  quests: [
    {
      shortId: 11,
      title: "First",
      acceptedAt: "2026-11-26T10:00:10.000Z",
      completedAt: "2026-11-26T10:20:00.000Z",
      objectives: { total: 2, done: 2, waived: 0 },
    },
    {
      shortId: 12,
      title: "Second",
      acceptedAt: "2026-11-26T10:00:10.000Z",
      objectives: { total: 4, done: 1, waived: 0 },
    },
    {
      shortId: 13,
      title: "Third",
      acceptedAt: "2026-11-26T10:00:10.000Z",
      objectives: { total: 1, done: 0, waived: 0 },
    },
  ],
  pending: [],
  current: 12,
  stepTimes: ["2026-11-26T10:20:00.000Z"],
};

const world = {
  jobs: (): HostJobResource[] => [],
  frozenAt: undefined as string | undefined,
  freezes: [] as boolean[],
  tail: "",
  // What the button asked the jobs list, and whether it read the whole
  // prompt list (#Q4817).
  asked: [] as unknown[],
  wholePrompts: 0,
  // The status bar's `landing` (#Q5846), and the Land now calls.
  landing: undefined as unknown,
  landNowCalls: 0,
  // The member's pings (#Q5897), and what the dialog saved.
  pings: [] as unknown[],
  saved: [] as unknown[],
  // What the reads of the pings and of the channels wait for.
  pingsReady: undefined as Promise<void> | undefined,
  channelsReady: undefined as Promise<void> | undefined,
};

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      getProjectStatusBar: async () =>
        world.landing ? { landing: world.landing } : {},
      landNow: async () => {
        world.landNowCalls += 1;
        return {
          outcome: "landing",
          jobId: "00000000-0000-4000-8000-000000000009",
        };
      },
      listProjectJobs: async (args: { query?: unknown }) => {
        world.asked.push(args.query);
        return {
          items: world.jobs(),
          ...(world.frozenAt ? { frozenAt: world.frozenAt } : {}),
        };
      },
      setJobsFrozen: async (args: { body: { frozen: boolean } }) => {
        world.freezes.push(args.body.frozen);
        world.frozenAt = args.body.frozen ? ago(0) : undefined;
        const cancelled = args.body.frozen
          ? world.jobs().filter((it) => it.status === "queued").length
          : 0;
        return {
          ...(world.frozenAt ? { frozenAt: world.frozenAt } : {}),
          cancelled,
        };
      },
      listJobPings: async () => {
        await world.pingsReady;
        return { items: world.pings };
      },
      setJobPing: async (args: unknown) => {
        world.saved.push(args);
        return { items: world.pings };
      },
      listProjectChannels: async () => {
        await world.channelsReady;
        return {
          items: [
            { id: "inapp", kind: "inapp", name: "Inbox", builtIn: true },
            { id: "chat-1", kind: "chat", name: "#builds", builtIn: false },
          ],
        };
      },
      listPrompts: async () => {
        world.wholePrompts += 1;
        return { items: [], pages: [] };
      },
      listPromptTitles: async () => ({
        items: [
          { name: "triage", title: "Triage feedback" },
          { name: "work-quest", title: "Work on quest" },
        ],
      }),
      getJobLog: async () => ({
        stdout: world.tail,
        stderr: "",
        next: { stdout: world.tail.length, stderr: 0 },
        start: 0,
        live: true,
      }),
    });
  }
}

class Routes {
  job = $page({
    name: "projectJob",
    path: "/:projectSlug/jobs/:jobId",
    component: () => null,
  });
  session = $page({
    name: "projectAgentConversation",
    path: "/:projectSlug/agents/:conversationId",
    component: () => null,
  });
}

/**
 * The header's jobs button (#Q4514): the project's agent jobs in flight, a
 * ring while one runs, their count, its list, and what it says when a job
 * this tab started is queued or ends.
 */
describe("PromptJobsButton", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    world.jobs = () => [];
    world.frozenAt = undefined;
    world.freezes = [];
    world.tail = "";
    world.asked = [];
    world.wholePrompts = 0;
    world.landing = undefined;
    world.landNowCalls = 0;
    world.pings = [];
    world.saved = [];
    world.pingsReady = undefined;
    world.channelsReady = undefined;
  });

  const show = async (
    capabilities: unknown[] = [
      { key: "prompts", options: {}, enabledAt: "2026-11-01T00:00:00.000Z" },
    ],
    startedHere: string[] = [],
    permissions: string[] = ["machine:read"],
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      // The job lists listen to the member feed (#Q4760).
      .with(MemberFeedHub)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    alepha.inject(Routes);
    await alepha.start();
    clock.now = alepha.inject(DateTimeProvider).pause().valueOf();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(jobsStartedHereAtom, startedHere);
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
      capabilities,
      permissions,
    } as never);
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <PromptJobsButton />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  it("is the icon alone with no job in flight, and its popover says nothing is listed (#Q4570)", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, {
        status: "succeeded",
        queuedAt: ago(7200),
        endedAt: ago(7000),
        prompt: "triage",
      }),
    ];
    await show();
    const button = await screen.findByTestId("jobs-header-button");
    expect(button.hasAttribute("data-status-bar-item")).toBe(true);
    await waitFor(() =>
      expect(button.getAttribute("data-in-flight")).toBe("0"),
    );
    expect(screen.getByTestId("jobs-header-count").textContent).toBe("0 jobs");
    expect(screen.queryByTestId("jobs-header-ring")).toBeNull();
    fireEvent.click(button);
    const popover = await screen.findByTestId("jobs-header-popover");
    expect(popover.textContent).toContain("None in flight");
    expect(within(popover).queryAllByTestId("jobs-header-row")).toHaveLength(0);
    // A line between the header and the link, not two borders against
    // each other (#Q4570).
    const empty = within(popover).getByTestId("jobs-header-empty");
    expect(empty.textContent).toBe(
      "No agent job running, and none ended in the last 15 minutes.",
    );
    // Drawn like the dashboard's empty Running jobs tile: the Coffee icon
    // above the line (#Q4660).
    const icon = within(empty).getByTestId("jobs-header-empty-icon");
    expect(icon.getAttribute("class")).toContain("lucide-coffee");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.getAttribute("class")).toContain(
      "text-muted-foreground/60 size-5",
    );
    expect(empty.firstElementChild).toBe(icon);
  });

  it("counts a queued and a running job, rings while one runs, and lists them with the one that just ended", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, { status: "queued", prompt: "triage", queuedAt: ago(10) }),
      job(2, {
        status: "running",
        prompt: "work-quest",
        queuedAt: ago(300),
        startedAt: ago(252),
        args: [
          {
            name: "quest",
            type: "quest",
            value: "12",
            reference: "#Q12",
            title: "Fix the cart",
          },
        ],
      }),
      job(3, {
        status: "failed",
        prompt: "triage",
        queuedAt: ago(900),
        endedAt: ago(600),
      }),
    ];
    world.tail = `${JSON.stringify({
      type: "assistant",
      message: {
        content: [{ type: "text", text: "Switching to the order total." }],
      },
    })}\n`;
    await show();

    expect((await screen.findByTestId("jobs-header-count")).textContent).toBe(
      "2 jobs",
    );
    expect(screen.getByTestId("jobs-header-ring")).toBeTruthy();
    // On a phone, the icon and the number (#Q5842): CSS picks one of two.
    const compact = screen.getByTestId("jobs-header-count-compact");
    expect(compact.textContent).toBe("2");
    expect(compact.className).toContain("md:hidden");
    expect(screen.getByTestId("jobs-header-count").className).toContain(
      "max-md:hidden",
    );

    fireEvent.click(screen.getByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    expect(popover.textContent).toContain("1 running · 1 queued");
    const rows = await within(popover).findAllByTestId("jobs-header-row");
    expect(rows.map((it) => it.getAttribute("data-status"))).toEqual([
      "queued",
      "running",
      "failed",
    ]);
    expect(within(popover).queryByTestId("jobs-header-empty")).toBeNull();
    expect(rows[1]!.textContent).toContain("Work on quest #Q12 Fix the cart");
    expect(rows[1]!.textContent).toContain("04:12");
    expect(rows[2]!.textContent).toContain("failed");
    await waitFor(() =>
      expect(
        within(rows[1]!).getByTestId("jobs-header-last-line").textContent,
      ).toBe("Switching to the order total."),
    );
  });

  it("links each row to the job's page and closes the list as it opens it (#Q5814)", async ({
    expect,
  }) => {
    const room = "00000000-0000-4000-8000-0000000000e1";
    world.jobs = () => [
      job(1, {
        status: "running",
        prompt: "work-quest",
        startedAt: ago(30),
        sessionRoomId: room,
      }),
      job(2, { status: "queued", prompt: "triage" }),
    ];
    await show();

    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    const rows = await within(popover).findAllByTestId("jobs-header-row");
    // Real links: a middle or Ctrl/Cmd click opens a new tab.
    expect(rows.map((row) => row.tagName)).toEqual(["A", "A"]);
    expect(rows.map((row) => row.getAttribute("href"))).toEqual([
      `/acme/agents/${room}`,
      "/acme/jobs/00000000-0000-4000-8000-000000000002",
    ]);

    fireEvent.click(rows[0]!);
    const router = alepha!.inject(ReactRouter);
    await waitFor(() =>
      expect(router.state.url.pathname).toBe(`/acme/agents/${room}`),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("jobs-header-popover")).toBeNull(),
    );
    expect(screen.queryByTestId("job-panel")).toBeNull();
  });

  it("offers Notify me when it's done on a job in flight only, by a right click and by a bell of its own (#Q5897)", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, { status: "running", prompt: "triage", startedAt: ago(30) }),
      job(2, { status: "queued", prompt: "triage" }),
      job(3, {
        status: "succeeded",
        prompt: "triage",
        queuedAt: ago(300),
        endedAt: ago(60),
      }),
    ];
    await show();
    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    const rows = await within(popover).findAllByTestId("jobs-header-row");
    expect(rows).toHaveLength(3);
    // A button beside the link, never inside it: a keyboard and a finger
    // reach it, and it opens no page.
    const bells = within(popover).getAllByTestId("jobs-header-notify");
    expect(bells).toHaveLength(2);
    expect(bells[0]!.tagName).toBe("BUTTON");
    expect(bells[0]!.closest("a")).toBeNull();
    expect(bells[0]!.getAttribute("aria-label")).toBe(
      "Notify me when it's done",
    );

    fireEvent.contextMenu(rows[2]!);
    expect(screen.queryByTestId("jobs-header-notify-item")).toBeNull();

    fireEvent.contextMenu(rows[0]!);
    const item = await screen.findByTestId("jobs-header-notify-item");
    expect(item.textContent).toBe("Notify me when it's done");
    fireEvent.click(item);

    // The dialog outlives the popover, Inbox picked first.
    const dialog = await screen.findByTestId("job-ping-dialog");
    await waitFor(() =>
      expect(screen.queryByTestId("jobs-header-popover")).toBeNull(),
    );
    expect(dialog.textContent).toContain("Triage feedback");
    expect(dialog.textContent).toContain("Inbox");
    fireEvent.click(within(dialog).getByRole("button", { name: "Notify me" }));
    await waitFor(() =>
      expect(world.saved).toEqual([
        {
          params: {
            projectId: 1,
            jobId: "00000000-0000-4000-8000-000000000001",
          },
          body: { channels: ["inapp"], projectChannelIds: [] },
        },
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("job-ping-dialog")).toBeNull(),
    );
  });

  it("draws the ping's form only once the ping saved and the channels are read", async ({
    expect,
  }) => {
    let pingsRead!: () => void;
    let channelsRead!: () => void;
    world.pingsReady = new Promise((resolve) => (pingsRead = resolve));
    world.channelsReady = new Promise((resolve) => (channelsRead = resolve));
    world.jobs = () => [
      job(1, { status: "running", prompt: "triage", startedAt: ago(30) }),
    ];
    world.pings = [
      {
        jobId: "00000000-0000-4000-8000-000000000001",
        channels: [],
        projectChannelIds: ["chat-1"],
      },
    ];
    // Only a member who manages the notifications is offered the channels.
    await show(undefined, undefined, ["machine:read", "subscription:manage"]);
    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    fireEvent.click(await screen.findByTestId("jobs-header-notify"));
    const dialog = await screen.findByTestId("job-ping-dialog");
    expect(within(dialog).getByTestId("job-ping-loading")).toBeTruthy();
    await act(async () => pingsRead());
    expect(within(dialog).getByTestId("job-ping-loading")).toBeTruthy();
    await act(async () => channelsRead());
    await waitFor(() =>
      expect(within(dialog).queryByTestId("job-ping-loading")).toBeNull(),
    );
    // The channel saved is what it starts from, not Inbox.
    expect(dialog.textContent).toContain("#builds");
    expect(dialog.textContent).not.toContain("Inbox");
  });

  it("lights the bell of a job already asked about, and says so when it ends under the dialog (#Q5897)", async ({
    expect,
  }) => {
    let status: HostJobResource["status"] = "running";
    world.jobs = () => [
      job(1, {
        status,
        prompt: "triage",
        startedAt: ago(30),
        ...(status === "running" ? {} : { endedAt: ago(0) }),
      }),
    ];
    world.pings = [
      {
        jobId: "00000000-0000-4000-8000-000000000001",
        channels: ["inapp"],
        projectChannelIds: [],
      },
    ];
    await show();
    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const bell = await screen.findByTestId("jobs-header-notify");
    await waitFor(() => expect(bell.getAttribute("aria-pressed")).toBe("true"));
    expect(bell.getAttribute("aria-label")).toBe(
      "You are notified when it's done",
    );
    fireEvent.click(bell);
    await screen.findByTestId("job-ping-dialog");

    status = "succeeded";
    alepha!.inject(QueryCache).invalidate(["host-jobs-header", 1]);
    expect((await screen.findByTestId("job-ping-ended")).textContent).toContain(
      "This job has ended",
    );
    expect(world.saved).toEqual([]);
  });

  it("shows the branches waiting to land with their count and Land now, when no landing job is listed (#Q5846)", async ({
    expect,
  }) => {
    world.landing = {
      branches: [
        {
          branch: "e/4",
          quests: [{ shortId: 40, title: "Bar" }],
          epic: { number: 4, title: "Status bar" },
        },
        { branch: "q/12", quests: [{ shortId: 12, title: "Fix links" }] },
        {
          branch: "b/28ae8ade",
          quests: [
            { shortId: 21, title: "First of the run" },
            { shortId: 22, title: "Second of the run" },
          ],
        },
      ],
      canLand: true,
    };
    await show();

    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    const landing = await within(popover).findByTestId("jobs-header-landing");
    expect(
      within(landing).getByTestId("jobs-header-landing-count").textContent,
    ).toBe("3 branches waiting to land");
    // Nothing else listed: the landing section stands in for the empty line.
    expect(within(popover).queryByTestId("jobs-header-empty")).toBeNull();
    expect(
      within(landing)
        .getByTestId("jobs-header-landing-e/4")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/acme/epics/4");
    expect(
      within(landing)
        .getByTestId("jobs-header-landing-q/12")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/acme/quests/12");
    // A run's branch holding several quests links each of them (#Q5815).
    expect(
      [
        ...within(landing)
          .getByTestId("jobs-header-landing-b/28ae8ade")
          .querySelectorAll("a"),
      ].map((it) => it.getAttribute("href")),
    ).toEqual(["/acme/quests/21", "/acme/quests/22"]);

    fireEvent.click(within(landing).getByTestId("landing-now"));
    await waitFor(() => expect(world.landNowCalls).toBe(1));
  });

  it("hides Land now when the viewer may not land (#Q5846)", async ({
    expect,
  }) => {
    world.landing = {
      branches: [{ branch: "q/9", quests: [{ shortId: 9, title: "Small" }] }],
      canLand: false,
    };
    await show();

    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const landing = await screen.findByTestId("jobs-header-landing");
    expect(
      within(landing).getByTestId("jobs-header-landing-count").textContent,
    ).toBe("1 branch waiting to land");
    expect(within(landing).queryByTestId("landing-now")).toBeNull();
  });

  it("lists what the land job lands under its row, in place of its last line (#Q5846)", async ({
    expect,
  }) => {
    const landId = "00000000-0000-4000-8000-000000000001";
    world.jobs = () => [
      job(1, { status: "running", prompt: "land", startedAt: ago(30) }),
      job(2, { status: "running", prompt: "work-quest", startedAt: ago(60) }),
    ];
    world.tail = `${JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: "gh run watch" }] },
    })}\n`;
    world.landing = {
      branches: [
        { branch: "q/5838", quests: [{ shortId: 5838, title: "Site gate" }] },
      ],
      job: { id: landId, status: "running" },
      canLand: false,
    };
    await show();

    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    // The land job's row carries the branches: no waiting section above.
    const lands = await within(popover).findByTestId("jobs-header-landing-job");
    expect(within(popover).queryByTestId("jobs-header-landing")).toBeNull();
    expect(
      within(lands)
        .getByTestId("jobs-header-landing-q/5838")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/acme/quests/5838");
    const rows = within(popover).getAllByTestId("jobs-header-row");
    const landRow = rows.find((row) =>
      row.getAttribute("href")?.endsWith(landId),
    )!;
    expect(landRow.closest("li")!.contains(lands)).toBe(true);
    // The other running job still reads its last line; the land job does not.
    await waitFor(() =>
      expect(
        within(popover).getAllByTestId("jobs-header-last-line"),
      ).toHaveLength(1),
    );
    expect(within(landRow).queryByTestId("jobs-header-last-line")).toBeNull();
  });

  it("lists what a queued land job will land under its row (#Q5846)", async ({
    expect,
  }) => {
    world.jobs = () => [job(1, { status: "queued", prompt: "land" })];
    world.landing = {
      branches: [
        { branch: "e/7", quests: [], epic: { number: 7, title: "E" } },
      ],
      job: { id: "00000000-0000-4000-8000-000000000001", status: "queued" },
      canLand: false,
    };
    await show();

    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    const lands = await within(popover).findByTestId("jobs-header-landing-job");
    expect(
      within(lands)
        .getByTestId("jobs-header-landing-e/7")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("/acme/epics/7");
    expect(within(popover).queryByTestId("jobs-header-landing")).toBeNull();
  });

  it("draws a running job's steps as the compact bar, and none for a job without steps (#Q4545)", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, {
        status: "running",
        prompt: "triage",
        startedAt: ago(30),
      }),
      job(2, {
        status: "running",
        prompt: "work-quest",
        startedAt: ago(600),
        steps: STEPS,
      }),
    ];
    await show();

    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    const rows = await within(popover).findAllByTestId("jobs-header-row");
    expect(within(rows[0]!).queryByTestId("jobs-header-steps")).toBeNull();
    const steps = within(rows[1]!).getByTestId("jobs-header-steps");
    expect(steps.textContent).toContain("1/3");
    expect(within(steps).getAllByTestId("job-steps-segment")).toHaveLength(3);
  });

  it("says the job this tab queued", async ({ expect }) => {
    const id = "00000000-0000-4000-8000-000000000001";
    world.jobs = () => [job(1, { status: "queued", prompt: "triage" })];
    await show();
    alepha!.store.set(jobsStartedHereAtom, [id]);
    alepha!.store.set(jobsAnnouncementAtom, {
      jobId: id,
      prompt: "triage",
      word: "queued",
      at: 1,
    });
    expect(
      (await screen.findByTestId("jobs-header-announcement")).textContent,
    ).toBe("Triage feedback · queued");
  });

  it("names a job this tab started once it has ended, and forgets it", async ({
    expect,
  }) => {
    const id = "00000000-0000-4000-8000-000000000001";
    world.jobs = () => [
      job(1, {
        status: "succeeded",
        prompt: "triage",
        queuedAt: ago(120),
        endedAt: ago(5),
      }),
    ];
    await show(undefined, [id]);
    expect(
      (await screen.findByTestId("jobs-header-announcement")).textContent,
    ).toBe("Triage feedback · done");
    expect(alepha!.store.get(jobsStartedHereAtom)).toEqual([]);
  });

  it("asks the server for the agent jobs in flight or ended in the last 15 minutes, brief, and titles them without the whole prompt list (#Q4817)", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, { status: "running", prompt: "triage", startedAt: ago(30) }),
    ];
    await show();
    await waitFor(() => expect(world.asked.length).toBeGreaterThan(0));
    expect(world.asked[0]).toEqual({
      limit: 50,
      kind: "agent",
      endedSince: new Date(clock.now - 15 * 60_000).toISOString(),
      brief: true,
      excludeChat: true,
    });
    fireEvent.click(screen.getByTestId("jobs-header-button"));
    await waitFor(() =>
      expect(screen.getByTestId("jobs-header-popover").textContent).toContain(
        "Triage feedback",
      ),
    );
    expect(world.wholePrompts).toBe(0);
  });

  it("hides chat-session jobs from the header badge, ring and popover (#Q4925)", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, {
        status: "running",
        subjectType: "chat_session",
        subjectId: "room-1",
        input: { agent: "claude", lane: "chat", timeoutSeconds: 900 },
        startedAt: ago(15),
      }),
      job(2, {
        status: "queued",
        input: { agent: "claude", lane: "chat", timeoutSeconds: 900 },
        queuedAt: ago(5),
      }),
      job(3, {
        status: "succeeded",
        subjectType: "chat_session",
        input: { agent: "claude", lane: "chat", timeoutSeconds: 900 },
        queuedAt: ago(120),
        endedAt: ago(30),
      }),
    ];
    await show();
    const button = await screen.findByTestId("jobs-header-button");
    await waitFor(() => expect(world.asked.length).toBeGreaterThan(0));
    expect(button.getAttribute("data-in-flight")).toBe("0");
    expect(screen.getByTestId("jobs-header-count").textContent).toBe("0 jobs");
    expect(screen.queryByTestId("jobs-header-ring")).toBeNull();

    fireEvent.click(button);
    const popover = await screen.findByTestId("jobs-header-popover");
    expect(popover.textContent).toContain("None in flight");
    expect(within(popover).queryAllByTestId("jobs-header-row")).toHaveLength(0);
    expect(within(popover).getByTestId("jobs-header-empty")).toBeTruthy();
  });

  it("keeps non-chat jobs visible while excluding chat-session jobs beside them (#Q4925)", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, {
        status: "running",
        subjectType: "chat_session",
        input: { agent: "claude", lane: "chat", timeoutSeconds: 900 },
        startedAt: ago(10),
      }),
      job(2, {
        status: "queued",
        prompt: "triage",
        queuedAt: ago(5),
      }),
    ];
    await show();

    expect((await screen.findByTestId("jobs-header-count")).textContent).toBe(
      "1 job",
    );
    // Only the chat session is running; the non-chat job is queued, so no running dot.
    expect(screen.queryByTestId("jobs-header-ring")).toBeNull();

    fireEvent.click(screen.getByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    expect(popover.textContent).toContain("1 queued");
    const rows = await within(popover).findAllByTestId("jobs-header-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("Triage feedback");
  });

  it("is absent with Prompts off", async ({ expect }) => {
    await show([]);
    expect(screen.queryByTestId("jobs-header-button")).toBeNull();
  });

  it("reuses cached jobs across a header remount within staleTime (#Q4966)", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, {
        status: "running",
        prompt: "triage",
        startedAt: ago(10),
      }),
    ];
    await show();
    expect((await screen.findByTestId("jobs-header-count")).textContent).toBe(
      "1 job",
    );
    expect(world.asked).toHaveLength(1);

    // Simulate the Home -> Project header remount on the same Alepha container.
    cleanup();
    render(
      <AlephaContext.Provider value={alepha!}>
        <DialogProvider>
          <PromptJobsButton />
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    expect((await screen.findByTestId("jobs-header-count")).textContent).toBe(
      "1 job",
    );
    expect(world.asked).toHaveLength(1);
  });

  it("hides the Freeze toggle without prompt:manage when not frozen, and shows it disabled with frozen tooltip when frozen (#Q5654)", async ({
    expect,
  }) => {
    await show(undefined, [], ["machine:read"]);
    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    expect(within(popover).queryByTestId("jobs-header-freeze")).toBeNull();

    cleanup();
    await alepha?.stop();
    alepha = undefined;

    world.frozenAt = ago(120);
    await show(undefined, [], ["machine:read"]);
    await waitFor(() => expect(world.asked.length).toBeGreaterThan(0));
    fireEvent.click(await screen.findByTestId("jobs-header-button"));
    const frozenPopover = await screen.findByTestId("jobs-header-popover");
    const freezeBtn =
      await within(frozenPopover).findByTestId("jobs-header-freeze");
    expect(freezeBtn.getAttribute("aria-label")).toBe("Jobs frozen");
    expect(freezeBtn.getAttribute("aria-disabled")).toBe("true");
    expect(freezeBtn.className).toContain("text-sky-500");

    fireEvent.click(freezeBtn);
    expect(world.freezes).toEqual([]);

    fireEvent.focus(freezeBtn);
    fireEvent.pointerMove(freezeBtn);
    fireEvent.mouseEnter(freezeBtn);
    await waitFor(() => {
      const tooltip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tooltip?.textContent).toContain("Jobs frozen");
    });
  });

  it("confirms Freeze, invalidates both jobs queries, shows sky-blue frozen state and tooltip, and unfreezes (#Q5654)", async ({
    expect,
  }) => {
    world.jobs = () => [
      job(1, { status: "queued", prompt: "triage", queuedAt: ago(10) }),
      job(2, { status: "queued", prompt: "work-quest", queuedAt: ago(5) }),
    ];
    await show(undefined, [], ["machine:read", "prompt:manage"]);
    expect((await screen.findByTestId("jobs-header-count")).textContent).toBe(
      "2 jobs",
    );

    const cache = alepha!.inject(QueryCache);
    cache.set(["host-jobs", 1], { items: world.jobs() });
    expect(cache.get(["host-jobs", 1])).toBeDefined();

    fireEvent.click(screen.getByTestId("jobs-header-button"));
    const popover = await screen.findByTestId("jobs-header-popover");
    const freezeBtn = within(popover).getByTestId("jobs-header-freeze");
    expect(freezeBtn.getAttribute("aria-label")).toBe("Freeze jobs");
    expect(freezeBtn.getAttribute("data-frozen")).toBe("false");
    expect(freezeBtn.className).not.toContain("text-sky-500");

    fireEvent.click(freezeBtn);
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("2 queued jobs are cancelled");
    const confirmButtons = [...confirm.querySelectorAll("button")];
    fireEvent.click(
      confirmButtons.find((it) => it.textContent === "Freeze jobs")!,
    );

    await waitFor(() => expect(world.freezes).toEqual([true]));
    // Both the header and settings table cache entries are invalidated.
    expect(cache.get(["host-jobs", 1])).toBeUndefined();

    // Reopen popover and verify frozen styling + tooltip.
    fireEvent.click(screen.getByTestId("jobs-header-button"));
    const frozenPopover = await screen.findByTestId("jobs-header-popover");
    const unfreezeBtn =
      await within(frozenPopover).findByTestId("jobs-header-freeze");
    await waitFor(() =>
      expect(unfreezeBtn.getAttribute("aria-label")).toBe("Unfreeze jobs"),
    );
    expect(unfreezeBtn.getAttribute("data-frozen")).toBe("true");
    expect(unfreezeBtn.className).toContain("text-sky-500");

    fireEvent.focus(unfreezeBtn);
    fireEvent.pointerMove(unfreezeBtn);
    fireEvent.mouseEnter(unfreezeBtn);
    await waitFor(() => {
      const tooltip = document.querySelector('[data-slot="tooltip-content"]');
      expect(tooltip?.textContent).toContain("Jobs frozen");
    });

    // Unfreezing skips confirmation, updates the toggle in place, and clears cache.
    cache.set(["host-jobs", 1], {
      items: [],
      frozenAt: world.frozenAt,
    });
    fireEvent.click(unfreezeBtn);
    await waitFor(() => expect(world.freezes).toEqual([true, false]));
    expect(cache.get(["host-jobs", 1])).toBeUndefined();
    await waitFor(() =>
      expect(
        within(frozenPopover)
          .getByTestId("jobs-header-freeze")
          .getAttribute("aria-label"),
      ).toBe("Freeze jobs"),
    );
    expect(
      within(frozenPopover).getByTestId("jobs-header-freeze").className,
    ).not.toContain("text-sky-500");
  });
});
