import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { afterEach, describe, expect, it } from "vitest";

import { AiChatMessage } from "../AiChatMessage.tsx";
import { AiChatToolTrace } from "../AiChatToolTrace.tsx";

const wrap = (ui: React.ReactNode) => {
  const alepha = Alepha.create().with(AlephaReactI18n);
  return render(
    <AlephaContext.Provider value={alepha}>{ui}</AlephaContext.Provider>,
  );
};

describe("AiChatToolTrace (#Q5419)", () => {
  afterEach(() => {
    cleanup();
  });

  it("says what runs in the background, and names a call over it", () => {
    const background = {
      id: "b1",
      name: "Bash",
      kind: "shell" as const,
      detail: "yarn build",
      state: "running" as const,
      background: true,
    };
    const { unmount } = wrap(
      <AiChatToolTrace
        tools={[{ id: "s1", name: "Read", state: "done" }, background]}
      />,
    );
    expect(screen.getByTestId("ai-chat-tool-trace-activity").textContent).toBe(
      "·Running 1 in background",
    );
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByTestId("ai-chat-tool-background").textContent).toBe(
      "Background",
    );
    unmount();

    const busy = wrap(<AiChatToolTrace tools={[background]} busy />);
    expect(screen.getByTestId("ai-chat-tool-trace-activity").textContent).toBe(
      "Thinking…",
    );
    busy.unmount();

    const waiting = wrap(
      <AiChatToolTrace tools={[background]} busy busyLabel="Waiting" />,
    );
    expect(screen.getByTestId("ai-chat-tool-trace-activity").textContent).toBe(
      "Waiting",
    );
    waiting.unmount();

    wrap(
      <AiChatToolTrace
        tools={[background, { id: "s2", name: "Grep", state: "running" }]}
        busy
      />,
    );
    expect(screen.getByTestId("ai-chat-tool-trace-activity").textContent).toBe(
      "Running Grep",
    );
  });

  it("ticks a live elapsed timer while running and shows total turn duration once done", async () => {
    const alepha = Alepha.create().with(AlephaReactI18n);
    const dateTime = alepha.inject(DateTimeProvider);
    const pausedAt = dateTime.pause();
    const startedAt = pausedAt.subtract(5, "seconds").toISOString();

    const { rerender } = render(
      <AlephaContext.Provider value={alepha}>
        <AiChatToolTrace
          tools={[
            {
              id: "s1",
              name: "Bash",
              kind: "shell",
              detail: "yarn test",
              state: "running",
            },
          ]}
          busy
          startedAt={startedAt}
        />
      </AlephaContext.Provider>,
    );

    expect(
      screen.getByTestId("ai-chat-tool-trace-elapsed").textContent,
    ).toContain("5s");

    await act(async () => {
      await dateTime.travel(3, "seconds");
    });
    // Re-check after interval tick.
    expect(
      screen.getByTestId("ai-chat-tool-trace-elapsed").textContent,
    ).toContain("8s");

    rerender(
      <AlephaContext.Provider value={alepha}>
        <AiChatToolTrace
          tools={[
            {
              id: "s1",
              name: "Bash",
              kind: "shell",
              detail: "yarn test",
              state: "done",
              durationMs: 12400,
            },
          ]}
          busy={false}
          startedAt="2026-12-17T12:00:00.000Z"
          finishedAt="2026-12-17T12:00:12.400Z"
        />
      </AlephaContext.Provider>,
    );
    expect(
      screen.getByTestId("ai-chat-tool-trace-elapsed").textContent,
    ).toContain("12s");
  });

  it("draws the app's spinner while the run works, and its icon once done (#Q5905)", () => {
    const alepha = Alepha.create().with(AlephaReactI18n);
    const trace = (state: "running" | "done") => (
      <AlephaContext.Provider value={alepha}>
        <AiChatToolTrace
          tools={[{ id: "s1", name: "Bash", state }]}
          spinner={<i data-testid="own-spinner" />}
        />
      </AlephaContext.Provider>
    );

    const { rerender } = render(trace("running"));
    expect(screen.getByTestId("own-spinner")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();

    rerender(trace("done"));
    expect(screen.queryByTestId("own-spinner")).toBeNull();
  });

  it("eases the icon in only for a run seen at work (#Q5905)", () => {
    const alepha = Alepha.create().with(AlephaReactI18n);
    const trace = (state: "running" | "done") => (
      <AlephaContext.Provider value={alepha}>
        <AiChatToolTrace tools={[{ id: "s1", name: "Bash", state }]} />
      </AlephaContext.Provider>
    );
    const icon = () =>
      screen.getByTestId("ai-chat-tool-trace").querySelector("svg");

    const past = render(trace("done"));
    expect(icon()?.classList.contains("animate-in")).toBe(false);
    past.unmount();

    const { rerender } = render(trace("running"));
    rerender(trace("done"));
    expect(icon()?.classList.contains("animate-in")).toBe(true);
  });

  it("renders legacy steps identically without new fields", () => {
    wrap(
      <AiChatToolTrace
        tools={[{ name: "quest_get", state: "done", summary: "#Q12" }]}
      />,
    );

    expect(screen.getByTestId("ai-chat-tool-trace-line").textContent).toContain(
      "Ran quest_get",
    );
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByTestId("ai-chat-tool-done-line").textContent).toContain(
      "#Q12",
    );
  });

  it("keeps a done step's long summary on one line, whole in its title (#Q5933)", () => {
    const command = `yarn vitest run ${"packages/app/test/a-long-name.spec.ts ".repeat(8)}`;
    wrap(
      <AiChatToolTrace
        defaultOpen
        tools={[
          { name: "Bash", state: "done", summary: `\`${command.trim()}\`` },
        ]}
      />,
    );

    const line = screen.getByTestId("ai-chat-tool-done-line");
    const summary = line.lastElementChild as HTMLElement;
    // jsdom lays nothing out: the ellipsis is read off the classes, on the
    // box and on what the markdown draws in it.
    expect(summary.className).toContain("truncate");
    expect(summary.className).toContain("[&_*]:truncate");
    expect(summary.className).toContain("min-w-0");
    expect(summary.getAttribute("title")).toBe(command.trim());
  });

  it("keeps a reference in a step's summary a link (#Q5933)", () => {
    wrap(
      <AiChatToolTrace
        defaultOpen
        tools={[{ name: "quest_create", state: "done", summary: "#Q12" }]}
        renderContent={(content) => <a href="/acme/quests/12">{content}</a>}
      />,
    );

    const link = screen.getByRole("link", { name: "#Q12" });
    expect(link.getAttribute("href")).toBe("/acme/quests/12");
    expect(screen.getByTestId("ai-chat-tool-done-line").contains(link)).toBe(
      true,
    );
  });

  it("renders typed step icons, target, duration, truncated preview, and job transcript fallback", () => {
    wrap(
      <AiChatToolTrace
        defaultOpen
        jobUrl="/alepha/jobs/job-1"
        tools={[
          {
            id: "step-read",
            name: "Read",
            kind: "read",
            detail: "src/app.ts#L1-20",
            result: "export const a = 1;",
            previewTruncated: true,
            durationMs: 420,
            state: "done",
          },
          {
            id: "step-budget",
            name: "Bash",
            kind: "shell",
            detail: "git log -n 5",
            durationMs: 1850,
            state: "done",
          },
        ]}
      />,
    );

    expect(screen.getByTestId("ai-chat-tool-kind-read")).toBeTruthy();
    expect(screen.getByTestId("ai-chat-tool-kind-shell")).toBeTruthy();
    expect(screen.getByText("src/app.ts#L1-20")).toBeTruthy();
    expect(screen.getByText("420ms")).toBeTruthy();
    expect(screen.getByText("1.9s")).toBeTruthy();
    expect(screen.getByTestId("ai-chat-tool-truncated").textContent).toContain(
      "Output truncated",
    );
    const links = screen.getAllByTestId("ai-chat-tool-job-link");
    expect(links.length).toBeGreaterThanOrEqual(2);
    expect(links[0]!.getAttribute("href")).toBe("/alepha/jobs/job-1");
  });

  it("expands the trace and opens the focused step drawer via focusedStepId", () => {
    wrap(
      <AiChatToolTrace
        focusedStepId="step-2"
        tools={[
          {
            id: "step-1",
            name: "Read",
            kind: "read",
            detail: "src/a.ts",
            result: "const a = 1;",
            state: "done",
          },
          {
            id: "step-2",
            name: "Edit",
            kind: "edit",
            detail: "src/b.ts",
            result: "updated",
            state: "done",
          },
        ]}
      />,
    );

    const stepItems = screen.getAllByTestId("ai-chat-tool");
    expect(stepItems[1]!.getAttribute("data-step-id")).toBe("step-2");
    const details = screen.getAllByTestId("ai-chat-tool-details");
    expect((details[1] as HTMLDetailsElement).open).toBe(true);
  });

  it("keeps trace header and step rows neutral on error and shows only a small red indicator in expanded detail (#Q5623)", () => {
    wrap(
      <AiChatToolTrace
        tools={[
          {
            id: "step-ok",
            name: "Read",
            kind: "read",
            detail: "src/index.ts",
            result: "export {}",
            state: "done",
          },
          {
            id: "step-fail-drawer",
            name: "Bash",
            kind: "shell",
            detail: "yarn test",
            result: "Command exited with code 1",
            state: "failed",
          },
          {
            id: "step-fail-plain",
            name: "quest_get",
            state: "failed",
          },
        ]}
      />,
    );

    const toggle = screen.getByRole("button");
    expect(toggle.className).toContain("text-muted-foreground");
    expect(toggle.className).not.toContain("text-danger-text");
    expect(screen.getByTestId("ai-chat-tool-trace-line").textContent).toBe(
      "Used 3 tools, 2 failed",
    );

    fireEvent.click(toggle);

    const steps = screen.getAllByTestId("ai-chat-tool");
    expect(steps).toHaveLength(3);
    for (const step of steps) {
      expect(step.className).not.toContain("text-danger-text");
    }

    const badges = screen.getAllByTestId("ai-chat-tool-failed-badge");
    expect(badges).toHaveLength(2);
    for (const badge of badges) {
      expect(badge.textContent).toBe("Failed");
      expect(badge.className).toContain("text-danger-text");
    }

    // Expanded result <pre> uses a subtle border cue rather than big red text.
    const resultPre = screen.getByText("Command exited with code 1");
    expect(resultPre.className).not.toContain("text-danger-text");
    expect(resultPre.className).toContain("border-danger/40");
  });

  it("keeps standalone AiChatMessage tool row text neutral on failure (#Q5623)", () => {
    wrap(
      <AiChatMessage
        item={{
          id: "m1",
          role: "tool",
          name: "Bash",
          content: "",
          isError: true,
        }}
      />,
    );

    const row = screen.getByTestId("ai-chat-tool");
    expect(row.className).not.toContain("text-danger-text");
    expect(row.textContent).toContain("Bash failed");
    const icon = row.querySelector("svg");
    expect(icon?.getAttribute("class")).toContain("text-danger-text");
  });
});

describe("AiChatToolTrace renderToolDetail", () => {
  afterEach(() => {
    cleanup();
  });

  it("draws a step's detail as the app does, with or without a drawer, and keeps the text of the others", () => {
    const opened: string[] = [];
    wrap(
      <AiChatToolTrace
        defaultOpen
        tools={[
          {
            id: "s1",
            name: "Read",
            state: "done",
            kind: "read",
            detail: "a.ts",
          },
          {
            id: "s2",
            name: "Edit",
            state: "done",
            kind: "edit",
            detail: "b.ts",
            result: "The file was updated.",
          },
          {
            id: "s3",
            name: "Bash",
            state: "done",
            kind: "shell",
            detail: "yarn test",
          },
        ]}
        renderToolDetail={(step) =>
          step.kind === "shell" ? undefined : (
            <button type="button" onClick={() => opened.push(step.detail!)}>
              Open {step.detail}
            </button>
          )
        }
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open a.ts" }));
    fireEvent.click(screen.getByRole("button", { name: "Open b.ts" }));
    expect(opened).toEqual(["a.ts", "b.ts"]);
    expect(screen.getAllByTestId("ai-chat-tool")[2]!.textContent).toContain(
      "yarn test",
    );
  });
});

describe("AiChatMessage notice", () => {
  afterEach(() => {
    cleanup();
  });

  it("draws a user line the app posted for an event as a compact notice, not a bubble", () => {
    wrap(
      <AiChatMessage
        item={{
          id: "n1",
          role: "user",
          content: "Lore woke this session.",
          notice: "Woken: check the deploy",
        }}
      />,
    );
    expect(screen.getByTestId("ai-chat-notice").textContent).toBe(
      "Woken: check the deploy",
    );
    expect(screen.queryByTestId("ai-chat-user")).toBeNull();
  });

  it("limits a long notice to the thread's width, whole in its title (#Q6435)", () => {
    const notice = `Woken: ${"check the deploy ".repeat(30)}`;
    wrap(
      <AiChatMessage
        item={{ id: "n1", role: "user", content: "Lore woke it.", notice }}
      />,
    );
    // jsdom lays nothing out: the row sizes to its text (`self-center`), so
    // `max-w-full` is what gives `truncate` something to cut.
    const row = screen.getByTestId("ai-chat-notice");
    expect(row.className.split(" ")).toContain("max-w-full");
    const text = screen.getByTitle(notice.trim(), { exact: false });
    expect(text.className.split(" ")).toContain("truncate");
  });
});
