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
});
