import type { TraceStepCard } from "@lore/core/schemas";
import { projectFixture } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  type JobChildCardContext,
  type JobChildCardRenderer,
  type JobChildCardStep,
} from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import { useJobCommandCards } from "./useJobCommandCards.tsx";

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

const boot = async (permissions: string[] = ["machine:read"]) => {
  const alepha = Alepha.create()
    .with(AlephaLogger)
    .with(AlephaDateTime)
    .with(AlephaReact)
    .with(AlephaReactI18n)
    .with(AlephaReactRouter)
    .with(StubRoutes);
  alepha.inject(I18n);
  alepha.inject(AppI18n);
  await alepha.start();
  await alepha.inject(I18nProvider).setLang("en");
  alepha.store.set(
    currentProjectAtom,
    projectFixture({ id: 7, slug: "acme", permissions }),
  );
  return alepha;
};

const context = (
  toolSteps: JobChildCardStep[],
  over: Partial<JobChildCardContext> = {},
): JobChildCardContext => ({
  projectId: 7,
  projectSlug: "acme",
  hostJobId: "job-1",
  hostJobIds: ["job-1"],
  running: false,
  toolSteps,
  ...over,
});

/**
 * Draws what a registry entry renders for each step, as `AiChatPanel` would
 * under each trace step, then its fallback.
 */
const Harness = (props: {
  use: (context: JobChildCardContext) => JobChildCardRenderer;
  context: JobChildCardContext;
}) => {
  const renderer = props.use(props.context);
  const nodes: ReactNode[] = props.context.toolSteps.map((step) => (
    <div key={step.id} data-testid={`step-${step.id}`}>
      {renderer.renderForStep(step)}
    </div>
  ));
  return (
    <>
      {nodes}
      <div data-testid="after">{renderer.renderFallback()}</div>
    </>
  );
};

const draw = (
  alepha: Alepha,
  use: (context: JobChildCardContext) => JobChildCardRenderer,
  ctx: JobChildCardContext,
) =>
  render(
    <AlephaContext.Provider value={alepha}>
      <Harness use={use} context={ctx} />
    </AlephaContext.Provider>,
  );

const step = (
  id: string,
  card: TraceStepCard | undefined,
  over: Partial<JobChildCardStep> = {},
): JobChildCardStep => ({
  id,
  name: "Bash",
  state: "done",
  ...(card ? { card } : {}),
  ...over,
});

describe("Job session cards (#E245)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(() => {
    cleanup();
  });

  describe("Command card (#Q5767)", () => {
    it("draws a passed command as one collapsed line that expands on its tail", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobCommandCards,
        context([
          step(
            "s1",
            {
              type: "shell",
              command: "bun run lint\necho done",
              exitCode: 0,
              outputTail: ["Checked 12 files", "done"],
              outputLines: 2,
            },
            { durationMs: 3200 },
          ),
        ]),
      );
      const card = screen.getByTestId("job-command-card");
      expect(card.getAttribute("data-state")).toBe("passed");
      expect(card.textContent).toContain("$ bun run lint");
      expect(card.textContent).not.toContain("echo done");
      expect(screen.getByTestId("job-command-meta").textContent).toBe(
        "exit 0 · 3.2s",
      );
      expect(screen.queryByTestId("job-command-output")).toBeNull();
      expect(screen.queryByTestId("job-command-copy")).toBeNull();
      fireEvent.click(screen.getByTestId("job-command-toggle"));
      expect(screen.getByTestId("job-command-output").textContent).toContain(
        "Checked 12 files",
      );
      await alepha.stop();
    });

    it("draws a failed command expanded, with its last lines, Copy and Show all", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobCommandCards,
        context([
          step(
            "s1",
            {
              type: "shell",
              command: "yarn typecheck",
              exitCode: 2,
              outputTail: [
                "src/ping.ts:24:3 - error TS2322: Type 'number' is not assignable",
                "Found 1 error.",
              ],
              outputLines: 31,
            },
            { state: "failed", durationMs: 11_400, jobId: "job-7" },
          ),
        ]),
      );
      const card = screen.getByTestId("job-command-card");
      expect(card.getAttribute("data-state")).toBe("failed");
      expect(screen.getByTestId("job-command-meta").textContent).toBe(
        "exit 2 · 11s",
      );
      expect(screen.getByTestId("job-command-copy").textContent).toBe("Copy");
      const output = screen.getByTestId("job-command-output");
      expect(output.textContent).toContain("Found 1 error.");
      expect(output.querySelector(".text-muted-foreground")?.textContent).toBe(
        "src/ping.ts:24:3",
      );
      expect(output.querySelector(".text-danger-text")?.textContent).toBe(
        "error",
      );
      expect(screen.getByTestId("job-command-footer").textContent).toBe(
        "Last 2 of 31 lines",
      );
      expect(
        screen.getByTestId("job-command-show-all").getAttribute("href"),
      ).toBe("/acme/jobs/job-7");
      await alepha.stop();
    });

    it("reads failed when the exit code is unknown, and hides Show all without machine:read", async () => {
      const alepha = await boot([]);
      draw(
        alepha,
        useJobCommandCards,
        context([
          step(
            "s1",
            {
              type: "shell",
              command: "sleep 120; ls",
              outputTail: ["a", "b"],
              outputLines: 20,
            },
            { state: "failed", durationMs: 40 },
          ),
        ]),
      );
      expect(screen.getByTestId("job-command-meta").textContent).toBe(
        "failed · 40ms",
      );
      expect(screen.queryByTestId("job-command-show-all")).toBeNull();
      await alepha.stop();
    });

    it("counts up while the command runs", async () => {
      const alepha = await boot();
      const dateTime = alepha.inject(DateTimeProvider);
      dateTime.pause();
      const startedAt = new Date(dateTime.nowMillis() - 4000).toISOString();
      draw(
        alepha,
        useJobCommandCards,
        context([
          step(
            "s1",
            {
              type: "shell",
              command: "yarn v",
              outputTail: [],
              outputLines: 0,
            },
            { state: "running", startedAt },
          ),
        ]),
      );
      expect(screen.getByTestId("job-command-ring")).toBeTruthy();
      expect(screen.getByTestId("job-command-meta").textContent).toBe(
        "running · 4.0s",
      );
      await act(async () => {
        await dateTime.travel([2, "seconds"]);
      });
      expect(screen.getByTestId("job-command-meta").textContent).toBe(
        "running · 6.0s",
      );
      await alepha.stop();
    });

    it("draws nothing for a step without a shell card, nor for a git push that passed", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobCommandCards,
        context([
          step("s1", undefined, { name: "BashOutput" }),
          step("s2", {
            type: "git",
            command: "git push",
            exitCode: 0,
            outputTail: [],
            outputLines: 0,
            commits: [],
            pushed: true,
          }),
        ]),
      );
      expect(screen.queryByTestId("job-command-card")).toBeNull();
      await alepha.stop();
    });
  });
});
