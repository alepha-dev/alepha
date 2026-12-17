import { DialogProvider } from "@alepha/ui";
import type { HostJobResource } from "@lore/core/schemas";
import { projectFixture } from "@lore/core/testing";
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
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { StrictMode } from "react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { PromptsI18n } from "../../services/PromptsI18n.ts";
import ProjectJob from "./ProjectJob.tsx";

const RUNNING = "00000000-0000-4000-8000-000000000001";
const DONE = "00000000-0000-4000-8000-000000000002";

const job = (over: Partial<HostJobResource>): HostJobResource =>
  ({
    id: RUNNING,
    projectId: 1,
    machineId: "00000000-0000-4000-8000-0000000000aa",
    machineSlug: "desktop",
    kind: "agent",
    status: "running",
    input: { profile: "read" },
    subjectType: "feedback",
    subjectId: "12",
    queuedAt: "2026-11-23T10:00:00.000Z",
    ...over,
  }) as HostJobResource;

/**
 * What the API answers, set by each case.
 */
const world: {
  jobs: HostJobResource[];
  logs: Record<
    string,
    {
      stdout: string;
      stderr: string;
      live: boolean;
      chunks?: Array<{
        stdout: string;
        stderr: string;
        next: { stdout: number; stderr: number };
        more: boolean;
      }>;
    }
  >;
  /** Every action the page called, by name. */
  calls: string[];
  /** What each pokeJob call sent. */
  pokes: Array<string | undefined>;
  /** Holds every log read until it settles, so two reads overlap. */
  logGate?: Promise<void>;
  /** The project's machines, for Move to… (#Q5293). */
  machines?: unknown[];
  /** What each moveJob call sent. */
  moves?: Array<{ jobId: string; machineId: string }>;
} = { jobs: [], logs: {}, calls: [], pokes: [] };

class FakeLinks extends LinkProvider {
  override client(): any {
    const answers: Record<string, (input: any) => unknown> = {
      listProjectJobs: () => ({ items: world.jobs }),
      getJob: (input) => world.jobs.find((it) => it.id === input.params.jobId),
      listMachines: () => ({ items: world.machines ?? [] }),
      moveJob: (input) => {
        (world.moves ??= []).push({
          jobId: input.params.jobId,
          machineId: input.body.machineId,
        });
        const moved = world.jobs.find((it) => it.id === input.params.jobId);
        if (moved) {
          moved.machineId = input.body.machineId;
          moved.machineSlug = "ovh-2";
        }
        return moved;
      },
      pokeJob: (input) => {
        world.pokes.push(input.body.message);
        return world.jobs[0];
      },
      getJobLog: async (input) => {
        await world.logGate;
        const log = world.logs[input.params.jobId];
        if (log?.chunks) {
          const offset = input.query?.stdout ?? 0;
          const index = log.chunks.findIndex((_, i) =>
            i === 0 ? offset === 0 : log.chunks![i - 1]!.next.stdout === offset,
          );
          const part = log.chunks[index];
          if (part) return { ...part, live: log.live };
          const last = log.chunks[log.chunks.length - 1]!;
          return {
            stdout: "",
            stderr: "",
            next: last.next,
            more: false,
            live: log.live,
          };
        }
        // The whole log on the first read, nothing past it after.
        const first = (input.query?.stdout ?? 0) === 0;
        return {
          stdout: first ? (log?.stdout ?? "") : "",
          stderr: first ? (log?.stderr ?? "") : "",
          next: { stdout: 1, stderr: 1 },
          live: log?.live ?? false,
        };
      },
    };
    return new Proxy(
      {},
      {
        get: (_target, name: string) =>
          Object.assign(
            async (input: unknown) => {
              world.calls.push(name);
              return answers[name]?.(input);
            },
            {
              can: () => true,
            },
          ),
      },
    );
  }
}

/**
 * The job page (#Q4286): the job titled by its prompt in the aside, its
 * transcript with the reply first, the raw log one tab away with an
 * animation while it runs, and no rail of other jobs.
 */
describe("ProjectJob", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    world.logGate = undefined;
  });

  const show = async (jobId: string, { strict = false } = {}) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinks })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      // The job lists listen to the member feed (#Q4760).
      .with(MemberFeedHub);
    alepha.inject(I18n);
    alepha.inject(PromptsI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, {
      ...projectFixture(),
      slug: "acme",
    } as never);
    const page = (
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectJob jobId={jobId} />
        </DialogProvider>
      </AlephaContext.Provider>
    );
    // StrictMode, as a dev server renders the app: its effects run twice.
    render(strict ? <StrictMode>{page}</StrictMode> : page);
    await screen.findByTestId("project-job");
  };

  // What the agent did is folded once the job is done (#Q4730).
  const unfold = async () => {
    const toggle = await screen.findByTestId("job-events-toggle");
    if (toggle.getAttribute("aria-expanded") !== "true")
      fireEvent.click(toggle);
    await waitFor(() => {
      if (toggle.getAttribute("aria-expanded") !== "true")
        throw new Error("the transcript did not unfold");
    });
  };

  it("reads a finished run as a transcript: the reply first, then what the agent said and did, and no rail", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        prompt: "work-quest",
        args: [
          {
            name: "quest",
            type: "quest",
            value: "12",
            reference: "#Q12",
            title: "Fix the cart",
          },
        ],
        cause: { kind: "hand" },
        result: "Shipped **the fix**.",
        input: { agent: "claude", prompt: "Work on quest #Q12" } as never,
      }),
    ];
    world.logs = {
      [DONE]: {
        stdout: [
          JSON.stringify({ type: "system", subtype: "init", model: "m-1" }),
          JSON.stringify({
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "t1",
                  name: "Bash",
                  input: { command: "yarn test" },
                },
              ],
            },
          }),
          JSON.stringify({
            type: "user",
            message: {
              content: [
                { type: "tool_result", tool_use_id: "t1", content: "ok" },
              ],
            },
          }),
          JSON.stringify({ type: "rate_limit_event", rate_limit_info: {} }),
          JSON.stringify({
            type: "assistant",
            message: { content: [{ type: "text", text: "All green." }] },
          }),
        ].join("\n"),
        stderr: "",
        live: false,
      },
    };
    await show(DONE);

    const title = await screen.findByTestId("job-title");
    expect(title.textContent).toContain("work-quest");
    expect(title.querySelector("a")?.getAttribute("href")).toBe(
      "/acme/quests/12",
    );
    await waitFor(() =>
      expect(screen.getByTestId("job-reply").textContent).toContain("Shipped"),
    );
    expect(screen.getByTestId("job-reply").querySelector("strong")).not.toBe(
      null,
    );
    const events = screen.getByTestId("job-events");
    await unfold();
    await waitFor(() => expect(events.textContent).toContain("All green."));
    // The tool group starts folded (#Q4308), and opens on its line.
    const trace = screen.getByTestId("ai-chat-tool-trace");
    const line = trace.querySelector("button[aria-expanded]") as HTMLElement;
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("ai-chat-tool-trace-steps")).toBeNull();
    expect(events.textContent).not.toContain("yarn test");
    fireEvent.click(line);
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByTestId("ai-chat-tool-trace-steps").textContent,
    ).toContain("yarn test");
    // Bookkeeping events stay out, with no toggle to show them (#Q4529).
    expect(events.textContent).not.toContain("bookkeeping");
    expect(screen.queryAllByTestId("job-history-row")).toHaveLength(0);
  });

  it("scrolls each tab inside its own pane, under an aside and a tab strip that stay put (#Q4295)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        input: { agent: "claude", prompt: "Work on quest #Q12" } as never,
      }),
    ];
    world.logs = { [DONE]: { stdout: "one\ntwo\n", stderr: "", live: false } };
    await show(DONE);

    // jsdom lays nothing out, so the spec checks what makes the pane, and
    // never the page, the element that scrolls: a bounded column all the way
    // down, and the overflow on the pane itself.
    const page = screen.getByTestId("project-job");
    expect(page.className).toContain("h-full");
    expect(page.className).toContain("min-h-0");
    const pane = await screen.findByTestId("job-transcript");
    expect(pane.className).toContain("min-h-0");
    expect(pane.className).toContain("overflow-y-auto");
    // The conversation sits in a centred reading column inside the
    // full-width pane (#Q4416).
    const column = screen.getByTestId("job-transcript-column");
    expect(column.className).toContain("mx-auto");
    expect(column.className).toContain("max-w-3xl");
    expect(column.contains(screen.getByTestId("job-events"))).toBe(true);

    // Two tabs since #Q4403: the raw log is the toolbar's download.
    expect(screen.queryByText("Raw log")).toBeNull();

    fireEvent.click(screen.getByText("Prompt"));
    const prompt = await screen.findByTestId("job-prompt-text");
    expect(prompt.className).toContain("min-h-0");
    expect(prompt.className).toContain("overflow-auto");

    // The tab is kept in the address, which outlives this case under jsdom.
    fireEvent.click(screen.getByText("Transcript"));
    await screen.findByTestId("job-transcript");
  });

  it("names the model that ran when the run named none: the server's, else the transcript's (#Q4304)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        input: { agent: "claude", prompt: "Triage" } as never,
      }),
    ];
    world.logs = {
      [DONE]: {
        stdout: JSON.stringify({
          type: "system",
          subtype: "init",
          model: "m-from-the-log",
        }),
        stderr: "",
        live: false,
      },
    };
    await show(DONE);
    await waitFor(() =>
      expect(screen.getByTestId("project-job").textContent).toContain(
        "m-from-the-log",
      ),
    );

    cleanup();
    await alepha?.stop();
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        input: { agent: "claude", prompt: "Triage" } as never,
        model: "m-from-the-server",
      }),
    ];
    await show(DONE);
    await waitFor(() =>
      expect(screen.getByTestId("project-job").textContent).toContain(
        "m-from-the-server",
      ),
    );
  });

  it("keeps the aside to one fact a row, the rarely read ones folded under Details (#Q4583)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        startedAt: "2026-11-23T10:01:00.000Z",
        endedAt: "2026-11-23T10:05:00.000Z",
        commit: "abcdef1234567890",
        input: {
          agent: "claude",
          model: "claude-opus-5-5",
          prompt: "Triage",
          workspace: "/srv/bay/jobs/acme",
          credential: "host",
          source: { mode: "read", ref: "main", branch: "lore/job-1" },
        } as never,
      }),
    ];
    await show(DONE);
    const aside = (await screen.findByTestId("job-aside")).closest(
      "div.flex.flex-col.gap-3",
    ) as HTMLElement;
    const rows = () =>
      Object.fromEntries(
        [...aside.querySelectorAll("dl > div")].map((it) => [
          it.querySelector("dt")?.textContent,
          it.querySelector("dd")?.textContent,
        ]),
      );
    // Done, its key facts head the transcript (#Q4731), not the aside.
    const header = await screen.findByTestId("job-header");
    const facts = () =>
      Object.fromEntries(
        [...header.querySelectorAll("dl > div")].map((it) => [
          it.querySelector("dt")?.textContent,
          it.querySelector("dd")?.textContent,
        ]),
      );
    await waitFor(() => expect(facts().Agent).toBe("claude · claude-opus-5-5"));
    expect(facts().Source).toBe("Read only · The host's gh login");
    expect(facts().Code).toBe("main · lore/job-1 · abcdef123456");
    expect(facts().Host).toBe("desktop");
    expect(facts().Cause).toBeTruthy();
    expect(header.textContent).toContain("4 min 0 s");
    for (const moved of ["Agent", "Source", "Code", "Host", "Cause"]) {
      expect(rows()[moved], moved).toBeUndefined();
    }
    expect(screen.queryByTestId("job-aside")?.textContent).not.toContain(
      "4 min 0 s",
    );
    expect(rows().Started).toBeTruthy();
    for (const gone of [
      "Model",
      "GitHub",
      "Ref",
      "Branch",
      "Commit",
      "Queued",
      "Ended",
      "Workspace",
      "Exit code",
      "Job id",
    ]) {
      expect(rows()[gone], gone).toBeUndefined();
    }

    fireEvent.click(screen.getByTestId("job-details-toggle"));
    await waitFor(() => expect(rows().Workspace).toBe("/srv/bay/jobs/acme"));
    expect(rows()["Exit code"]).toBe("0");
    expect(rows().Queued).toBeTruthy();
    expect(rows().Ended).toBeTruthy();
    expect(rows()["Job id"]).toContain(DONE);
  });

  it("shows a failed job's exit code in the aside itself (#Q4583)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "failed",
        exitCode: 2,
        input: { agent: "claude", prompt: "Triage" } as never,
      }),
    ];
    await show(DONE);
    const aside = (await screen.findByTestId("job-aside")).closest(
      "div.flex.flex-col.gap-3",
    ) as HTMLElement;
    await waitFor(() => {
      const row = [...aside.querySelectorAll("dl > div")].find(
        (it) => it.querySelector("dt")?.textContent === "Exit code",
      );
      expect(row?.querySelector("dd")?.textContent).toBe("2");
    });
  });

  it("reads the turns, tokens and cost Bay sent with the job's end before the log's (#Q4293)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        input: { agent: "claude", prompt: "Triage" } as never,
        turns: 7,
        inputTokens: 48_120,
        outputTokens: 2_100,
        costUsd: 0.4213,
      }),
    ];
    world.logs = {
      // A log whose own result line says otherwise: the job's columns win.
      [DONE]: {
        stdout: JSON.stringify({
          type: "result",
          num_turns: 1,
          total_cost_usd: 9.99,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        stderr: "",
        live: false,
      },
    };
    await show(DONE);
    const page = screen.getByTestId("project-job");
    await waitFor(() => expect(page.textContent).toContain("$0.42"));
    expect(page.textContent).toContain("48,120");
    expect(page.textContent).not.toContain("$9.99");
  });

  it("cuts a long line of an agent CLI with no parser at 500 characters, with a button for the rest (#Q4323)", async ({
    expect,
  }) => {
    const blob = "iVBORw0KGgo".repeat(200);
    world.jobs = [
      job({
        status: "succeeded",
        input: { profile: "read", agent: "codex" } as never,
      }),
    ];
    world.logs = {
      [RUNNING]: { stdout: `${blob}\n`, stderr: "", live: false },
    };
    await show(RUNNING);
    await unfold();
    const raw = await screen.findByTestId("job-raw-line");
    expect(raw.textContent).toHaveLength(501);
    fireEvent.click(
      screen.getByText(`Show ${blob.length - 500} more characters`),
    );
    expect(screen.getByTestId("job-raw-line").textContent).toBe(blob);
    expect(screen.getByText("Show less")).toBeTruthy();
  });

  it("never draws a Claude Code line it cannot read (#Q4296)", async ({
    expect,
  }) => {
    world.jobs = [job({ status: "succeeded" })];
    world.logs = {
      [RUNNING]: {
        stdout: `${JSON.stringify({ type: "odd_event" })}\nnot json at all\n${JSON.stringify(
          {
            type: "assistant",
            message: { content: [{ type: "text", text: "All green." }] },
          },
        )}\n`,
        stderr: "",
        live: false,
      },
    };
    await show(RUNNING);
    const events = await screen.findByTestId("job-events");
    await unfold();
    await waitFor(() => expect(events.textContent).toContain("All green."));
    expect(screen.queryByTestId("job-raw-line")).toBeNull();
    expect(events.textContent).not.toContain("odd_event");
    expect(events.textContent).not.toContain("not json");
  });

  it("puts a failed job's reason first", async ({ expect }) => {
    world.jobs = [
      job({ status: "failed", reason: "The agent exited with status 1" }),
    ];
    world.logs = { [RUNNING]: { stdout: "", stderr: "", live: false } };
    await show(RUNNING);
    const failure = await screen.findByTestId("job-failure");
    expect(failure.textContent).toContain("The agent exited with status 1");
  });

  it("names a Copilot job's spent quota in its failure (#Q4648)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        status: "failed",
        reason:
          "the agent exited with status 1: quota_exceeded: Execution failed: CAPIError: 402",
        input: { profile: "read", agent: "copilot" } as never,
      }),
    ];
    world.logs = { [RUNNING]: { stdout: "", stderr: "", live: false } };
    await show(RUNNING);
    const failure = await screen.findByTestId("job-failure");
    expect(failure.textContent).toContain(
      "The job failed: the agent account's quota is exceeded",
    );
    expect(failure.textContent).toContain("quota_exceeded: Execution failed");
  });

  it("names a context-limit failure and shows auto-continuation cause lineage (#Q4982)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        status: "failed",
        reason:
          "the agent exited with status 1: context_limit: Prompt is too long",
        cause: {
          kind: "continuation",
          parentJobId: "00000000-0000-4000-8000-000000000012",
          attempt: 1,
          reason: "context_limit",
          origin: "hand",
        },
      }),
    ];
    world.logs = { [RUNNING]: { stdout: "", stderr: "", live: false } };
    await show(RUNNING);
    const failure = await screen.findByTestId("job-failure");
    expect(failure.textContent).toContain(
      "The job failed: the model reached its context limit",
    );
    expect(failure.textContent).toContain("context_limit: Prompt is too long");
    expect(screen.getByTestId("job-header").textContent).toContain(
      "Auto-continued from 00000000",
    );
  });

  it("animates a running job, and offers Download log and Cancel, last and destructive, in its … menu (#Q4403, #Q4448)", async ({
    expect,
  }) => {
    world.jobs = [job({})];
    world.logs = {
      [RUNNING]: {
        stdout: "cloning\nreading the inbox\n",
        stderr: "warning: slow\n",
        live: true,
      },
    };
    await show(RUNNING);

    const badge = await screen.findByTestId("job-status");
    expect(badge.getAttribute("data-status")).toBe("running");
    expect(badge.querySelector("svg")?.getAttribute("class")).toContain(
      "animate-spin",
    );
    // The three actions are not buttons of the toolbar any more.
    expect(screen.queryByRole("button", { name: /Download log/ })).toBeNull();
    expect(screen.queryByTestId("job-cancel")).toBeNull();
    const more = screen.getByTestId("job-more");
    expect(more.getAttribute("aria-label")).toBe("More actions");
    fireEvent.click(more);
    await screen.findAllByRole("menuitem");
    const items = screen.getAllByRole("menuitem");
    // No Copy prompt: this job carries no prompt.
    expect(items.map((it) => it.textContent)).toEqual([
      "Download log",
      "Cancel",
    ]);
    const cancel = screen.getByTestId("job-cancel");
    expect(cancel.getAttribute("data-variant")).toBe("destructive");
    expect(screen.queryByTestId("job-log")).toBeNull();

    // The trigger is a minimal button, and a separator stands before
    // Cancel (#Q4493).
    expect(more.className).toContain("hover:bg-hover");
    expect(more.className).not.toContain("bg-transparent");
    expect(cancel.previousElementSibling?.getAttribute("data-slot")).toBe(
      "dropdown-menu-separator",
    );

    // Cancel asks first: dismissed, the job is left running (#Q4493).
    world.calls = [];
    fireEvent.click(cancel);
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("Cancel this job?");
    fireEvent.click(screen.getByRole("button", { name: "Keep it running" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(world.calls).not.toContain("cancelJob");

    // Confirmed, the menu item cancels the job.
    fireEvent.click(screen.getByTestId("job-more"));
    fireEvent.click(await screen.findByTestId("job-cancel"));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "Cancel the job" }));
    await waitFor(() => expect(world.calls).toContain("cancelJob"));
  });

  it("moves a queued job to another machine of the project, each saying whether it could take it now (#Q5293)", async ({
    expect,
  }) => {
    const machine = (over: Record<string, unknown>) => ({
      slug: "x",
      online: true,
      modules: ["metrics", "runners"],
      summary: {
        jobs: {
          width: { write: 1, read: 1, chat: 1 },
          running: { write: 0, read: 0, chat: 0 },
          queued: 0,
        },
      },
      ...over,
    });
    world.machines = [
      // Its own machine is not a target.
      machine({ id: "00000000-0000-4000-8000-0000000000aa", slug: "desktop" }),
      machine({
        id: "00000000-0000-4000-8000-0000000000bb",
        slug: "ovh-2",
        label: "Build box",
      }),
      machine({
        id: "00000000-0000-4000-8000-0000000000cc",
        slug: "busy-one",
        summary: {
          jobs: {
            width: { write: 1, read: 1, chat: 1 },
            running: { write: 0, read: 1, chat: 0 },
            queued: 3,
          },
        },
      }),
      machine({
        id: "00000000-0000-4000-8000-0000000000dd",
        slug: "laptop",
        online: false,
      }),
      // Runs no job: not offered.
      machine({
        id: "00000000-0000-4000-8000-0000000000ee",
        slug: "metrics-only",
        modules: ["metrics"],
      }),
      // Its runners report an error, so no lanes: not offered either.
      machine({
        id: "00000000-0000-4000-8000-0000000000ff",
        slug: "broken-runners",
        summary: { jobs: null },
      }),
    ];
    world.moves = [];
    world.jobs = [job({ status: "queued" })];
    world.logs = { [RUNNING]: { stdout: "", stderr: "", live: true } };
    await show(RUNNING);

    fireEvent.click(await screen.findByTestId("job-move"));
    await waitFor(() =>
      expect(screen.getAllByTestId("job-move-target")).toHaveLength(3),
    );
    const targets = screen.getAllByTestId("job-move-target");
    expect(targets.map((it) => it.dataset.machine)).toEqual([
      "ovh-2",
      "busy-one",
      "laptop",
    ]);
    expect(targets[0]!.textContent).toContain("Build box");
    expect(
      targets.map(
        (it) => it.querySelector('[data-testid="job-move-state"]')?.textContent,
      ),
    ).toEqual(["Free", "Busy · 3 queued", "Offline"]);

    fireEvent.click(targets[0]!);
    await waitFor(() =>
      expect(world.moves).toEqual([
        {
          jobId: RUNNING,
          machineId: "00000000-0000-4000-8000-0000000000bb",
        },
      ]),
    );
    world.machines = undefined;
  });

  it("offers no Move to… once the job runs, nor on a job tied to its machine (#Q5293)", async ({
    expect,
  }) => {
    world.jobs = [job({})];
    world.logs = { [RUNNING]: { stdout: "", stderr: "", live: true } };
    await show(RUNNING);
    await screen.findByTestId("job-more");
    expect(screen.queryByTestId("job-move")).toBeNull();
    cleanup();
    await alepha?.stop();

    world.jobs = [
      job({
        status: "queued",
        input: {
          profile: "read",
          session: {
            id: "00000000-0000-4000-8000-0000000000ab",
            resume: true,
          },
        } as never,
      }),
    ];
    await show(RUNNING);
    await screen.findByTestId("job-more");
    expect(screen.queryByTestId("job-move")).toBeNull();
  });

  it("says a running job's log is full and the job still runs, and only that its log was cut once it ended (#Q4455)", async ({
    expect,
  }) => {
    world.jobs = [job({ logTruncated: true })];
    world.logs = {
      [RUNNING]: { stdout: "cloning\n", stderr: "", live: true },
    };
    await show(RUNNING);
    const full = await screen.findByTestId("job-log-full");
    expect(full.textContent).toContain("the job is still running");

    cleanup();
    await alepha?.stop();
    world.jobs = [job({ id: DONE, status: "succeeded", logTruncated: true })];
    world.logs = { [DONE]: { stdout: "cloning\n", stderr: "", live: false } };
    await show(DONE);
    await unfold();
    await screen.findByText(/The log was cut/);
    expect(screen.queryByTestId("job-log-full")).toBeNull();
  });

  it("offers Poke on a running job whose agent reads messages, sends Wake up or a message, and names who sent each (#Q4456)", async ({
    expect,
  }) => {
    const user = (content: string) =>
      JSON.stringify({ type: "user", message: { role: "user", content } });
    world.pokes = [];
    world.jobs = [
      job({
        pokeable: true,
        pokes: [
          {
            at: "2026-11-23T10:05:00.000Z",
            by: "00000000-0000-4000-8000-0000000000bb",
            byName: "alice",
            message: "Read the state yourself.",
            status: "done",
          },
        ],
      }),
    ];
    world.logs = {
      [RUNNING]: {
        stdout: `${user("Triage the inbox.")}\n${user("Read the state yourself.")}\n`,
        stderr: "",
        live: true,
      },
    };
    await show(RUNNING);

    const said = await screen.findByTestId("job-poke-message");
    expect(said.textContent).toContain("Poke from alice");
    expect(said.textContent).toContain("Read the state yourself.");

    fireEvent.click(screen.getByTestId("job-more"));
    fireEvent.click(await screen.findByTestId("job-poke"));
    await screen.findByTestId("job-poke-dialog");
    expect(screen.getByTestId("job-poke-preset").textContent).toContain(
      "background watchers",
    );
    fireEvent.click(screen.getByTestId("job-poke-send"));
    await waitFor(() => expect(world.pokes).toHaveLength(1));
    expect(world.pokes[0]).toContain("background watchers");
  });

  it("names a poke by the one that reached the agent, never a refused one, and shows no user line no poke sent (#Q4456)", async ({
    expect,
  }) => {
    const user = (content: string) =>
      JSON.stringify({ type: "user", message: { role: "user", content } });
    world.jobs = [
      job({
        pokeable: true,
        pokes: [
          {
            at: "2026-11-23T10:04:00.000Z",
            byName: "alice",
            message: "Wake up.",
            status: "failed",
            reason: "the job is finishing",
          },
          {
            at: "2026-11-23T10:05:00.000Z",
            byName: "bob",
            message: "Wake up.",
            status: "done",
          },
        ],
      }),
    ];
    world.logs = {
      [RUNNING]: {
        stdout: [
          user("Triage the inbox."),
          user("Wake up."),
          user("A line Claude Code wrote itself."),
          "",
        ].join("\n"),
        stderr: "",
        live: true,
      },
    };
    await show(RUNNING);
    const said = await screen.findAllByTestId("job-poke-message");
    expect(said).toHaveLength(1);
    expect(said[0]?.textContent).toContain("Poke from bob");
    expect(screen.queryByText("A line Claude Code wrote itself.")).toBeNull();
  });

  it("says a poke stops a Copilot job's running tool call (#Q4648)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        pokeable: true,
        input: { profile: "read", agent: "copilot" } as never,
      }),
    ];
    world.logs = { [RUNNING]: { stdout: "", stderr: "", live: true } };
    await show(RUNNING);
    fireEvent.click(await screen.findByTestId("job-more"));
    fireEvent.click(await screen.findByTestId("job-poke"));
    const dialog = await screen.findByTestId("job-poke-dialog");
    expect(dialog.textContent).toContain(
      "Copilot stops the tool call it is running",
    );
  });

  it("offers no Poke on a job whose agent or host reads no message (#Q4456)", async ({
    expect,
  }) => {
    world.jobs = [job({})];
    world.logs = { [RUNNING]: { stdout: "", stderr: "", live: true } };
    await show(RUNNING);
    fireEvent.click(screen.getByTestId("job-more"));
    await screen.findAllByRole("menuitem");
    expect(screen.queryByTestId("job-poke")).toBeNull();
  });

  it("offers Copy prompt for a job with a prompt, and no Cancel once it has ended (#Q4448)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        input: { agent: "claude", prompt: "Triage" } as never,
      }),
    ];
    world.logs = { [DONE]: { stdout: "", stderr: "", live: false } };
    await show(DONE);

    fireEvent.click(await screen.findByTestId("job-more"));
    await screen.findAllByRole("menuitem");
    expect(screen.getAllByRole("menuitem").map((it) => it.textContent)).toEqual(
      ["Download log", "Copy prompt"],
    );
    expect(screen.queryByTestId("job-cancel")).toBeNull();
  });

  it("says a finished job's prompt was cleared, and offers no Copy prompt, once input.prompt is gone (#Q4930)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        input: { agent: "claude" } as never,
      }),
    ];
    world.logs = { [DONE]: { stdout: "", stderr: "", live: false } };
    await show(DONE);

    fireEvent.click(await screen.findByTestId("job-more"));
    await screen.findAllByRole("menuitem");
    expect(screen.getAllByRole("menuitem").map((it) => it.textContent)).toEqual(
      ["Download log"],
    );
    expect(screen.queryByTestId("job-copy-prompt")).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });

    fireEvent.click(screen.getByText("Prompt"));
    const notice = await screen.findByTestId("job-prompt-pruned");
    expect(notice.textContent).toBe(
      "The rendered prompt is cleared 14 days after a job finishes.",
    );
    expect(notice.className).toContain("text-muted-foreground");
    expect(screen.queryByTestId("job-prompt-text")).toBeNull();

    // The tab is kept in the address, which outlives this case under jsdom.
    fireEvent.click(screen.getByText("Transcript"));
    await screen.findByTestId("job-transcript");
  });

  it("shows a finished job's reply once, what the agent did folded under it, and keeps a failure above the reply (#Q4730)", async ({
    expect,
  }) => {
    const said = (text: string) =>
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text }] },
      });
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        result: "Shipped the fix.",
        input: { agent: "claude", prompt: "Triage" } as never,
      }),
    ];
    world.logs = {
      [DONE]: {
        stdout: [
          JSON.stringify({ type: "system", subtype: "init", model: "m-1" }),
          said("Reading the code."),
          said("  Shipped the fix.\n"),
        ].join("\n"),
        stderr: "",
        live: false,
      },
    };
    await show(DONE);
    await waitFor(() =>
      expect(screen.getByTestId("job-reply").textContent).toContain(
        "Shipped the fix.",
      ),
    );
    // Folded: the reply is the page's one reading of it.
    const toggle = await screen.findByTestId("job-events-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByText("Shipped the fix.")).toHaveLength(1);
    expect(screen.queryByText("Reading the code.")).toBeNull();
    // Unfolded, the steps show, and the last text, the reply, is not drawn
    // again.
    await unfold();
    await screen.findByText("Reading the code.");
    expect(screen.getAllByText("Shipped the fix.")).toHaveLength(1);

    // A cut reply matches the last text by its prefix.
    cleanup();
    await alepha?.stop();
    world.jobs = [
      job({
        id: DONE,
        status: "failed",
        reason: "The agent exited with status 1",
        result: "Shipped",
        resultTruncated: true,
        input: { agent: "claude", prompt: "Triage" } as never,
      }),
    ];
    world.logs = {
      [DONE]: {
        stdout: [said("Looking."), said("Shipped the fix, then broke.")].join(
          "\n",
        ),
        stderr: "",
        live: false,
      },
    };
    await show(DONE);
    await unfold();
    // The log is drawn: its first text shows, its last, the cut reply, not.
    await screen.findByText("Looking.");
    expect(screen.queryByText("Shipped the fix, then broke.")).toBeNull();
    // The failure stays first, above the reply.
    const failure = await screen.findByTestId("job-failure");
    const reply = screen.getByTestId("job-reply");
    expect(
      failure.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("appends a log once when two first reads race from the same offset, as StrictMode's double effects do (#Q4732)", async ({
    expect,
  }) => {
    const said = (text: string) =>
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text }] },
      });
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        result: "Shipped the fix.",
        input: { agent: "claude", prompt: "Triage" } as never,
      }),
    ];
    world.logs = {
      [DONE]: {
        stdout: [
          JSON.stringify({ type: "system", subtype: "init", model: "m-1" }),
          said("Reading the code."),
          said("Shipped the fix."),
        ].join("\n"),
        stderr: "",
        live: false,
      },
    };
    world.calls = [];
    let open = () => {};
    world.logGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    await show(DONE, { strict: true });
    // Both first reads are in flight from offset 0 before either answers.
    await waitFor(() =>
      expect(
        world.calls.filter((it) => it === "getJobLog").length,
      ).toBeGreaterThanOrEqual(2),
    );
    open();
    await unfold();
    await waitFor(() =>
      expect(screen.getAllByText("Reading the code.")).toHaveLength(1),
    );
    // Settled: a late duplicate would have landed by now.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getAllByText("Reading the code.")).toHaveLength(1);
  });

  it("keeps what the agent did open while the job runs (#Q4730)", async ({
    expect,
  }) => {
    world.jobs = [job({})];
    world.logs = {
      [RUNNING]: {
        stdout: JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "text", text: "Working on it." }] },
        }),
        stderr: "",
        live: true,
      },
    };
    await show(RUNNING);
    await screen.findByText("Working on it.");
    expect(
      screen.getByTestId("job-events-toggle").getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("heads a done job's transcript with its key facts, and leaves a running job's in the aside (#Q4731)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        startedAt: "2026-11-23T10:01:00.000Z",
        cause: { kind: "hand" },
        startedByName: "alice",
        commit: "abcdef1234567890",
        inputTokens: 1200,
        outputTokens: 300,
        input: {
          agent: "claude",
          prompt: "Triage",
          agentAccount: { name: "Work account" },
          source: { mode: "write", ref: "main" },
        } as never,
      }),
    ];
    world.logs = { [RUNNING]: { stdout: "", stderr: "", live: true } };
    await show(RUNNING);
    const aside = (await screen.findByTestId("job-aside")).closest(
      "div.flex.flex-col.gap-3",
    ) as HTMLElement;
    const rows = () =>
      Object.fromEntries(
        [...aside.querySelectorAll("dl > div")].map((it) => [
          it.querySelector("dt")?.textContent,
          it.querySelector("dd")?.textContent,
        ]),
      );
    // Running: the aside as before, and no header.
    await waitFor(() => expect(rows().Agent).toBe("claude"));
    expect(rows()["Agent account"]).toBe("Work account");
    expect(rows().Host).toBe("desktop");
    expect(rows().Cause).toContain("alice");
    expect(rows().Usage).toContain("1,200");
    expect(
      screen
        .getByTestId("job-aside")
        .querySelector("[data-testid=job-status]")
        ?.getAttribute("data-status"),
    ).toBe("running");
    expect(screen.queryByTestId("job-header")).toBeNull();

    // Succeeded: the facts head the transcript, above the reply, and leave
    // the aside, which keeps when it ran and its Details.
    cleanup();
    await alepha?.stop();
    world.jobs = [
      {
        ...(world.jobs[0] as HostJobResource),
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        endedAt: "2026-11-23T10:02:12.000Z",
        result: "Done.",
      },
    ];
    world.logs = { [DONE]: { stdout: "", stderr: "", live: false } };
    await show(DONE);
    const header = await screen.findByTestId("job-header");
    expect(
      header
        .querySelector("[data-testid=job-status]")
        ?.getAttribute("data-status"),
    ).toBe("succeeded");
    expect(
      screen.getByTestId("job-aside").querySelector("[data-testid=job-status]"),
    ).toBeNull();
    expect(header.textContent).toContain("1 min 12 s");
    for (const text of ["alice", "desktop", "Work account", "1,200", "main"]) {
      expect(header.textContent, text).toContain(text);
    }
    expect(
      header.compareDocumentPosition(screen.getByTestId("job-reply")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const after = (
      screen
        .getByTestId("job-aside")
        .closest("div.flex.flex-col.gap-3") as HTMLElement
    ).textContent;
    for (const text of ["alice", "Work account", "1,200", "1 min 12 s"]) {
      expect(after, text).not.toContain(text);
    }
    expect(screen.getByTestId("job-when")).toBeTruthy();
    expect(screen.getByTestId("job-details-toggle")).toBeTruthy();

    // On the Prompt tab, which has no header, the aside keeps them.
    fireEvent.click(screen.getByText("Prompt"));
    await screen.findByTestId("job-prompt-text");
    expect(screen.queryByTestId("job-header")).toBeNull();
    await waitFor(() =>
      expect(
        (
          screen
            .getByTestId("job-aside")
            .closest("div.flex.flex-col.gap-3") as HTMLElement
        ).textContent,
      ).toContain("Work account"),
    );
    fireEvent.click(screen.getByText("Transcript"));
    await screen.findByTestId("job-header");
  });

  it("opens the transcript for a stale ?tab=log, from when the page had a Raw log tab (#Q4403)", async ({
    expect,
  }) => {
    world.jobs = [job({ id: DONE, status: "succeeded", exitCode: 0 })];
    world.logs = { [DONE]: { stdout: "", stderr: "", live: false } };
    window.history.replaceState({}, "", "/?tab=log");
    await show(DONE);
    expect(await screen.findByTestId("job-transcript")).toBeTruthy();
    window.history.replaceState({}, "", "/");
  });

  it("displays <Agent> (host) in job facts when a job ran on a host sign-in (#Q4879)", async ({
    expect,
  }) => {
    world.jobs = [
      job({
        id: DONE,
        status: "succeeded",
        exitCode: 0,
        startedAt: "2026-11-23T10:01:00.000Z",
        endedAt: "2026-11-23T10:02:00.000Z",
        input: {
          agent: "antigravity",
          hostLogin: true,
          model: "gemini-4-neon-high",
          prompt: "Check",
        } as never,
      }),
    ];
    world.logs = { [DONE]: { stdout: "", stderr: "", live: false } };
    await show(DONE);
    const header = await screen.findByTestId("job-header");
    expect(header.textContent).toContain("Antigravity (host)");
    expect(header.textContent).toContain("gemini-4-neon-high");
  });

  it("drains chunked getJobLog responses immediately for finished archived jobs (#Q5494)", async ({
    expect,
  }) => {
    const part1 = `${JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: "First chunk reply." }] },
    })}\n`;
    const part2 = `${JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "text", text: "Second chunk reply." }] },
    })}\n`;
    const bytes1 = new TextEncoder().encode(part1).byteLength;
    const bytes2 = bytes1 + new TextEncoder().encode(part2).byteLength;

    world.jobs = [job({ id: DONE, status: "succeeded", exitCode: 0 })];
    world.logs = {
      [DONE]: {
        stdout: "",
        stderr: "",
        live: false,
        chunks: [
          {
            stdout: part1,
            stderr: "",
            next: { stdout: bytes1, stderr: 0 },
            more: true,
          },
          {
            stdout: part2,
            stderr: "",
            next: { stdout: bytes2, stderr: 0 },
            more: false,
          },
        ],
      },
    };

    await show(DONE);
    await unfold();
    await waitFor(() => {
      const transcript = screen.getByTestId("job-transcript");
      expect(transcript.textContent).toContain("First chunk reply.");
      expect(transcript.textContent).toContain("Second chunk reply.");
    });
    expect(
      world.calls.filter((it) => it === "getJobLog").length,
    ).toBeGreaterThanOrEqual(2);
  });
});
