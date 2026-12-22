import { DialogProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
} from "@lore/core/web";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { describe, it } from "vitest";

import type { EpicReviewAnswer } from "../../../../../api/schemas/epicReviewAnswerSchema.ts";
import type { EpicReviewItemResource } from "../../../../../api/schemas/epicReviewItemResourceSchema.ts";
import type { EpicReviewsResult } from "../../../../../api/schemas/epicReviewsResultSchema.ts";
import { PlanI18n } from "../../../services/PlanI18n.ts";
import ProjectEpicReview from "./ProjectEpicReview.tsx";

/**
 * Nothing here calls the API: the tab hands every answer to `onAnswer`.
 */
class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({});
  }
}

/**
 * The two pages a change item links to.
 */
class Routes {
  quest = $page({
    name: "projectQuest",
    path: "/:projectSlug/quests/:shortId",
    component: () => null,
  });
  epic = $page({
    name: "projectEpic",
    path: "/:projectSlug/epics/:epicNumber",
    component: () => null,
  });
}

const item = (fields: Record<string, unknown>) => ({
  id: Number(fields.number),
  reviewId: 1,
  epicId: 7,
  createdAt: "2026-11-08T10:00:00.000Z",
  updatedAt: "2026-11-08T10:00:00.000Z",
  context: "",
  suggestions: [],
  ...fields,
});

const reviews = {
  openQuestions: 1,
  reviews: [
    {
      id: 1,
      projectId: 1,
      epicId: 7,
      createdAt: "2026-11-08T10:00:00.000Z",
      summary: "One question, one call.",
      items: [
        item({
          number: 1,
          kind: "question",
          title: "Which table holds it?",
          state: "open",
          suggestions: [
            { label: "One table", cost: "a rebuild" },
            { label: "Two tables", cost: "a join" },
          ],
          recommended: 1,
        }),
        item({
          number: 2,
          kind: "question",
          title: "Notify the owner?",
          state: "answered",
          answer: "No.",
        }),
        item({ number: 3, kind: "decision", title: "Keep the name." }),
        item({
          number: 4,
          kind: "change",
          title: "Sharpened the quest.",
          target: { kind: "quest", number: 12 },
        }),
      ],
    },
  ],
} as unknown as EpicReviewsResult;

/**
 * The epic page's Review tab (#E121): the open questions answerable in
 * place, the decision log with an overturn, and the reviews with the changes
 * they made.
 */
describe("ProjectEpicReview", () => {
  const mount = async (
    props: {
      writable?: boolean;
      reviews?: EpicReviewsResult | null;
      discuss?: boolean;
      discussBusy?: boolean;
    } = {},
  ) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n)
      .with(I18n)
      .with(PlanI18n);
    alepha.inject(Routes);
    // A question's context renders through `LoreViewer` (#Q4577).
    alepha.inject(ElementReferenceRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 1, slug: "acme" } as never),
    );

    const answers: Array<[number, EpicReviewAnswer]> = [];
    const discussed: EpicReviewItemResource[] = [];
    const tree = (
      next: {
        reviews?: EpicReviewsResult | null;
        answering?: { number: number; answer: EpicReviewAnswer };
      } = {},
    ) => (
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <ProjectEpicReview
            epicId={7}
            reviews={
              next.reviews !== undefined
                ? next.reviews
                : props.reviews === undefined
                  ? reviews
                  : props.reviews
            }
            writable={props.writable ?? true}
            {...(next.answering ? { answering: next.answering } : {})}
            onAnswer={(number, answer) => answers.push([number, answer])}
            {...(props.discuss
              ? {
                  onDiscuss: (item: EpicReviewItemResource) =>
                    discussed.push(item),
                }
              : {})}
            discussBusy={props.discussBusy === true}
          />
        </DialogProvider>
      </AlephaContext.Provider>
    );
    const view = render(tree());
    return { alepha, view, answers, discussed, tree };
  };

  it("lists the open question with its number, suggestions and pick", async ({
    expect,
  }) => {
    const { alepha } = await mount();

    expect(await screen.findByText("Open questions (1)")).toBeDefined();
    const card = screen.getByTestId("epic-review-question-1");
    expect(card.textContent).toContain("Which table holds it?");
    expect(card.textContent).toContain("One table");
    expect(card.textContent).toContain("(a join)");
    expect(card.textContent).toContain("Recommended");

    await alepha.stop();
  });

  it("names the bot that filed the review and the one that recorded an answer (#Q5919)", async ({
    expect,
  }) => {
    const [review] = reviews.reviews;
    const { alepha } = await mount({
      reviews: {
        ...reviews,
        reviews: [
          {
            ...review!,
            createdByBot: {
              handle: "reviewer",
              name: "Reviewer",
              sprite: "reviewer",
            },
            items: review!.items.map((it) =>
              it.number === 2
                ? {
                    ...it,
                    answeredAt: "2026-11-08T11:00:00.000Z",
                    answeredByBot: {
                      handle: "lore",
                      name: "Lore",
                      sprite: "lore",
                    },
                  }
                : it,
            ),
          },
        ],
      },
    });

    expect(await screen.findByText("Reviewer")).toBeDefined();
    expect(screen.getByText(/Answered by/).textContent).toContain("Lore");

    await alepha.stop();
  });

  it("answers by suggestion and waives through onAnswer", async ({
    expect,
  }) => {
    const { alepha, answers } = await mount();

    const picks = await screen.findAllByRole("button", { name: "Take this" });
    fireEvent.click(picks[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Waive" }));

    expect(answers).toEqual([
      [1, { suggestion: 1 }],
      [1, { waive: true }],
    ]);

    await alepha.stop();
  });

  it("hides Discuss with Lore when Agents are off and never shows Take/Write and apply (#Q5718)", async ({
    expect,
  }) => {
    const { alepha } = await mount();

    await screen.findByText("Open questions (1)");
    expect(
      screen.queryByRole("button", { name: "Discuss with Lore" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Take this and apply" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Write and apply" }),
    ).toBeNull();

    await alepha.stop();
  });

  it("shows a single Discuss with Lore button per open question when Agents are enabled without answering (#Q5718)", async ({
    expect,
  }) => {
    const { alepha, answers, discussed } = await mount({ discuss: true });

    const discussButtons = await screen.findAllByRole("button", {
      name: "Discuss with Lore",
    });
    expect(discussButtons).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Take this" })).toHaveLength(
      2,
    );
    expect(
      screen.queryByRole("button", { name: "Take this and apply" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Write and apply" }),
    ).toBeNull();

    fireEvent.click(discussButtons[0]!);
    expect(discussed).toHaveLength(1);
    expect(discussed[0]!.number).toBe(1);
    expect(discussed[0]!.title).toBe("Which table holds it?");
    expect(answers).toEqual([]);

    await alepha.stop();
  });

  it("disables Discuss with Lore while the assistant is busy while Take this stays enabled (#Q5718)", async ({
    expect,
  }) => {
    const { alepha } = await mount({ discuss: true, discussBusy: true });

    const discussBtn = (await screen.findByRole("button", {
      name: "Discuss with Lore",
    })) as HTMLButtonElement;
    expect(discussBtn.disabled).toBe(true);
    for (const button of screen.getAllByRole("button", { name: "Take this" })) {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }

    await alepha.stop();
  });

  it("still offers read-only Discuss with Lore when Agents are enabled on a non-writable epic (#Q5718)", async ({
    expect,
  }) => {
    const { alepha, discussed } = await mount({
      discuss: true,
      writable: false,
    });

    const discussBtn = await screen.findByRole("button", {
      name: "Discuss with Lore",
    });
    expect(
      screen.queryByRole("button", { name: "Write an answer" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Waive" })).toBeNull();
    fireEvent.click(discussBtn);
    expect(discussed).toHaveLength(1);

    await alepha.stop();
  });

  it("shows an answer in flight on its own item only, the clicked control spinning (#Q4510)", async ({
    expect,
  }) => {
    const second = {
      ...reviews,
      reviews: [
        {
          ...reviews.reviews[0]!,
          items: [
            ...reviews.reviews[0]!.items,
            item({
              number: 6,
              kind: "question",
              title: "Ship it?",
              state: "open",
            }),
          ],
        },
      ],
    } as unknown as EpicReviewsResult;
    const { alepha, view, tree } = await mount({ reviews: second });
    await screen.findByTestId("epic-review-question-6");
    view.rerender(
      tree({ answering: { number: 1, answer: { suggestion: 1 } } }),
    );

    const first = screen.getByTestId("epic-review-question-1");
    const picks = [...first.querySelectorAll("button")].filter(
      (it) => it.textContent === "Take this",
    );
    expect(picks[1]!.getAttribute("aria-busy")).toBe("true");
    expect(picks[0]!.getAttribute("aria-busy")).not.toBe("true");
    expect(picks[0]!.hasAttribute("disabled")).toBe(true);
    // The other question is untouched.
    const other = screen.getByTestId("epic-review-question-6");
    for (const button of other.querySelectorAll("button")) {
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button.getAttribute("aria-busy")).not.toBe("true");
    }

    await alepha.stop();
  });

  it("keeps the tab mounted while answering, and collapses the answered item out of the open list (#Q4510)", async ({
    expect,
  }) => {
    const { alepha, view, tree } = await mount();
    const heading = await screen.findByText("Open questions (1)");
    const answered = {
      ...reviews,
      openQuestions: 0,
      reviews: [
        {
          ...reviews.reviews[0]!,
          items: reviews.reviews[0]!.items.map((it) =>
            it.number === 1 ? { ...it, state: "answered", answer: "Two" } : it,
          ),
        },
      ],
    } as unknown as EpicReviewsResult;
    view.rerender(tree({ reviews: answered }));

    // Same heading node, its count updated: the tab was never torn down.
    expect(heading.isConnected).toBe(true);
    expect(heading.textContent).toBe("Open questions (0)");
    // Drawn while it collapses, then gone.
    const card = screen.getByTestId("epic-review-question-1");
    expect(card.closest("[data-leaving]")).not.toBeNull();
    await waitFor(() =>
      expect(screen.queryByTestId("epic-review-question-1")).toBeNull(),
    );
    expect(screen.getByTestId("epic-review-log-1").textContent).toContain(
      "Two",
    );

    await alepha.stop();
  });

  it("keeps answered questions and standing decisions in the log", async ({
    expect,
  }) => {
    const { alepha } = await mount();

    expect(
      (await screen.findByTestId("epic-review-log-2")).textContent,
    ).toContain("No.");
    expect(screen.getByTestId("epic-review-log-3").textContent).toContain(
      "Keep the name.",
    );
    expect(screen.queryByTestId("epic-review-log-1")).toBeNull();
    expect(screen.getByRole("button", { name: "Overturn" })).toBeDefined();

    await alepha.stop();
  });

  it("lists each review with the changes it made, linked", async ({
    expect,
  }) => {
    const { alepha } = await mount();

    expect(await screen.findByText("One question, one call.")).toBeDefined();
    const link = screen.getByText("#Q12");
    expect(link.closest("a")?.getAttribute("href")).toContain(
      "/acme/quests/12",
    );

    await alepha.stop();
  });

  it("offers no control once the review set is read-only", async ({
    expect,
  }) => {
    const { alepha } = await mount({ writable: false });

    await screen.findByText("Open questions (1)");
    expect(screen.queryByRole("button", { name: "Waive" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Overturn" })).toBeNull();
    for (const pick of screen.getAllByRole("button", { name: "Take this" })) {
      expect(pick.hasAttribute("disabled")).toBe(true);
    }

    await alepha.stop();
  });

  it("lists open blockers ahead of questions, in red (#Q3634)", async ({
    expect,
  }) => {
    const withBlocker = {
      ...reviews,
      openBlockers: 1,
      reviews: [
        {
          ...reviews.reviews[0]!,
          items: [
            ...reviews.reviews[0]!.items,
            item({
              number: 5,
              kind: "blocker",
              title: "The table it needs is gone.",
              state: "open",
            }),
          ],
        },
      ],
    } as unknown as EpicReviewsResult;
    const { alepha, view } = await mount({ reviews: withBlocker });

    const cards = [
      ...view.container.querySelectorAll(
        '[data-testid^="epic-review-question-"]',
      ),
    ].map((card) => card.getAttribute("data-testid"));
    expect(cards).toEqual(["epic-review-question-5", "epic-review-question-1"]);
    expect(screen.getByTestId("epic-review-blocker-5").textContent).toBe(
      "Blocker",
    );
    expect(
      screen.getByText("Open blockers (1) and questions (1)"),
    ).toBeDefined();

    await alepha.stop();
  });

  /**
   * On a phone nothing in the tab may widen it past the screen (#Q4577): a
   * long token with no space (a URL's query string) wraps. jsdom does no layout, so this pins the classes
   * that hold it; the widths, and a code block scrolling inside its card, are
   * measured at 393px by the e2e `epic-review-mobile.spec.ts`.
   */
  it("keeps a long unbroken token from widening the tab (#Q4577)", async ({
    expect,
  }) => {
    const token = "Qf=2048&PO=737&PO=694&PO=739&PO=7754&PO=7755&PO=7756";
    const { alepha } = await mount({
      reviews: {
        ...reviews,
        reviews: reviews.reviews.map((review) => ({
          ...review,
          items: review.items.map((it) =>
            it.number === 1
              ? { ...it, title: `Which? ${token}`, context: `See ${token}` }
              : it,
          ),
        })),
      } as EpicReviewsResult,
    });

    await screen.findByText("Open questions (1)");
    // An `auto` grid track grows to its widest content: the open item's one
    // column is `minmax(0,1fr)`, and its child may shrink below its content.
    const wrapper = screen.getByTestId("epic-review-open-1");
    expect(wrapper.className).toContain("grid-cols-[minmax(0,1fr)]");
    expect(wrapper.firstElementChild?.className).toContain("min-w-0");

    for (const id of [
      "epic-review-title-1",
      "epic-review-context-1",
      "epic-review-log-2",
      "epic-review-log-3",
      "epic-review-filed-1",
    ]) {
      const node = screen.getByTestId(id);
      const wraps =
        node.className.includes("[overflow-wrap:anywhere]") ||
        !!node.querySelector(".\\[overflow-wrap\\:anywhere\\]");
      expect(wraps, id).toBe(true);
    }
    expect(screen.getByTestId("epic-review-title-1").className).toContain(
      "min-w-0",
    );

    await alepha.stop();
  });

  it("says when no review was ever filed", async ({ expect }) => {
    const { alepha } = await mount({
      reviews: { reviews: [], openQuestions: 0, openBlockers: 0 },
    });

    expect(
      await screen.findByText(/No review has been filed for this epic yet/),
    ).toBeDefined();

    await alepha.stop();
  });
});
