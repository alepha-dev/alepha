import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { AlephaEmail } from "alepha/email";
import { AlephaOrm } from "alepha/orm";
import { AlephaSecurity, type UserAccountToken } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import {
  EpicController,
  EpicReviewService,
  LorePlanApi,
} from "../src/api/index.ts";
import {
  createTestBot,
  createTestEpic,
  createTestProject,
  WorkTestEntities,
} from "../src/testing/index.ts";

/**
 * Epic reviews (#E121): the service under the two tables. Filing a review in
 * one call, per-epic numbering across reviews, answering, waiving and
 * overturning, the status lock, and an epic's deletion taking its reviews.
 */

interface TestContext {
  alepha: Alepha;
  service: EpicReviewService;
  repos: WorkTestEntities;
}

const setup = async (): Promise<TestContext> => {
  const alepha = Alepha.create({
    env: { LOG_LEVEL: "error", DATABASE_URL: ":memory:" },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with(LorePlanApi);
  const repos = alepha.inject(WorkTestEntities);
  alepha.inject(RuntimeViolationRecorder);
  await alepha.start();
  alepha.inject(RuntimeRulesProvider).options.coldStart = false;
  return { alepha, service: alepha.inject(EpicReviewService), repos };
};

const ownerToken = (project: { createdBy: string }): UserAccountToken => ({
  id: project.createdBy,
  roles: ["user"],
});

describe("EpicReviewService", () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setup();
  });

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const review = (title = "Which table?") => ({
    summary: "Two questions and a call.",
    items: [
      {
        kind: "question" as const,
        title,
        context: "The spec says X, the code says Y.",
        suggestions: [
          { label: "Take A", cost: "one table" },
          { label: "Take B", cost: "two tables" },
        ],
        recommended: 0,
      },
      {
        kind: "decision" as const,
        title: "Keep the old name.",
        context: "It ships.",
      },
      {
        kind: "change" as const,
        title: "Sharpened the quest.",
        target: { kind: "quest" as const, number: 12 },
      },
    ],
  });

  /**
   * Who filed and who answered (#Q5919): the bot, an answer dictated to one
   * included, and nobody's name but the member's own when they answer.
   */
  it("signs a review and an answer a bot records, and not a member's own", async ({
    expect,
  }) => {
    const project = await createTestProject(ctx.alepha);
    const epic = await createTestEpic(ctx.alepha, project);
    const owner = ownerToken(project);
    const bot = (handle: string) =>
      createTestBot(ctx.alepha, {
        projectId: project.id,
        userId: project.createdBy,
        bot: handle,
      });
    const reviewer = await bot("reviewer");
    const lore = await bot("lore");
    const two = {
      items: [review("One?").items[0]!, review("Two?").items[0]!],
    };
    await reviewer.run(() => ctx.service.create(epic, reviewer.user, two));
    await lore.run(() =>
      ctx.service.answer(epic, 1, lore.user, { suggestion: 1 }),
    );
    await ctx.service.answer(epic, 2, owner, { suggestion: 0 });

    const seen = await ctx.service.resultOf(epic, owner);
    const [filed] = seen.reviews;
    expect(filed).toMatchObject({
      createdBy: project.createdBy,
      createdByBot: { handle: "reviewer", jobId: reviewer.jobId },
    });
    const [dictated, own] = filed!.items;
    expect(dictated).toMatchObject({
      answeredBy: project.createdBy,
      answeredByBot: { handle: "lore", jobId: lore.jobId },
    });
    expect(own!.answeredBy).toBe(project.createdBy);
    expect(own!.answeredByBot).toBeUndefined();

    const anonymous = await ctx.service.resultOf(epic, undefined);
    expect(JSON.stringify(anonymous)).not.toContain(reviewer.jobId);
  });

  describe("create", () => {
    it("files a review with every item in one call, numbered from 1", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);

      const filed = await ctx.service.create(
        epic,
        ownerToken(project),
        review(),
      );

      expect(filed.review.summary).toBe("Two questions and a call.");
      expect(filed.review.createdBy).toBe(project.createdBy);
      expect(filed.items.map((item) => item.number)).toEqual([1, 2, 3]);
      expect(filed.items.map((item) => item.state)).toEqual([
        "open",
        undefined,
        undefined,
      ]);
      expect(filed.items[2]!.target).toEqual({ kind: "quest", number: 12 });
    });

    it("numbers items per epic, continuing across reviews", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      const other = await createTestEpic(ctx.alepha, project);

      await ctx.service.create(epic, undefined, review());
      const second = await ctx.service.create(epic, undefined, review());
      const elsewhere = await ctx.service.create(other, undefined, review());

      expect(second.items.map((item) => item.number)).toEqual([4, 5, 6]);
      expect(elsewhere.items.map((item) => item.number)).toEqual([1, 2, 3]);
    });

    it("files an empty review", async ({ expect }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project, {
        status: "ready",
      });

      const filed = await ctx.service.create(epic, undefined, { items: [] });

      expect(filed.items).toEqual([]);
      expect(await ctx.service.reviewsOf(epic.id)).toHaveLength(1);
    });

    it("reserves >10 review item numbers in one sequence call with no db.repeated-query violation (#Q5372)", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      const violations = ctx.alepha.inject(RuntimeViolationRecorder);
      const rules = ctx.alepha.inject(RuntimeRulesProvider);
      violations.clear();

      const first = await rules.runUnit(
        { kind: "request", route: "POST /mcp" },
        () =>
          ctx.service.create(epic, undefined, {
            summary: "Large review",
            items: Array.from({ length: 15 }, (_, index) => ({
              kind: "decision" as const,
              title: `Decision ${index + 1}`,
              context: "Context",
            })),
          }),
      );

      violations.expectNone();
      expect(first.items.map((item) => item.number)).toEqual(
        Array.from({ length: 15 }, (_, index) => index + 1),
      );

      const second = await ctx.service.create(epic, undefined, review());
      expect(second.items.map((item) => item.number)).toEqual([16, 17, 18]);
    });

    it("refuses a recommendation past the suggestions, writing nothing", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);

      await expect(
        ctx.service.create(epic, undefined, {
          items: [
            {
              kind: "question",
              title: "Which?",
              suggestions: [{ label: "A" }],
              recommended: 1,
            },
          ],
        }),
      ).rejects.toThrow("Item 1 of the review recommends suggestion 1");
      expect(await ctx.service.reviewsOf(epic.id)).toHaveLength(0);
    });

    it("refuses a target on anything but a change", async ({ expect }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);

      await expect(
        ctx.service.create(epic, undefined, {
          items: [
            {
              kind: "decision",
              title: "Done.",
              target: { kind: "epic", number: 1 },
            },
          ],
        }),
      ).rejects.toThrow("only a change names the quest or epic it touched");
    });
  });

  describe("the status lock", () => {
    for (const status of ["in_progress", "completed", "shelved"] as const) {
      it(`refuses filing and answering on a ${status} epic`, async ({
        expect,
      }) => {
        const project = await createTestProject(ctx.alepha);
        const epic = await createTestEpic(ctx.alepha, project, {
          status: "ready",
        });
        await ctx.service.create(epic, undefined, review());
        const locked = await ctx.repos.epics.updateById(epic.id, { status });

        await expect(
          ctx.service.create(locked, undefined, review()),
        ).rejects.toThrow(
          `Cannot file a review: Epic #E${epic.number} is ${status === "in_progress" ? "in progress" : status}`,
        );
        await expect(
          ctx.service.answer(locked, 1, undefined, { answer: "A" }),
        ).rejects.toThrow(`Cannot answer item 1: Epic #E${epic.number}`);
        expect((await ctx.service.get(locked, 1)).state).toBe("open");
      });
    }
  });

  describe("answer", () => {
    it("answers a question by suggestion, recording who and when", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      await ctx.service.create(epic, undefined, review());

      const result = await ctx.service.answer(epic, 1, ownerToken(project), {
        suggestion: 1,
      });

      expect(result.outcome).toBe("answered");
      expect(result.item.state).toBe("answered");
      expect(result.item.answer).toBe("Take B");
      expect(result.item.answerSuggestion).toBe(1);
      expect(result.item.answeredBy).toBe(project.createdBy);
      expect(result.item.answeredAt).toBeDefined();
      expect(await ctx.service.countOpen(epic.id)).toEqual({
        questions: 0,
        blockers: 0,
      });
    });

    it("answers a question with the owner's own text", async ({ expect }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      await ctx.service.create(epic, undefined, review());

      const result = await ctx.service.answer(epic, 1, undefined, {
        answer: "Neither: C.",
      });

      expect(result.item.answer).toBe("Neither: C.");
      expect(result.item.answerSuggestion).toBeUndefined();
    });

    it("waives a question, which leaves the log", async ({ expect }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      await ctx.service.create(epic, undefined, review());

      const result = await ctx.service.answer(epic, 1, undefined, {
        waive: true,
      });

      expect(result.outcome).toBe("waived");
      expect(result.item.state).toBe("waived");
      expect((await ctx.service.logOf(epic.id)).map((i) => i.number)).toEqual([
        2,
      ]);
    });

    it("overturns a decision with a new one naming it", async ({ expect }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      await ctx.service.create(epic, undefined, review());

      const result = await ctx.service.answer(epic, 2, ownerToken(project), {
        answer: "Rename it.",
      });

      expect(result.outcome).toBe("overturned");
      expect(result.item.replacedBy).toBe(4);
      expect(result.replacement?.number).toBe(4);
      expect(result.replacement?.replaces).toBe(2);
      expect(result.replacement?.title).toBe("Rename it.");
      expect(result.replacement?.createdBy).toBe(project.createdBy);
      expect((await ctx.service.logOf(epic.id)).map((i) => i.number)).toEqual([
        4,
      ]);

      await expect(
        ctx.service.answer(epic, 2, undefined, { answer: "Again." }),
      ).rejects.toThrow("item 4 already replaced it. Overturn item 4 instead.");
    });

    it("refuses to waive a decision or answer a change", async ({ expect }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      await ctx.service.create(epic, undefined, review());

      await expect(
        ctx.service.answer(epic, 2, undefined, { waive: true }),
      ).rejects.toThrow("it is a decision");
      await expect(
        ctx.service.answer(epic, 3, undefined, { answer: "No." }),
      ).rejects.toThrow("it is a change the review made");
    });

    it("refuses an answer that is not exactly one thing", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      await ctx.service.create(epic, undefined, review());

      await expect(ctx.service.answer(epic, 1, undefined, {})).rejects.toThrow(
        "exactly one of",
      );
      await expect(
        ctx.service.answer(epic, 1, undefined, { answer: "A", waive: true }),
      ).rejects.toThrow("exactly one of");
      await expect(
        ctx.service.answer(epic, 1, undefined, { suggestion: 5 }),
      ).rejects.toThrow("there is no suggestion 5");
      await expect(
        ctx.service.answer(epic, 99, undefined, { answer: "A" }),
      ).rejects.toThrow(`Epic #E${epic.number} has no review item 99.`);
    });
  });

  describe("counts", () => {
    it("counts open questions per epic of a project in one read", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      const other = await createTestEpic(ctx.alepha, project);
      const quiet = await createTestEpic(ctx.alepha, project);
      await ctx.service.create(epic, undefined, review());
      await ctx.service.create(epic, undefined, review());
      await ctx.service.create(other, undefined, review());
      await ctx.service.answer(other, 1, undefined, { waive: true });

      const counts = await ctx.service.countOpenOfProject(project.id);

      expect(counts.get(epic.id)).toEqual({ questions: 2, blockers: 0 });
      expect(counts.has(other.id)).toBe(false);
      expect(counts.has(quiet.id)).toBe(false);
    });

    it("counts the reviews per epic of a project, and the list carries them", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const twice = await createTestEpic(ctx.alepha, project);
      const once = await createTestEpic(ctx.alepha, project);
      const never = await createTestEpic(ctx.alepha, project);
      // Another project's review must not leak into this one's counts.
      const elsewhere = await createTestProject(ctx.alepha);
      const foreign = await createTestEpic(ctx.alepha, elsewhere);
      await ctx.service.create(twice, undefined, review());
      await ctx.service.create(twice, undefined, review());
      await ctx.service.create(once, undefined, review());
      // Answered or not, a review was filed: the count is of reviews.
      await ctx.service.answer(once, 1, undefined, { waive: true });
      await ctx.service.create(foreign, undefined, review());

      const counts = await ctx.service.countReviewsOfProject(project.id);
      expect(counts.get(twice.id)).toBe(2);
      expect(counts.get(once.id)).toBe(1);
      expect(counts.has(never.id)).toBe(false);
      expect(counts.has(foreign.id)).toBe(false);
      expect(await ctx.service.countReviews(twice.id)).toBe(2);
      expect(await ctx.service.countReviews(never.id)).toBe(0);

      const listed = await ctx.alepha
        .inject(EpicController)
        .getEpics(
          { params: { projectId: project.id } },
          { user: ownerToken(project) },
        );
      expect(
        Object.fromEntries(listed.map((row) => [row.id, row.reviewCount])),
      ).toEqual({
        [twice.id]: 2,
        [once.id]: 1,
        [never.id]: 0,
      });
    });
  });

  /**
   * The `blocker` kind (#Q3634): a question's states, answered like one,
   * counted apart from questions.
   */
  describe("blockers", () => {
    it("opens a blocker, counts it apart, and answers it like a question", async ({
      expect,
    }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      const { items } = await ctx.service.create(epic, undefined, {
        summary: "One blocker, one question.",
        items: [
          { kind: "blocker", title: "The table it needs is gone." },
          { kind: "question", title: "Which name?" },
        ],
      });
      expect(items.map((item) => [item.kind, item.state])).toEqual([
        ["blocker", "open"],
        ["question", "open"],
      ]);

      expect(await ctx.service.countOpen(epic.id)).toEqual({
        questions: 1,
        blockers: 1,
      });
      expect(
        (await ctx.service.countOpenOfProject(project.id)).get(epic.id),
      ).toEqual({
        questions: 1,
        blockers: 1,
      });
      const result = await ctx.service.resultOf(epic, undefined);
      expect([result.openQuestions, result.openBlockers]).toEqual([1, 1]);

      const answered = await ctx.service.answer(
        epic,
        items[0]!.number,
        undefined,
        {
          answer: "Restore it first.",
        },
      );
      expect(answered.outcome).toBe("answered");
      expect(answered.item.state).toBe("answered");
      expect(ctx.service.inLog(answered.item)).toBe(true);
      expect(await ctx.service.countOpen(epic.id)).toEqual({
        questions: 1,
        blockers: 0,
      });
    });
  });

  describe("deleting an epic", () => {
    it("deletes its reviews and items before the epic", async ({ expect }) => {
      const project = await createTestProject(ctx.alepha);
      const epic = await createTestEpic(ctx.alepha, project);
      const kept = await createTestEpic(ctx.alepha, project);
      await ctx.service.create(epic, undefined, review());
      await ctx.service.create(kept, undefined, review());

      await ctx.alepha
        .inject(EpicController)
        .deleteEpic({ params: { id: epic.id } }, { user: ownerToken(project) });

      expect(
        await ctx.repos.epicReviews.count({ epicId: { eq: epic.id } }),
      ).toBe(0);
      expect(
        await ctx.repos.epicReviewItems.count({ epicId: { eq: epic.id } }),
      ).toBe(0);
      expect(
        await ctx.repos.epicReviewItems.count({ epicId: { eq: kept.id } }),
      ).toBe(3);
    });
  });
});
