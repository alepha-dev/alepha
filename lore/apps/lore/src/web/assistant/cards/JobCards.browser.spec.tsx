import type { TraceStepCard } from "@lore/core/schemas";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  ElementReferenceRegistry,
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
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { AppI18n } from "../../AppI18n.ts";
import { useJobAskCards } from "./useJobAskCards.tsx";
import { useJobCommandCards } from "./useJobCommandCards.tsx";
import { useJobDiffCards } from "./useJobDiffCards.tsx";
import { useJobLoreCards } from "./useJobLoreCards.tsx";
import { useJobPlanCards } from "./useJobPlanCards.tsx";
import { useJobSummaryCards } from "./useJobSummaryCards.tsx";
import { useJobTestsCards } from "./useJobTestsCards.tsx";

const questReads: number[] = [];
const askAnswers: unknown[] = [];
let hostJob: Record<string, unknown> = {};
const stepReads: Array<{ jobId: string; ids: string }> = [];
let jobSteps: Record<string, unknown>[] = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake({
      getJob: async () => hostJob,
      getJobSteps: async (input: {
        params: { jobId: string };
        query: { ids: string };
      }) => {
        stepReads.push({ jobId: input.params.jobId, ids: input.query.ids });
        return { steps: jobSteps };
      },
      answerAssistantAsk: async (input: unknown) => {
        askAnswers.push(input);
        return { ok: true };
      },
      listQuestRefs: async (input: { query: { shortIds: string } }) =>
        input.query.shortIds
          .split(",")
          .map((id) => ({ shortId: Number(id), title: `Quest ${id}` })),
      listFolioRefs: async (input: { query: { shortIds: string } }) =>
        input.query.shortIds
          .split(",")
          .map((id) => ({ shortId: Number(id), title: `Folio ${id}` })),
      getQuestByShortId: async (input: { params: { shortId: number } }) => {
        questReads.push(input.params.shortId);
        return {
          shortId: input.params.shortId,
          title: "Add GET /api/ping",
          objectives: [
            { id: 0, title: "Route", completed: true },
            { id: 1, title: "Spec", completed: false },
          ],
        };
      },
    });
  }
}

class StubRoutes {
  home = $page({ path: "/", component: () => null });
}

const boot = async (permissions: string[] = ["machine:read"]) => {
  const alepha = Alepha.create()
    .with({ provide: LinkProvider, use: FakeLinkProvider })
    .with(AlephaLogger)
    .with(AlephaDateTime)
    .with(AlephaReact)
    .with(AlephaReactI18n)
    .with(AlephaReactRouter)
    .with(StubRoutes);
  alepha.inject(I18n);
  alepha.inject(AppI18n);
  const references = alepha.inject(ElementReferenceRegistry);
  ["quest", "folio"].forEach((kind, order) => {
    const path = `${kind}s`;
    references.register({
      kind,
      order,
      brokenKey: "folios.wikilink.broken.questNotFound",
      href: (slug, ref) => `/${slug}/${path}/${ref.number}`,
      match: (href, slug) =>
        new RegExp(`^/${slug}/${path}/(\\d+)$`).exec(href)?.[1],
      preview: () => null,
      useReferences: () => ({
        refs: [
          { number: 3, title: "Ping design" },
          { number: 6, title: "Add GET /api/ping" },
          { number: 7, title: "Quest 7" },
        ],
      }),
    });
  });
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
  folded?: boolean;
}) => {
  const renderer = props.use(props.context);
  const nodes: ReactNode[] = props.context.toolSteps.map((step) => (
    <div key={step.id} data-testid={`step-${step.id}`}>
      {renderer.renderForStep(step, { folded: props.folded ?? false })}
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
  folded = false,
) =>
  render(
    <AlephaContext.Provider value={alepha}>
      <Harness use={use} context={ctx} folded={folded} />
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
      // Show all reads the step whole from the job's log, in place (#Q5878).
      const showAll = screen.getByTestId("job-command-show-all");
      expect(showAll.tagName).toBe("BUTTON");
      expect(showAll.getAttribute("href")).toBeNull();
      stepReads.length = 0;
      jobSteps = [
        {
          id: "s1",
          name: "Bash",
          failed: true,
          output: Array.from({ length: 31 }, (_, i) => `line ${i + 1}`).join(
            "\n",
          ),
        },
      ];
      fireEvent.click(showAll);
      await waitFor(() =>
        expect(screen.getByTestId("job-card-full-output")).toBeTruthy(),
      );
      expect(stepReads).toEqual([{ jobId: "job-7", ids: "s1" }]);
      const full = screen.getByTestId("job-card-full-output");
      expect(full.textContent).toContain("line 1");
      expect(full.textContent).toContain("line 31");
      expect(screen.queryByTestId("job-command-footer")).toBeNull();
      expect(document.querySelector("a[href^='/acme/jobs/']")).toBeNull();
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

  describe("Folded trace (#Q5800)", () => {
    const shell = (id: string, exitCode: number): JobChildCardStep =>
      step(
        id,
        {
          type: "shell",
          command: `grep -rn needle-${id} .`,
          exitCode,
          outputTail: ["match"],
          outputLines: 1,
        },
        exitCode === 0 ? {} : { state: "failed" },
      );

    it("draws no card for the commands that succeeded, and keeps a failed one", async () => {
      const alepha = await boot();
      const steps = [
        ...Array.from({ length: 8 }, (_, i) => shell(`ok${i}`, 0)),
        shell("bad", 1),
      ];
      draw(alepha, useJobCommandCards, context(steps), true);
      const cards = screen.getAllByTestId("job-command-card");
      expect(cards).toHaveLength(1);
      expect(cards[0]!.getAttribute("data-state")).toBe("failed");
      expect(cards[0]!.textContent).toContain("needle-bad");
      await alepha.stop();
    });

    it("draws no card for a running command, a line of its run", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobCommandCards,
        context([
          shell("ok0", 0),
          step(
            "live",
            {
              type: "shell",
              command: "yarn build",
              outputTail: [],
              outputLines: 0,
            },
            { state: "running", startedAt: "2026-12-20T10:00:00.000Z" },
          ),
        ]),
        true,
      );
      expect(screen.queryAllByTestId("job-command-card")).toHaveLength(0);
      await alepha.stop();
    });

    it("draws every command's card once the trace is open", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobCommandCards,
        context([shell("ok0", 0), shell("ok1", 0), shell("bad", 1)]),
      );
      expect(screen.getAllByTestId("job-command-card")).toHaveLength(3);
      await alepha.stop();
    });

    it("keeps the Tests card while folded", async () => {
      const alepha = await boot(["machine:read", "code:read"]);
      draw(
        alepha,
        useJobTestsCards,
        context([
          step("t1", {
            type: "tests",
            command: "yarn vitest run",
            exitCode: 0,
            outputTail: [],
            outputLines: 10,
            passed: 2,
            failed: 0,
            skipped: 0,
            files: 1,
            failures: [],
          }),
        ]),
        true,
      );
      expect(screen.getByTestId("job-tests-card")).toBeTruthy();
      await alepha.stop();
    });
  });

  describe("Test result card (#Q5768)", () => {
    const failing: TraceStepCard = {
      type: "tests",
      command: "cd lore && yarn vitest run",
      exitCode: 1,
      outputTail: [],
      outputLines: 40,
      passed: 47,
      failed: 4,
      skipped: 2,
      files: 12,
      filesFailed: 1,
      failures: [
        {
          name: "PingController › GET /api/ping › returns an ISO timestamp",
          file: "lore/src/ping.spec.ts",
          line: 24,
          message:
            'AssertionError: expected 1 to be "2026"\n\nExpected: "2026"\nReceived: 1',
        },
        {
          name: "Other › fails too",
          file: "test/other.spec.ts",
          line: 8,
          project: "@lore/chat",
        },
      ],
    };

    it("draws the bar, the counts and each failing test with its file link", async () => {
      const alepha = await boot(["machine:read", "code:read"]);
      draw(
        alepha,
        useJobTestsCards,
        context([step("s1", failing, { state: "failed", durationMs: 5300 })], {
          branch: "q/6",
        }),
      );
      const card = screen.getByTestId("job-tests-card");
      expect(card.getAttribute("data-state")).toBe("failed");
      expect(card.textContent).toContain("Tests");
      expect(card.textContent).toContain("cd lore && yarn vitest run");
      expect(card.textContent).toContain("5.3s");
      const segments = screen
        .getByTestId("job-tests-bar")
        .querySelectorAll("[data-segment]");
      expect(
        [...segments].map((it) => it.getAttribute("data-segment")),
      ).toEqual(["passed", "failed", "skipped"]);
      expect(screen.getByTestId("job-tests-counts").textContent).toBe(
        "47 passed4 failed2 skipped12 files",
      );
      const failures = screen.getAllByTestId("job-tests-failure");
      expect(failures).toHaveLength(2);
      expect(failures[0]!.textContent).toContain(
        "PingController › GET /api/ping › returns an ISO timestamp",
      );
      const files = screen.getAllByTestId("job-tests-file");
      expect(files[0]!.textContent).toBe("ping.spec.ts:24");
      expect(files[0]!.getAttribute("href")).toBe(
        "/acme/code/blob/q/6/lore/src/ping.spec.ts#L24",
      );
      // A Vitest project's path is not the repository's: no link.
      expect(files[1]!.tagName).toBe("SPAN");
      expect(
        failures[0]!.querySelector("pre .text-success-text")?.textContent,
      ).toBe('Expected: "2026"');
      expect(
        failures[0]!.querySelector("pre .text-danger-text")?.textContent,
      ).toBe("Received: 1");
      expect(screen.getByTestId("job-tests-more").textContent).toBe(
        "and 2 more failures · show the full output",
      );
      // Every failure, read whole from the job's log in place (#Q5878).
      stepReads.length = 0;
      jobSteps = [
        {
          id: "s1",
          name: "Bash",
          output: "FAIL one\nFAIL two\nFAIL three\nFAIL four",
        },
      ];
      fireEvent.click(screen.getByTestId("job-tests-show-output"));
      await waitFor(() =>
        expect(screen.getByTestId("job-card-full-output")).toBeTruthy(),
      );
      expect(stepReads).toEqual([{ jobId: "job-1", ids: "s1" }]);
      expect(screen.getByTestId("job-card-full-output").textContent).toContain(
        "FAIL four",
      );
      expect(screen.getByTestId("job-tests-more").textContent).toBe(
        "and 2 more failures",
      );
      expect(screen.getByTestId("job-tests-files-passed").textContent).toBe(
        "11 files passed",
      );
      await alepha.stop();
    });

    it("collapses an all-green run to the header, the bar and the counts", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobTestsCards,
        context([
          step("s1", {
            ...failing,
            exitCode: 0,
            failed: 0,
            skipped: 0,
            filesFailed: 0,
            failures: [],
          }),
        ]),
      );
      expect(
        screen.getByTestId("job-tests-card").getAttribute("data-state"),
      ).toBe("passed");
      expect(screen.getByTestId("job-tests-counts").textContent).toBe(
        "47 passed12 files",
      );
      expect(screen.queryByTestId("job-tests-failure")).toBeNull();
      expect(screen.queryByTestId("job-tests-files-passed")).toBeNull();
      await alepha.stop();
    });

    it("reads red when the command failed after its tests passed", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobTestsCards,
        context([
          step(
            "s1",
            {
              ...failing,
              command: "yarn v",
              exitCode: 1,
              failed: 0,
              filesFailed: 0,
              failures: [],
              outputTail: ["error during build:", "Could not resolve ./x"],
            },
            { state: "failed" },
          ),
        ]),
      );
      expect(
        screen.getByTestId("job-tests-card").getAttribute("data-state"),
      ).toBe("failed");
      expect(screen.getByTestId("job-tests-output").textContent).toContain(
        "exit 1",
      );
      expect(screen.getByTestId("job-tests-output").textContent).toContain(
        "Could not resolve ./x",
      );
      await alepha.stop();
    });

    it("leaves a test command whose output did not parse to the Command card", async () => {
      const alepha = await boot();
      const steps = [
        step("s1", {
          type: "shell",
          command: "yarn test",
          exitCode: 127,
          outputTail: ["yarn: command not found"],
          outputLines: 1,
        }),
      ];
      draw(alepha, useJobTestsCards, context(steps));
      expect(screen.queryByTestId("job-tests-card")).toBeNull();
      cleanup();
      draw(alepha, useJobCommandCards, context(steps));
      expect(screen.getByTestId("job-command-card")).toBeTruthy();
      await alepha.stop();
    });
  });

  describe("Diff card (#Q5766)", () => {
    const editStep = (
      id: string,
      path: string,
      old: string,
      next: string,
      run: number,
      over: Partial<JobChildCardStep> = {},
    ) =>
      step(
        id,
        {
          type: "edit",
          path,
          hunks: [{ old, new: next }],
          added: 1,
          removed: old ? 1 : 0,
          edits: 1,
        },
        { name: "Edit", kind: "edit", detail: path, run, ...over },
      );

    it("draws a new file's diff with its path, pill, counts and Open link, 12 lines then more", async () => {
      const alepha = await boot(["machine:read", "code:read"]);
      const content = Array.from({ length: 19 }, (_, i) => `line ${i + 1}`)
        .join("\n")
        .concat("\n");
      draw(
        alepha,
        useJobDiffCards,
        context(
          [
            step(
              "s1",
              {
                type: "edit",
                path: "src/api/ping.ts",
                created: true,
                hunks: [{ old: "", new: content }],
                added: 19,
                removed: 0,
                edits: 1,
              },
              { name: "Write", kind: "edit", run: 0 },
            ),
          ],
          { branch: "q/6" },
        ),
      );
      const card = screen.getByTestId("job-diff-card");
      expect(screen.getByTestId("job-diff-path").textContent).toBe(
        "src/api/ping.ts",
      );
      expect(screen.getByTestId("job-diff-pill").textContent).toBe("new");
      expect(screen.getByTestId("job-diff-counts").textContent).toBe("+19 -0");
      expect(screen.getByTestId("job-diff-open").getAttribute("href")).toBe(
        "/acme/code/blob/q/6/src/api/ping.ts",
      );
      expect(card.querySelectorAll("tr[data-kind]")).toHaveLength(12);
      expect(screen.getByTestId("job-diff-more").textContent).toBe(
        "7 more lines",
      );
      fireEvent.click(screen.getByTestId("job-diff-more"));
      expect(card.querySelectorAll("tr[data-kind='add']")).toHaveLength(19);
      await alepha.stop();
    });

    it("folds consecutive edits of one file within a run, and collapses all but the run's latest file", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobDiffCards,
        context([
          editStep("e1", "src/a.ts", "x", "y", 0),
          step("r1", undefined, { name: "Read", kind: "read", run: 0 }),
          editStep("e2", "src/a.ts", "p", "q", 0),
          editStep("e3", "src/b.ts", "m", "n", 0),
          editStep("e4", "src/a.ts", "k", "l", 1),
          editStep("e5", "src/c.ts", "", "z", 1, { state: "failed" }),
        ]),
      );
      const cards = screen.getAllByTestId("job-diff-card");
      expect(cards.map((it) => it.getAttribute("data-path"))).toEqual([
        "src/a.ts",
        "src/b.ts",
        "src/a.ts",
      ]);
      // e1 and e2 fold into one card drawn under e2.
      expect(screen.getByTestId("step-e1").textContent).toBe("");
      expect(screen.getByTestId("step-e2").textContent).toContain("2 edits");
      // Run 0's latest file (b.ts) is open, a.ts collapsed; run 1's open.
      const toggles = screen.getAllByTestId("job-diff-toggle");
      expect(toggles.map((it) => it.getAttribute("aria-expanded"))).toEqual([
        "false",
        "true",
        "true",
      ]);
      // No Open link without code:read.
      expect(screen.queryByTestId("job-diff-open")).toBeNull();
      await alepha.stop();
    });

    it("says a cut diff is truncated and shows the full diff in place", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobDiffCards,
        context([
          step(
            "s1",
            {
              type: "edit",
              path: "src/big.ts",
              hunks: [],
              added: 400,
              removed: 2,
              edits: 1,
              truncated: true,
            },
            { name: "Edit", kind: "edit", run: 0 },
          ),
          // Past the message's card budget: the step kept its target only.
          step("s2", undefined, {
            name: "Write",
            kind: "edit",
            detail: "src/huge.ts",
            run: 0,
          }),
        ]),
      );
      const cards = screen.getAllByTestId("job-diff-card");
      expect(cards).toHaveLength(2);
      expect(cards[0]!.textContent).toContain("+400 -2");
      expect(
        cards[1]!.querySelector("[data-testid='job-diff-counts']"),
      ).toBeNull();
      const notes = screen.getAllByTestId("job-diff-truncated");
      expect(notes[0]!.textContent).toBe("Diff truncated · show the full diff");
      // No link back to the job page, which leads to this session (#Q5878).
      expect(notes[0]!.querySelector("a")).toBeNull();
      stepReads.length = 0;
      jobSteps = [
        {
          id: "s1",
          name: "Edit",
          path: "src/big.ts",
          hunks: [
            {
              old: "a\nb\n",
              new: Array.from({ length: 40 }, (_, i) => `n${i}`).join("\n"),
            },
          ],
          added: 40,
          removed: 2,
          edits: 1,
        },
      ];
      fireEvent.click(screen.getAllByTestId("job-diff-show-full")[0]!);
      await waitFor(() =>
        expect(screen.getAllByTestId("job-diff-truncated")).toHaveLength(1),
      );
      expect(stepReads).toEqual([{ jobId: "job-1", ids: "s1" }]);
      const first = screen.getAllByTestId("job-diff-card")[0]!;
      // Every line, past the card's first twelve.
      expect(first.textContent).toContain("n39");
      expect(first.querySelector("[data-testid='job-diff-more']")).toBeNull();
      await alepha.stop();
    });
  });

  describe("Plan card (#Q5765)", () => {
    const write = (
      id: string,
      todos: Array<{ content: string; status: string; activeForm?: string }>,
    ) =>
      step(id, { type: "todo", todos }, { name: "TodoWrite", kind: "other" });

    it("draws one card under the session with done, active and pending steps and the quest's objectives", async () => {
      const alepha = await boot(["machine:read", "quest:read"]);
      questReads.length = 0;
      const steps = [
        write("t1", [
          { content: "Add the route", status: "in_progress" },
          { content: "Write the spec", status: "pending" },
        ]),
        step("b1", undefined),
        write("t2", [
          { content: "Add the route", status: "completed" },
          {
            content: "Write the spec",
            status: "in_progress",
            activeForm: "Writing the spec",
          },
          { content: "Run yarn v", status: "pending" },
        ]),
      ];
      draw(alepha, useJobPlanCards, context(steps, { questNumber: 6 }));
      // Drawn once, after the items, not under any step.
      expect(screen.getAllByTestId("job-plan-card")).toHaveLength(1);
      expect(screen.getByTestId("step-t1").textContent).toBe("");
      expect(screen.getByTestId("step-t2").textContent).toBe("");
      expect(
        screen
          .getByTestId("after")
          .querySelector("[data-testid='job-plan-card']"),
      ).toBeTruthy();
      expect(screen.getByTestId("job-plan-count").textContent).toBe("1 of 3");
      const items = screen.getAllByTestId("job-plan-step");
      expect(items.map((it) => it.getAttribute("data-state"))).toEqual([
        "done",
        "active",
        "pending",
      ]);
      expect(items[0]!.querySelector(".line-through")?.textContent).toBe(
        "Add the route",
      );
      expect(items[1]!.textContent).toBe("Writing the spec");
      await waitFor(() =>
        expect(screen.getByTestId("job-plan-objectives").textContent).toBe(
          "Objectives 1 of 2",
        ),
      );
      expect(questReads).toEqual([6]);
      await alepha.stop();
    });

    it("updates in place on a rewrite and collapses once every step is done", async () => {
      const alepha = await boot();
      const first = [
        write("t1", [
          { content: "Add the route", status: "completed" },
          { content: "Write the spec", status: "in_progress" },
        ]),
      ];
      const view = draw(alepha, useJobPlanCards, context(first));
      expect(screen.getByTestId("job-plan-count").textContent).toBe("1 of 2");
      expect(screen.queryByTestId("job-plan-objectives")).toBeNull();
      view.rerender(
        <AlephaContext.Provider value={alepha}>
          <Harness
            use={useJobPlanCards}
            context={context([
              ...first,
              write("t2", [
                { content: "Add the route", status: "completed" },
                { content: "Write the spec", status: "completed" },
              ]),
            ])}
          />
        </AlephaContext.Provider>,
      );
      expect(screen.getAllByTestId("job-plan-card")).toHaveLength(1);
      expect(screen.getByTestId("job-plan-count").textContent).toBe("2 of 2");
      expect(
        screen.getByTestId("job-plan-toggle").getAttribute("aria-expanded"),
      ).toBe("false");
      expect(screen.queryByTestId("job-plan-step")).toBeNull();
      await alepha.stop();
    });

    it("draws nothing without a task list", async () => {
      const alepha = await boot();
      draw(alepha, useJobPlanCards, context([step("b1", undefined)]));
      expect(screen.queryByTestId("job-plan-card")).toBeNull();
      await alepha.stop();
    });
  });

  describe("Lore item card (#Q5769)", () => {
    const lore = (id: string, card: Record<string, unknown>) =>
      step(id, { type: "lore", ...card } as TraceStepCard, {
        name: String(card.tool),
        kind: "mcp",
      });

    it("draws a status change with the real status names, the transition and the objectives", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobLoreCards,
        context([
          lore("a", {
            tool: "quest_accept",
            entity: "quest",
            number: 6,
            title: "Add GET /api/ping",
            status: "in_progress",
          }),
          lore("b", {
            tool: "quest_objective_set",
            entity: "quest",
            number: 6,
            objective: { id: 1, title: "Write the spec", completed: true },
            objectivesDone: 2,
            objectivesTotal: 2,
          }),
          lore("c", {
            tool: "quest_complete",
            entity: "quest",
            number: 6,
            title: "Add GET /api/ping",
            status: "landing",
          }),
        ]),
      );
      const done = screen.getByTestId("step-c");
      expect(
        done.querySelector("[data-testid='job-lore-ref']")?.textContent,
      ).toBe("#Q6");
      expect(
        done
          .querySelector("[data-testid='job-lore-ref']")
          ?.getAttribute("href"),
      ).toBe("/acme/quests/6");
      expect(done.textContent).toContain("Add GET /api/ping");
      expect(
        done.querySelector("[data-testid='job-lore-verb']")?.textContent,
      ).toBe("completed");
      expect(
        done.querySelector("[data-testid='job-lore-from']")?.textContent,
      ).toBe("in_progress");
      expect(
        done.querySelector("[data-testid='job-lore-to']")?.textContent,
      ).toBe("landing");
      expect(
        done.querySelector("[data-testid='job-lore-objectives']")?.textContent,
      ).toBe("Objectives 2 of 2");
      // One row (#Q5798): no second line under it, the pills at its end,
      // the verb said to screen readers only.
      const row = done.querySelector("[data-testid='job-lore-card']")!;
      expect(row.querySelector(":scope > div")).toBeNull();
      expect(row.className).toContain("items-center");
      expect(
        done.querySelector("[data-testid='job-lore-verb']")?.className,
      ).toBe("sr-only");
      expect(
        done.querySelector("[data-testid='job-lore-to']")?.parentElement
          ?.className,
      ).toContain("ms-auto");
      // The first card has no earlier one: its new status only.
      const accepted = screen.getByTestId("step-a");
      expect(
        accepted.querySelector("[data-testid='job-lore-from']"),
      ).toBeNull();
      expect(
        accepted.querySelector("[data-testid='job-lore-to']")?.textContent,
      ).toBe("in_progress");
      // The objective: ticked, struck through, its quest on the right.
      const objective = screen.getByTestId("step-b");
      expect(objective.querySelector(".line-through")?.textContent).toBe(
        "Write the spec",
      );
      expect(objective.textContent).toContain("#Q6");
      await alepha.stop();
    });

    it("draws a quest created with its tags, and reads a missing title", async () => {
      const alepha = await boot(["machine:read", "quest:read"]);
      draw(
        alepha,
        useJobLoreCards,
        context([
          lore("a", {
            tool: "quest_create",
            entity: "quest",
            number: 7,
            status: "todo",
            created: true,
            tags: ["needs-answer", "feat"],
          }),
        ]),
      );
      const card = screen.getByTestId("job-lore-card");
      expect(screen.getByTestId("job-lore-badge").textContent).toBe("New");
      expect(
        screen.getAllByTestId("job-lore-tag").map((it) => it.textContent),
      ).toEqual(["needs-answer", "feat"]);
      await waitFor(() =>
        expect(screen.getByTestId("job-lore-title").textContent).toBe(
          "Quest 7",
        ),
      );
      expect(card.textContent).toContain("#Q7");
      await alepha.stop();
    });

    it("draws a folio edited or created, and nothing for a read or another tool", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobLoreCards,
        context([
          lore("a", {
            tool: "folio_update",
            entity: "folio",
            number: 3,
            title: "Ping design",
          }),
          lore("b", {
            tool: "folio_create",
            entity: "folio",
            number: 4,
            title: "Ping outcome",
            created: true,
          }),
          lore("c", { tool: "quest_update", entity: "quest", number: 6 }),
          step("d", undefined, { name: "quest_get", kind: "mcp" }),
        ]),
      );
      const cards = screen.getAllByTestId("job-lore-card");
      expect(cards).toHaveLength(2);
      expect(
        screen.getAllByTestId("job-lore-badge").map((it) => it.textContent),
      ).toEqual(["Edited", "New"]);
      expect(cards[0]!.textContent).toContain("#F3");
      expect(cards[0]!.textContent).toContain("Ping design");
      await alepha.stop();
    });
  });

  describe("Ask card (#Q5764)", () => {
    const pending = {
      kind: "ask" as const,
      id: "11111111-1111-4111-8111-111111111111",
      messageId: "22222222-2222-4222-8222-222222222222",
      createdAt: "2026-12-20T10:00:00.000Z",
      input: {
        questions: [
          {
            question: "Should `GET /api/ping` return the commit?",
            options: [
              { label: "Timestamp only", description: "Keep it minimal." },
              { label: "Timestamp and commit", description: "Helps deploys." },
            ],
            recommended: "Timestamp and commit",
          },
          {
            question: "Cache it?",
            options: [{ label: "Yes" }, { label: "No" }],
          },
        ],
      },
    };
    const askStep = (over: Record<string, unknown> = {}) =>
      step("a1", undefined, {
        name: "ask",
        kind: "mcp",
        pending: { ...pending, ...over },
      });

    it("draws the questions with their options, Recommended, Other, and answers them together", async () => {
      const alepha = await boot();
      askAnswers.length = 0;
      draw(
        alepha,
        useJobAskCards,
        context([askStep()], { roomId: "room-1", canSteer: true }),
      );
      const card = screen.getByTestId("job-ask-card");
      expect(card.getAttribute("data-state")).toBe("waiting");
      expect(card.querySelector("code")?.textContent).toBe("GET /api/ping");
      expect(
        screen.getAllByTestId("job-ask-index").map((it) => it.textContent),
      ).toEqual(["1 of 2", "2 of 2"]);
      expect(screen.getByTestId("job-ask-paused").textContent).toMatch(
        /^Job paused · /,
      );
      expect(screen.getByTestId("job-ask-recommended").textContent).toBe(
        "Recommended",
      );
      const send = screen.getByTestId("job-ask-send") as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      const options = screen.getAllByTestId("job-ask-option");
      fireEvent.click(options[1]!);
      expect(options[1]!.getAttribute("aria-checked")).toBe("true");
      expect(send.disabled).toBe(true);
      // The second question answered in the member's own words.
      const others = screen.getAllByTestId("job-ask-other");
      fireEvent.change(others[1]!, { target: { value: "Only in production" } });
      await waitFor(() => expect(send.disabled).toBe(false));
      fireEvent.click(send);
      await waitFor(() => expect(askAnswers).toHaveLength(1));
      expect(askAnswers[0]).toMatchObject({
        params: {
          projectId: 7,
          roomId: "room-1",
          messageId: pending.messageId,
        },
        body: { answers: ["Timestamp and commit", "Only in production"] },
      });
      await alepha.stop();
    });

    it("is read-only for a member who may not steer the job", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobAskCards,
        context([askStep()], { roomId: "room-1", canSteer: false }),
      );
      expect(screen.getByTestId("job-ask-card")).toBeTruthy();
      expect(screen.queryByTestId("job-ask-send")).toBeNull();
      expect(screen.queryByTestId("job-ask-skip")).toBeNull();
      expect(screen.queryByTestId("job-ask-other")).toBeNull();
      await alepha.stop();
    });

    it("stays once answered, read-only, with the answers and who gave them", async () => {
      const alepha = await boot();
      draw(
        alepha,
        useJobAskCards,
        context(
          [
            askStep({
              decidedAt: "2026-12-20T10:02:00.000Z",
              decidedByName: "Dana",
              answers: ["Timestamp and commit", "No"],
            }),
          ],
          { roomId: "room-1", canSteer: true },
        ),
      );
      expect(
        screen.getByTestId("job-ask-card").getAttribute("data-state"),
      ).toBe("answered");
      expect(
        screen.getAllByTestId("job-ask-answer").map((it) => it.textContent),
      ).toEqual(["Timestamp and commit", "No"]);
      expect(screen.getByTestId("job-ask-by").textContent).toBe(
        "Answered by Dana",
      );
      expect(screen.queryByTestId("job-ask-option")).toBeNull();
      expect(screen.queryByTestId("job-ask-send")).toBeNull();
      await alepha.stop();
    });
  });
  describe("Job done card (#Q5809)", () => {
    const steps = (): JobChildCardStep[] => [
      step("e1", undefined, {
        name: "Edit",
        kind: "edit",
        detail: "/home/bay/bay-jobs/acme/job-1/src/ping.ts",
      }),
      step("e2", undefined, {
        name: "Write",
        kind: "edit",
        detail: "/home/bay/bay-jobs/acme/job-1/src/ping.spec.ts",
      }),
      step("e3", undefined, {
        name: "Edit",
        kind: "edit",
        detail: "/home/bay/bay-jobs/acme/job-1/src/ping.ts",
      }),
      step("t1", {
        type: "tests",
        command: "yarn vitest run",
        exitCode: 0,
        outputTail: [],
        outputLines: 4,
        passed: 12,
        failed: 0,
        skipped: 0,
        failures: [],
      } as TraceStepCard),
      step("g1", {
        type: "git",
        command: "git commit -m x && git push -u origin q/6",
        exitCode: 0,
        outputTail: [],
        outputLines: 2,
        commits: [{ sha: "abc1234", message: "feat: ping (#Q6)" }],
        branch: "q/6",
        pushed: true,
      } as TraceStepCard),
      step(
        "l1",
        {
          type: "lore",
          tool: "quest_complete",
          entity: "quest",
          number: 6,
          title: "Add GET /api/ping",
          status: "landing",
        } as TraceStepCard,
        { name: "quest_complete", kind: "mcp" },
      ),
    ];

    it("ends a completed job with its outcome, stats and what it produced, each count bringing its card into view", async () => {
      hostJob = {
        id: "job-1",
        projectId: 7,
        kind: "agent",
        status: "succeeded",
        input: {},
        queuedAt: "2026-12-20T10:00:00.000Z",
        startedAt: "2026-12-20T10:00:00.000Z",
        endedAt: "2026-12-20T10:12:30.000Z",
        turns: 42,
        inputTokens: 1200,
        outputTokens: 3400,
        costUsd: 1.234,
      };
      const focused: string[] = [];
      const alepha = await boot();
      draw(
        alepha,
        useJobSummaryCards,
        context(steps(), { focusStep: (id) => focused.push(id) }),
      );
      const card = await screen.findByTestId("job-summary-card");
      expect(card.getAttribute("data-outcome")).toBe("done");
      expect(screen.getByTestId("job-summary-outcome").textContent).toBe(
        "Job done",
      );
      expect(screen.getByTestId("job-summary-stats").textContent).toBe(
        `12m 30s · 42 turns · ${(1200).toLocaleString()} in · ${(3400).toLocaleString()} out · $1.23`,
      );
      expect(screen.getByTestId("job-summary-files").textContent).toBe(
        "2 files edited",
      );
      expect(screen.getByTestId("job-summary-commits").textContent).toBe(
        "1 commit pushed to q/6",
      );
      expect(screen.getByTestId("job-summary-lore").textContent).toBe(
        "1 Lore item changed",
      );
      expect(screen.getByTestId("job-summary-tests").textContent).toBe(
        "Tests: 12 passed",
      );
      fireEvent.click(screen.getByTestId("job-summary-commits"));
      fireEvent.click(screen.getByTestId("job-summary-files"));
      expect(focused).toEqual(["g1", "e1"]);
      await alepha.stop();
    });

    it("counts only the summarised job's steps in a resumed session, and Lore items per item (#Q5826)", async () => {
      hostJob = {
        id: "job-2",
        projectId: 7,
        kind: "agent",
        status: "succeeded",
        input: {},
        queuedAt: "2026-12-20T11:00:00.000Z",
        startedAt: "2026-12-20T11:00:00.000Z",
        endedAt: "2026-12-20T11:01:00.000Z",
      };
      const objective = (id: string, objectiveId: number) =>
        step(
          id,
          {
            type: "lore",
            tool: "quest_objective_set",
            entity: "quest",
            number: 7,
            objective: { id: objectiveId, completed: true },
          } as TraceStepCard,
          { name: "quest_objective_set", kind: "mcp", jobId: "job-2" },
        );
      // The first run's steps, then the resumed run's: an edit of a file the
      // first run edited too, named by its absolute path and by its relative
      // one, and five objectives ticked on one quest then its completion.
      const toolSteps = [
        ...steps().map((it) => ({ ...it, jobId: "job-1" })),
        step("r1", undefined, {
          name: "Edit",
          kind: "edit",
          // Under a root that is no Bay job folder: only the session's
          // workspace tells it is `src/pong.ts`.
          detail: "/srv/runs/chat-s2/src/pong.ts",
          jobId: "job-2",
        }),
        step("r2", undefined, {
          name: "Edit",
          kind: "edit",
          detail: "src/pong.ts",
          jobId: "job-2",
        }),
        objective("o1", 1),
        objective("o2", 2),
        objective("o3", 3),
        objective("o4", 4),
        objective("o5", 5),
        step(
          "c7",
          {
            type: "lore",
            tool: "quest_complete",
            entity: "quest",
            number: 7,
            status: "landing",
          } as TraceStepCard,
          { name: "quest_complete", kind: "mcp", jobId: "job-2" },
        ),
      ];
      const alepha = await boot();
      draw(
        alepha,
        useJobSummaryCards,
        context(toolSteps, {
          hostJobId: "job-2",
          hostJobIds: ["job-1", "job-2"],
          workspace: "chat-s2",
        }),
      );
      await screen.findByTestId("job-summary-card");
      expect(screen.getByTestId("job-summary-files").textContent).toBe(
        "1 file edited",
      );
      expect(screen.getByTestId("job-summary-lore").textContent).toBe(
        "1 Lore item changed",
      );
      // The first run's commit and tests are not this job's.
      expect(screen.queryByTestId("job-summary-commits")).toBeNull();
      expect(screen.queryByTestId("job-summary-tests")).toBeNull();
      await alepha.stop();
    });

    it("draws no run time for a job cancelled while queued (#Q5826)", async () => {
      hostJob = {
        id: "job-1",
        projectId: 7,
        kind: "agent",
        status: "cancelled",
        input: {},
        queuedAt: "2026-12-20T10:00:00.000Z",
        endedAt: "2026-12-20T10:20:00.000Z",
      };
      const alepha = await boot();
      draw(alepha, useJobSummaryCards, context([]));
      await screen.findByTestId("job-summary-card");
      expect(
        screen.queryByTestId("job-summary-stats")?.textContent ?? "",
      ).not.toContain("20m");
      await alepha.stop();
    });

    it("ends a failed job with its reason, and draws nothing while the job runs", async () => {
      hostJob = {
        id: "job-1",
        projectId: 7,
        kind: "agent",
        status: "failed",
        reason: "exit code 1",
        input: {},
        queuedAt: "2026-12-20T10:00:00.000Z",
        startedAt: "2026-12-20T10:00:00.000Z",
        endedAt: "2026-12-20T10:00:05.000Z",
      };
      const alepha = await boot();
      const running = draw(
        alepha,
        useJobSummaryCards,
        context([], { running: true }),
      );
      await act(async () => {});
      expect(screen.queryByTestId("job-summary-card")).toBeNull();
      running.unmount();

      draw(alepha, useJobSummaryCards, context([]));
      const card = await screen.findByTestId("job-summary-card");
      expect(card.getAttribute("data-outcome")).toBe("failed");
      expect(screen.getByTestId("job-summary-outcome").textContent).toBe(
        "Job failed",
      );
      expect(screen.getByTestId("job-summary-reason").textContent).toBe(
        "exit code 1",
      );
      expect(screen.getByTestId("job-summary-produced").textContent).toBe(
        "No file, commit or Lore item changed",
      );
      await alepha.stop();
    });

    it("shows the work its host kept on a job that did not fail, in the warning tone (#Q6058)", async () => {
      const alepha = await boot();
      const warning = "the worktree is kept: 2 unpushed commit(s)";
      for (const it of [
        { status: "succeeded", outcome: "done" },
        { status: "succeeded", outcome: "waiting", waiting: true },
        { status: "cancelled", outcome: "cancelled" },
      ]) {
        hostJob = {
          id: "job-1",
          projectId: 7,
          kind: "agent",
          status: it.status,
          waiting: it.waiting,
          warning,
          input: {},
          queuedAt: "2026-12-20T10:00:00.000Z",
          startedAt: "2026-12-20T10:00:00.000Z",
          endedAt: "2026-12-20T10:00:05.000Z",
        };
        const one = draw(alepha, useJobSummaryCards, context([]));
        const card = await screen.findByTestId("job-summary-card");
        expect(card.getAttribute("data-outcome")).toBe(it.outcome);
        const shown = screen.getByTestId("job-summary-warning");
        expect(shown.textContent).toBe(warning);
        expect(shown.className).toContain("text-warning-text");
        one.unmount();
        // The next case is the same job, read again.
        alepha.inject(QueryCache).invalidate(["job-session-host-job"]);
      }
      await alepha.stop();
    });

    it("says why a job failed in plain words, above the raw reason (#Q6031)", async () => {
      const alepha = await boot();
      const cases: Array<{ status: string; reason: string; why?: string }> = [
        {
          status: "failed",
          reason: "lost: its machine lost it",
          why: "The job was lost: its machine restarted, or no longer ran it. A prompt's run is continued once",
        },
        {
          status: "failed",
          reason: "out_of_credit: Credit balance is too low",
          why: "The job stopped: its agent account ran out of credit. Lore resumes it once the account works again",
        },
        {
          // Bay's own words come before the prefix.
          status: "failed",
          reason: "the agent exited with status 1: quota_exceeded: 402",
          why: "The job failed: the agent account's quota is exceeded",
        },
        {
          status: "failed",
          reason: "the agent exited with status 1: context_limit: too long",
          why: "The job failed: the model reached its context limit",
        },
        {
          status: "timed_out",
          reason: "the job ran past its 3600 s timeout",
          why: "The job ran past its timeout",
        },
        {
          // Stopped for its silence, not at its timeout.
          status: "timed_out",
          reason: "no output for 20 min, and none in the 10 min after",
        },
        { status: "failed", reason: "unfinished: #Q12 is in progress" },
      ];
      for (const it of cases) {
        hostJob = {
          id: "job-1",
          projectId: 7,
          kind: "agent",
          status: it.status,
          reason: it.reason,
          warning: "2 unpushed commits kept",
          input: {},
          queuedAt: "2026-12-20T10:00:00.000Z",
          startedAt: "2026-12-20T10:00:00.000Z",
          endedAt: "2026-12-20T10:00:05.000Z",
        };
        const one = draw(alepha, useJobSummaryCards, context([]));
        await waitFor(() =>
          expect(screen.getByTestId("job-summary-reason").textContent).toBe(
            it.reason,
          ),
        );
        expect(screen.queryByTestId("job-summary-why")?.textContent).toBe(
          it.why,
        );
        expect(screen.getByTestId("job-summary-warning").textContent).toBe(
          "2 unpushed commits kept",
        );
        one.unmount();
        // The next case is the same job, read again.
        alepha.inject(QueryCache).invalidate(["job-session-host-job"]);
      }
      await alepha.stop();
    });
  });
});
