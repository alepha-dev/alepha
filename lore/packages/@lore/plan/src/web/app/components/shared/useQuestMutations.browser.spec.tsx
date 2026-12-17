import { projectFixture } from "@lore/core/testing";
import { currentProjectAtom, I18n } from "@lore/core/web";
import { renderHook } from "@testing-library/react";
import { $inject, Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { AlephaFake, FakeProvider } from "alepha/testing/faker";
import type { ReactNode } from "react";
import { describe, it } from "vitest";

import {
  type QuestResource,
  questResourceSchema,
} from "../../../../api/schemas/questResourceSchema.ts";
import { currentAssignedQuestsAtom } from "../../atoms/currentAssignedQuestsAtom.ts";
import { currentQuestCountAtom } from "../../atoms/currentQuestCountAtom.ts";
import { PlanI18n } from "../../services/PlanI18n.ts";
import { useQuestMutations } from "./useQuestMutations.ts";

/**
 * Stands in for the HTTP-backed `useClient<QuestController>()`. Same
 * substitution seam as `QuestDependencyPicker.browser.spec.tsx`
 * (`AGENTS.md`: never `vi.mock` / `vi.spyOn`).
 *
 * Quests are generated from the resource schema rather than hand-listed:
 * `currentAssignedQuestsAtom` validates on every `set`, and a fixture
 * written field-by-field turns each new required column into an unrelated
 * red test.
 *
 * `openCount` is what the server would answer next. These cases turn on the
 * badge being re-derived rather than decremented locally, so the fake has to
 * be able to disagree with any local arithmetic.
 */
class FakeLinkProvider extends LinkProvider {
  protected readonly faker = $inject(FakeProvider);

  openCount = 7;
  counted = 0;
  calls: string[] = [];

  public quest(id: number): QuestResource {
    return {
      ...this.faker.generate(questResourceSchema),
      id,
      shortId: id,
      projectId: 1,
      title: `Quest ${id}`,
    };
  }

  // matches the real client's own loose virtual-action shape
  override client(): any {
    const record = (name: string) => {
      const action = async (config: {
        params: { id: number };
      }): Promise<QuestResource> => {
        this.calls.push(`${name}:${config.params.id}`);
        return this.quest(config.params.id);
      };
      // ⚠️ Every virtual action carries `can()`, and the hook reads it for
      // each transition since epic #E39. A fake without it throws where the
      // real client answers.
      action.can = () => true;
      return action;
    };
    const assign = async (config: {
      params: { id: number };
      body: { userId: string };
    }): Promise<QuestResource> => {
      this.calls.push(`assign:${config.params.id}`);
      return {
        ...this.quest(config.params.id),
        acceptedBy: config.body.userId,
        acceptedAt: undefined,
      };
    };
    assign.can = () => true;
    const named: Record<string, unknown> = {
      assignQuest: assign,
      acceptQuest: record("accept"),
      unassignQuest: record("abandon"),
      completeQuest: record("complete"),
      shelveQuest: record("shelve"),
      unshelveQuest: record("unshelve"),
      deleteQuest: record("delete"),
      countOpenQuests: async () => {
        this.counted++;
        return { count: this.openCount };
      },
    };

    // ⚠️ A Proxy rather than a fixed map: the real virtual client answers for
    // EVERY action on the controller, and the hook now reads `can()` on one
    // this spec never calls (`updateQuestById`). A fixed map is a fake that
    // has to be edited every time the subject reads one more action, which is
    // how a spec starts failing for a reason it is not about.
    return new Proxy(named, {
      get: (target, prop: string) => target[prop] ?? record(prop),
    });
  }
}

/**
 * The table refreshed the open count and forgot the assigned list, the
 * detail view did the opposite, and the board did half of one and none of
 * the other - so the sidebar badge and the Quest Log lagged behind whichever
 * surface the reader happened to act from.
 *
 * These cases pin which atom each transition moves, which is the part that
 * is easy to get subtly wrong: shelve deliberately leaves the assigned list
 * alone, and accept deliberately leaves the count alone.
 */
const ME = "00000000-0000-4000-8000-0000000000f1";

describe("useQuestMutations", () => {
  const mount = async (assignedIds: number[] = []) => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaFake)
      // Before the modules that reach for it - a substitution after
      // `LinkProvider` has been instantiated is a `TooLateSubstitutionError`.
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      // ⚠️ Not optional, even though nothing here asserts on a string: since
      // #E48 `complete` says which release the project's default caught the
      // quest with, so the hook calls `useI18n`, and `useInject` on a started
      // container without the module is a `ContainerLockedError`.
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(PlanI18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const fake = alepha.inject(FakeLinkProvider);
    alepha.store.set(currentProjectAtom, projectFixture());
    alepha.store.set(currentUserAtom, { id: ME, roles: ["user"] });
    alepha.store.set(
      currentAssignedQuestsAtom,
      assignedIds.map((id) => fake.quest(id)),
    );
    alepha.store.set(currentQuestCountAtom, { count: 99 });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <AlephaContext.Provider value={alepha}>{children}</AlephaContext.Provider>
    );
    return {
      alepha,
      fake,
      assigned: () =>
        (alepha.store.get(currentAssignedQuestsAtom) ?? []).map((q) => q.id),
      count: () => alepha.store.get(currentQuestCountAtom)?.count,
      ...renderHook(() => useQuestMutations(), { wrapper }),
    };
  };

  it("adds to the Quest Log on accept, and leaves the badge alone", async ({
    expect,
  }) => {
    const ctx = await mount();

    await ctx.result.current.accept(5);

    expect(ctx.assigned()).toEqual([5]);
    // An accepted quest is still open, so the number did not move - and a
    // request that cannot change anything is not worth making.
    expect(ctx.count()).toBe(99);
    expect(ctx.fake.counted).toBe(0);
  });

  it("adds to the Quest Log an assign to me, and drops one handed to somebody else (#Q4823)", async ({
    expect,
  }) => {
    const ctx = await mount([6]);

    await ctx.result.current.assign(5, ME);
    expect(ctx.assigned()).toEqual([6, 5]);

    await ctx.result.current.assign(6, "00000000-0000-4000-8000-0000000000a1");
    expect(ctx.assigned()).toEqual([5]);
    // Assigning starts nothing, so the open count did not move.
    expect(ctx.fake.counted).toBe(0);
  });

  it("does not add the same quest twice", async ({ expect }) => {
    const ctx = await mount([5]);

    await ctx.result.current.accept(5);

    expect(ctx.assigned()).toEqual([5]);
  });

  it("drops from the Quest Log and re-derives the badge on complete", async ({
    expect,
  }) => {
    const ctx = await mount([5, 6]);
    ctx.fake.openCount = 4;

    await ctx.result.current.complete(5, {});

    expect(ctx.assigned()).toEqual([6]);
    // Re-derived, not decremented: 4 is what the server says, and a local
    // `99 - 1` would be wrong for any quest behind the draft-epic gate,
    // which was never in the number to begin with.
    expect(ctx.count()).toBe(4);
    expect(ctx.fake.counted).toBe(1);
  });

  it("drops from the Quest Log on unassign, and leaves the badge alone", async ({
    expect,
  }) => {
    const ctx = await mount([5]);

    await ctx.result.current.unassign(5);

    expect(ctx.assigned()).toEqual([]);
    expect(ctx.count()).toBe(99);
    expect(ctx.fake.counted).toBe(0);
  });

  it("leaves the Quest Log alone on shelve, and re-derives the badge", async ({
    expect,
  }) => {
    const ctx = await mount([5]);
    ctx.fake.openCount = 3;

    await ctx.result.current.shelve(5);

    // Deliberate: the server's own assigned-quests query filters on
    // `completedAt` and `acceptedBy`, never on `shelvedAt`. A shelved quest
    // you hold is still yours, and dropping it here would make the atom
    // disagree with the list the next navigation fetches.
    expect(ctx.assigned()).toEqual([5]);
    expect(ctx.count()).toBe(3);
  });

  it("re-derives the badge on unshelve", async ({ expect }) => {
    const ctx = await mount();
    ctx.fake.openCount = 8;

    await ctx.result.current.unshelve(5);

    expect(ctx.count()).toBe(8);
  });

  it("leaves both on delete", async ({ expect }) => {
    const ctx = await mount([5]);
    ctx.fake.openCount = 2;

    await ctx.result.current.remove(5);

    expect(ctx.assigned()).toEqual([]);
    expect(ctx.count()).toBe(2);
    expect(ctx.fake.calls).toEqual(["delete:5"]);
  });
});
