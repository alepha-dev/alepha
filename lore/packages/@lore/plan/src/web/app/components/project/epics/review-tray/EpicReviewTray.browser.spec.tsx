import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  ComposerTray,
  ComposerTrayRegistry,
  currentProjectAtom,
  I18n,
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
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { EpicReviewItemResource } from "../../../../../../api/schemas/epicReviewItemResourceSchema.ts";
import { PlanI18n } from "../../../../services/PlanI18n.ts";
import { WorkShell } from "../../../../shell/WorkShell.ts";

const itemOf = (
  over: Partial<EpicReviewItemResource>,
): EpicReviewItemResource =>
  ({
    id: over.number ?? 1,
    reviewId: 1,
    epicId: 50,
    number: 1,
    kind: "question",
    title: "Which table?",
    context: "The code has `quests` and `epics`.",
    suggestions: [
      { label: "A new table", cost: "one migration" },
      { label: "A column" },
    ],
    recommended: 0,
    state: "open",
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    ...over,
  }) as EpicReviewItemResource;

let items: EpicReviewItemResource[] = [];
let status = "ready";
let canAnswer = true;
let refused: number | undefined;
const answers: Array<{ number: number; body: unknown }> = [];

class FakeLinkProvider extends LinkProvider {
  override client(): any {
    return virtualClientFake(
      {
        getEpicByNumber: async (input: { params: { number: number } }) => ({
          id: 50,
          number: input.params.number,
          projectId: 7,
          title: "Epic 12",
          status,
        }),
        getEpicReviews: async () => ({
          reviews: [
            { id: 1, epicId: 50, items: items.map((it) => ({ ...it })) },
          ],
          openQuestions: 0,
          openBlockers: 0,
        }),
        answerEpicReviewItem: async (input: {
          params: { number: number };
          body: unknown;
        }) => {
          if (input.params.number === refused) throw new Error("refused");
          answers.push({ number: input.params.number, body: input.body });
          items = items.map((it) =>
            it.number === input.params.number
              ? { ...it, state: "answered" }
              : it,
          );
          return { item: {}, outcome: "answered" };
        },
      },
      { can: canAnswer },
    );
  }
}

/**
 * The review tray (#Q5880): an epic's open blockers and questions docked
 * above a conversation's composer, answered by picking options.
 */
describe("EpicReviewTray", () => {
  let alepha: Alepha | undefined;
  let sent: string[] = [];

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
    answers.length = 0;
    sent = [];
    status = "ready";
    canAnswer = true;
    refused = undefined;
  });

  const mount = async () => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    alepha.inject(ComposerTrayRegistry);
    alepha.inject(WorkShell);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(currentProjectAtom, projectFixture({ id: 7 }));
    render(
      <AlephaContext.Provider value={alepha}>
        <ComposerTray
          context={{
            projectId: 7,
            projectSlug: "acme",
            epicNumbers: [12],
            send: (text) => sent.push(text),
          }}
        />
      </AlephaContext.Provider>,
    );
  };

  /**
   * The items on screen, by their own number.
   */
  const shown = () =>
    [
      ...document.querySelectorAll("[data-testid^='epic-review-tray-item-']"),
    ].map((it) => it.getAttribute("data-testid")!.split("-").at(-1));
  const next = () =>
    fireEvent.click(screen.getByTestId("epic-review-tray-next-12"));
  const step = (position: number) =>
    screen.getByTestId(`epic-review-tray-step-${position}`);

  it("draws the open blockers, then the open questions, the recommended suggestion picked, Waive on questions only", async () => {
    items = [
      itemOf({ number: 3 }),
      itemOf({ number: 2, kind: "blocker", title: "No owner" }),
      itemOf({ number: 1, state: "answered" }),
      itemOf({ number: 4, kind: "decision", state: undefined }),
    ];
    await mount();
    const tray = await screen.findByTestId("epic-review-tray-12");
    expect(tray.textContent).toContain("Review of #E12");
    expect(tray.textContent).toContain("Open blockers (1) and questions (1)");
    // One at a time, the blocker first.
    expect(shown()).toEqual(["2"]);
    expect(
      screen.getByTestId("epic-review-tray-item-2").getAttribute("data-kind"),
    ).toBe("blocker");
    expect(screen.queryByTestId("epic-review-tray-waive-2")).toBeNull();
    next();
    expect(shown()).toEqual(["3"]);
    expect(
      screen
        .getByTestId("epic-review-tray-suggestion-3-0")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(tray.textContent).toContain("(one migration)");
    expect(screen.getByTestId("epic-review-tray-waive-3")).toBeTruthy();
    // The context folds.
    expect(screen.queryByTestId("epic-review-tray-context-3")).toBeNull();
    expect(screen.getByTestId("epic-review-tray-submit-12").textContent).toBe(
      "Submit (2)",
    );
  });

  it("records each item set through the review's action, posts one summary, and leaves an untouched item open", async () => {
    items = [
      itemOf({ number: 1 }),
      itemOf({ number: 2 }),
      itemOf({ number: 3, recommended: undefined }),
      itemOf({ number: 4 }),
    ];
    await mount();
    await screen.findByTestId("epic-review-tray-12");
    // 1: A as recommended. 2: B with words. 3: untouched. 4: waived.
    next();
    fireEvent.click(screen.getByTestId("epic-review-tray-suggestion-2-1"));
    fireEvent.change(screen.getByTestId("epic-review-tray-text-2"), {
      target: { value: "kept nullable" },
    });
    next();
    next();
    fireEvent.click(screen.getByTestId("epic-review-tray-waive-4"));
    expect(screen.getByTestId("epic-review-tray-submit-12").textContent).toBe(
      "Submit (3)",
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("epic-review-tray-submit-12"));
    });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(answers).toEqual([
      { number: 1, body: { suggestion: 0 } },
      { number: 2, body: { answer: "B. A column, with kept nullable" } },
      { number: 4, body: { waive: true } },
    ]);
    expect(sent[0]).toBe(
      "Answered on the review of #E12:\n1: A\n2: B, with kept nullable\n4: waived",
    );
    // Only the untouched item is left.
    await waitFor(() => expect(shown()).toEqual(["3"]));
    expect(screen.queryByTestId("epic-review-tray-step-1")).toBeNull();
  });

  it("drops an item answered elsewhere, and the tray once none is open", async () => {
    items = [itemOf({ number: 1 }), itemOf({ number: 2 })];
    await mount();
    await screen.findByTestId("epic-review-tray-step-2");
    items = items.map((it) =>
      it.number === 2 ? { ...it, state: "answered" } : it,
    );
    await act(async () => {
      alepha!.inject(QueryCache).invalidate(["epic-reviews"]);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("epic-review-tray-step-2")).toBeNull(),
    );
    expect(shown()).toEqual(["1"]);
    items = items.map((it) => ({ ...it, state: "answered" }));
    await act(async () => {
      alepha!.inject(QueryCache).invalidate(["epic-reviews"]);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("epic-review-tray-12")).toBeNull(),
    );
    expect(screen.getByTestId("composer-tray").children).toHaveLength(0);
  });

  it("moves between the items in any order, and keeps what was set on each (#Q6831)", async () => {
    items = [4, 6, 9].map((number) =>
      itemOf({ number, ...(number === 6 ? { recommended: undefined } : {}) }),
    );
    await mount();
    await screen.findByTestId("epic-review-tray-12");
    expect(shown()).toEqual(["4"]);
    expect(step(1).getAttribute("aria-current")).toBe("step");
    // Checked once seen: what is not on screen yet, Submit would not record.
    expect(step(1).getAttribute("aria-label")).toBe("Step 1 of 3, answered");
    expect(step(3).getAttribute("aria-label")).toBe("Step 3 of 3");
    expect(screen.queryByTestId("epic-review-tray-submit-12")).toBeNull();
    const back = screen.getByTestId("epic-review-tray-back-12");
    expect((back as HTMLButtonElement).disabled).toBe(true);
    write(4, "four");

    fireEvent.click(step(3));
    expect(shown()).toEqual(["9"]);
    expect(screen.queryByTestId("epic-review-tray-next-12")).toBeNull();
    // The one in between was never shown.
    expect(screen.getByTestId("epic-review-tray-submit-12").textContent).toBe(
      "Submit (2)",
    );
    fireEvent.click(back);
    expect(shown()).toEqual(["6"]);
    expect(step(2).getAttribute("data-answered")).toBeNull();
    write(6, "six");
    expect(step(2).getAttribute("data-answered")).toBe("true");
    fireEvent.click(step(1));
    expect(textOf(4)).toBe("four");
    fireEvent.click(step(2));
    expect(textOf(6)).toBe("six");
    expect(answers).toEqual([]);
  });

  it("does not submit on the second click of a double click on Next", async () => {
    items = [itemOf({ number: 1 }), itemOf({ number: 2 })];
    await mount();
    await screen.findByTestId("epic-review-tray-12");
    next();
    fireEvent.click(screen.getByTestId("epic-review-tray-submit-12"), {
      detail: 2,
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(answers).toEqual([]);
    expect(shown()).toEqual(["2"]);
  });

  it("presses once while Enter is held on Next", async () => {
    await mount();
    const next = await screen.findByTestId("epic-review-tray-next-12");
    // False when the press was refused, and the click with it.
    expect(fireEvent.keyDown(next, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(next, { key: "Enter", repeat: true })).toBe(false);
  });

  it("leaves a question nobody was shown open, and shows it after the submit", async () => {
    items = [1, 2, 3].map((number) => itemOf({ number }));
    await mount();
    await screen.findByTestId("epic-review-tray-12");
    fireEvent.click(step(3));
    fireEvent.click(screen.getByTestId("epic-review-tray-submit-12"));
    await waitFor(() => expect(shown()).toEqual(["2"]));
    expect(answers.map((it) => it.number)).toEqual([1, 3]);
  });

  it("keeps the member's place when an item before it, or the one on screen, is answered elsewhere", async () => {
    items = [1, 2, 3, 4].map((number) => itemOf({ number }));
    await mount();
    await screen.findByTestId("epic-review-tray-12");
    fireEvent.click(step(3));
    const answeredElsewhere = async (number: number) => {
      items = items.map((it) =>
        it.number === number ? { ...it, state: "answered" } : it,
      );
      await act(async () => {
        alepha!.inject(QueryCache).invalidate(["epic-reviews"]);
      });
    };
    await answeredElsewhere(1);
    await waitFor(() =>
      expect(screen.queryByTestId("epic-review-tray-step-4")).toBeNull(),
    );
    expect(shown()).toEqual(["3"]);
    expect(step(2).getAttribute("aria-current")).toBe("step");
    await answeredElsewhere(3);
    await waitFor(() => expect(shown()).toEqual(["4"]));
  });

  const write = (number: number, value: string) =>
    fireEvent.change(screen.getByTestId(`epic-review-tray-text-${number}`), {
      target: { value },
    });
  const textOf = (number: number) =>
    (
      screen.getByTestId(
        `epic-review-tray-text-${number}`,
      ) as HTMLTextAreaElement
    ).value;

  it("keeps what the member wrote on the items a failed submit did not record", async () => {
    items = [
      itemOf({ number: 1 }),
      itemOf({ number: 2 }),
      itemOf({ number: 3 }),
    ];
    refused = 2;
    await mount();
    await screen.findByTestId("epic-review-tray-12");
    write(1, "first");
    next();
    write(2, "second");
    next();
    write(3, "third");
    fireEvent.click(screen.getByTestId("epic-review-tray-submit-12"));

    await waitFor(() =>
      expect(screen.queryByTestId("epic-review-tray-step-3")).toBeNull(),
    );
    expect(answers.map((it) => it.number)).toEqual([1]);
    expect(sent).toHaveLength(1);
    expect(textOf(3)).toBe("third");
    fireEvent.click(step(1));
    expect(textOf(2)).toBe("second");
  });

  it("leaves alone an item somebody answered while the member was writing", async () => {
    items = [itemOf({ number: 1 }), itemOf({ number: 2 })];
    await mount();
    await screen.findByTestId("epic-review-tray-12");
    write(1, "mine");
    next();
    items = items.map((it) =>
      it.number === 2 ? { ...it, state: "answered" } : it,
    );
    fireEvent.click(screen.getByTestId("epic-review-tray-submit-12"));

    await waitFor(() =>
      expect(screen.queryByTestId("epic-review-tray-12")).toBeNull(),
    );
    expect(answers.map((it) => it.number)).toEqual([1]);
  });

  it("draws nothing for a member who cannot answer, or an epic past ready", async () => {
    items = [itemOf({ number: 1 })];
    canAnswer = false;
    await mount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByTestId("epic-review-tray-12")).toBeNull();
    cleanup();
    await alepha?.stop();
    canAnswer = true;
    status = "in_progress";
    await mount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByTestId("epic-review-tray-12")).toBeNull();
  });
});
