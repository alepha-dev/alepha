import { useToast } from "@alepha/ui";
import {
  currentProjectAtom,
  type BulkOutcome,
  settleBulk,
} from "@lore/core/web";
import { QueryCache, useAlepha, useClient } from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";

import type { QuestController } from "../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../api/schemas/questResourceSchema.ts";
import { currentAssignedQuestsAtom } from "../../atoms/currentAssignedQuestsAtom.ts";
import { currentQuestCountAtom } from "../../atoms/currentQuestCountAtom.ts";

/**
 * The quest transitions, plus the bookkeeping the two sidebar atoms
 * need, in one place.
 *
 * Three surfaces run these - the table, the detail view and the kanban
 * board - and each had grown its own partial answer to "what else changed".
 * The table refreshed the open count and forgot the assigned list; the view
 * updated the assigned list and forgot the count; the board did half of one
 * and none of the other. So the sidebar badge and the Quest Log lagged
 * behind whichever surface you happened to act from, until a navigation
 * re-ran the project loader and quietly corrected them.
 *
 * ## Which atom each transition moves, and why
 *
 * `currentAssignedQuestsAtom` is "not completed, and assigned to me", started
 * or not (`ProjectController.getProjectBySlug`, #E196). So accept, and an
 * assign to me, add; unassign, complete, and an assign of my quest to
 * somebody else remove; stop keeps it, refreshed - and **shelve does not touch it**: the server's own
 * query does not filter `shelvedAt`, so a shelved quest you hold is still
 * yours. Removing it here would make the atom disagree with the list the
 * next navigation fetches.
 *
 * `currentQuestCountAtom` is `OpenQuestScope`: not completed, not shelved,
 * and not a draft. So complete, shelve, unshelve, ready, draft and delete
 * move it, and accept and unassign do not.
 *
 * ## Why the count is refetched rather than adjusted
 *
 * A local `count - 1` would be wrong for a draft, which is not counted in the
 * first place (a shelved draft unshelves as a draft) - the caller cannot know
 * whether the quest it just moved was in the number without re-deriving it.
 * One request, on the transitions that actually move it. The table already
 * paid it; the other two now do too.
 *
 * Confirmation dialogs stay with the callers: the shelve warning needs the
 * questline, which the detail view already holds and the table has to fetch
 * on click, and folding that in would make the hook the worse of the two.
 *
 * ## Why these functions reject, and are not `useAction` runs
 *
 * The one exception to #E59's "every request through `useAction`": callers
 * compose these. The board accepts a quest and then moves it to a
 * sub-column, and the move must not go out after a failed accept. A `run()`
 * resolves `undefined` on failure instead of rejecting, so the move would be
 * sent anyway. Each caller runs these inside its own `useAction` handler,
 * which is where the failure is reported.
 */
export const useQuestMutations = (): QuestMutations => {
  const alepha = useAlepha();
  const questApi = useClient<QuestController>();
  const me = useAuth().user?.id;
  const toaster = useToast();
  const { tr } = useI18n();

  /**
   * The release the project's default caught this quest with, if it did.
   *
   * ⚠️ Read off the quest's own history rather than guessed from
   * `releaseId`. `QuestController.attachToDefaultRelease` pushes an
   * `updated` entry carrying `changes: [{ field: "release", to: tag }]`
   * stamped with the SAME instant as the completion, and only when it
   * actually attached - so an entry at `completedAt` is the server saying it
   * fired, where a non-null `releaseId` says nothing about who put it there.
   *
   * The tag, not an id: that is what the history entry carries and what the
   * toast has to print.
   */
  const caughtByDefault = (quest: QuestResource): string | undefined =>
    quest.history
      .filter((entry) => entry.at === quest.completedAt)
      .flatMap((entry) => entry.changes ?? [])
      .find((change) => change.field === "release" && !change.from)?.to;

  const dropFromAssigned = (id: number): void => {
    alepha.store.set(
      currentAssignedQuestsAtom,
      (alepha.store.get(currentAssignedQuestsAtom) ?? []).filter(
        (q) => q.id !== id,
      ),
    );
  };

  const addToAssigned = (quest: QuestResource): void => {
    const current = alepha.store.get(currentAssignedQuestsAtom) ?? [];
    // Guarded against a double-add: accepting from the board runs a second
    // request (the sub-column move) and a caller may re-run this path.
    if (current.some((q) => q.id === quest.id)) return;
    alepha.store.set(currentAssignedQuestsAtom, [...current, quest]);
  };

  /**
   * After an assign (#Q4823): the quest is in the list when it is now mine,
   * and out of it when it went to somebody else.
   */
  const trackAssign = (quest: QuestResource): void => {
    if (me && quest.acceptedBy === me) addToAssigned(quest);
    else dropFromAssigned(quest.id);
  };

  const refreshCount = async (): Promise<void> => {
    const projectId = alepha.store.get(currentProjectAtom)?.id;
    if (!projectId) return;
    // Swallowed: the badge is chrome. A transient failure must cost the
    // number, not the action the user just took successfully.
    await questApi
      .countOpenQuests({ params: { projectId } })
      .then(({ count }) => alepha.store.set(currentQuestCountAtom, { count }))
      .catch(() => null);
  };

  /**
   * Keep the browser quest cache (`["quest", projectId, shortId]`) and
   * questline cache (`["quest-line"]`) consistent after mutations made from
   * any surface (table, kanban, detail view, #Q4966).
   */
  const syncQuestCache = (quest: QuestResource): void => {
    const cache = alepha.inject(QueryCache);
    cache.set(["quest", quest.projectId, quest.shortId], quest);
    cache.invalidate(["quest-line"]);
  };

  const invalidateProjectQuests = (): void => {
    const cache = alepha.inject(QueryCache);
    const projectId = alepha.store.get(currentProjectAtom)?.id;
    if (projectId) {
      cache.invalidate(["quest", projectId]);
    }
    cache.invalidate(["quest-line"]);
  };

  // `settleBulk` used to be a local `settle` here. It moved to
  // `bulkOutcome.ts` when the Epics list grew the same selection bar
  // (feedback #2086) - the behaviour is unchanged, and the alias keeps the
  // call sites below reading as they did.
  const settle = settleBulk;

  return {
    // ⚠️ One `can` per transition, off the ACTION rather than a permission
    // string, so no surface repeats what `$ownsProject({ requires })` already
    // says. Three surfaces run these transitions - the table, the detail view
    // and the board - and each used to decide for itself what to offer; a
    // Viewer is only read-only if all three agree.
    can: {
      accept: questApi.acceptQuest.can(),
      unassign: questApi.unassignQuest.can(),
      complete: questApi.completeQuest.can(),
      markLanded: questApi.markQuestLanded.can(),
      requestReview: questApi.requestQuestReview.can(),
      approve: questApi.approveQuest.can(),
      requestChanges: questApi.requestQuestChanges.can(),
      shelve: questApi.shelveQuest.can(),
      unshelve: questApi.unshelveQuest.can(),
      hold: questApi.holdQuest.can(),
      unhold: questApi.unholdQuest.can(),
      ready: questApi.readyQuest.can(),
      draft: questApi.draftQuest.can(),
      remove: questApi.deleteQuest.can(),
      update: questApi.updateQuestById.can(),
    },
    accept: async (id) => {
      const quest = await questApi.acceptQuest({ params: { id } });
      addToAssigned(quest);
      syncQuestCache(quest);
      return quest;
    },
    assign: async (id, userId) => {
      // Starts nothing (#E196): a todo quest stays todo, assigned.
      const quest = await questApi.assignQuest({
        params: { id },
        body: { userId },
      });
      trackAssign(quest);
      syncQuestCache(quest);
      return quest;
    },
    unassign: async (id) => {
      // `unassignQuest` on the server (`abandonQuest` until #Q2269): it
      // clears `acceptedAt` / `acceptedBy` / the kanban column and pushes an
      // `unassigned` history event, and has never deleted anything.
      const quest = await questApi.unassignQuest({ params: { id } });
      dropFromAssigned(id);
      syncQuestCache(quest);
      return quest;
    },
    stop: async (id) => {
      // Back to todo, still theirs (#Q4872): the start goes, the assignee
      // and their reminder stay, so the quest stays in my list as up next.
      const quest = await questApi.unassignQuest({
        params: { id },
        query: { keepAssignee: true },
      });
      alepha.store.set(
        currentAssignedQuestsAtom,
        (alepha.store.get(currentAssignedQuestsAtom) ?? []).map((q) =>
          q.id === id ? quest : q,
        ),
      );
      syncQuestCache(quest);
      return quest;
    },
    complete: async (id, body) => {
      const quest = await questApi.completeQuest({ params: { id }, body });
      dropFromAssigned(id);
      syncQuestCache(quest);
      await refreshCount();
      // The third side of "make it visible". The record has the history
      // entry and an agent has `quest_complete`'s result; the person who
      // clicked Complete had nothing, and their work has just landed in a
      // release they did not name.
      const landed = caughtByDefault(quest);
      if (landed) {
        toaster.success(tr("quest.complete.landedIn", { args: [landed] }));
      }
      return quest;
    },
    markLanded: async (id) => {
      const quest = await questApi.markQuestLanded({ params: { id } });
      syncQuestCache(quest);
      await refreshCount();
      return quest;
    },
    requestReview: async (id, message) => {
      const quest = await questApi.requestQuestReview({
        params: { id },
        body: message ? { message } : {},
      });
      syncQuestCache(quest);
      return quest;
    },
    approve: async (id, message) => {
      const quest = await questApi.approveQuest({
        params: { id },
        body: message ? { message } : {},
      });
      dropFromAssigned(id);
      syncQuestCache(quest);
      await refreshCount();
      return quest;
    },
    requestChanges: async (id, reason) => {
      const quest = await questApi.requestQuestChanges({
        params: { id },
        body: { reason },
      });
      syncQuestCache(quest);
      return quest;
    },
    shelve: async (id) => {
      const quest = await questApi.shelveQuest({ params: { id } });
      syncQuestCache(quest);
      await refreshCount();
      return quest;
    },
    unshelve: async (id) => {
      const quest = await questApi.unshelveQuest({ params: { id } });
      syncQuestCache(quest);
      await refreshCount();
      return quest;
    },
    // Neither hold nor unhold touches `currentAssignedQuestsAtom` or the open
    // count, and that is the point rather than an omission: a hold suspends
    // work without unassigning it, and `OpenQuestScope` counts a quest that is
    // neither completed nor shelved - which a held one still is not.
    hold: async (id, reason, until) => {
      const quest = await questApi.holdQuest({
        params: { id },
        body: { reason, ...(until ? { until } : {}) },
      });
      syncQuestCache(quest);
      return quest;
    },
    unhold: async (id) => {
      const quest = await questApi.unholdQuest({ params: { id } });
      syncQuestCache(quest);
      return quest;
    },
    // Both move the open count (#E178): `OpenQuestScope` leaves a draft out,
    // so a draft marked ready joins it and a to-do quest marked draft
    // leaves it. Neither touches the assigned list: a draft is never
    // accepted, and only an unaccepted quest can become one.
    ready: async (id) => {
      const quest = await questApi.readyQuest({ params: { id } });
      syncQuestCache(quest);
      await refreshCount();
      return quest;
    },
    draft: async (id) => {
      const quest = await questApi.draftQuest({ params: { id } });
      syncQuestCache(quest);
      await refreshCount();
      return quest;
    },
    remove: async (id) => {
      await questApi.deleteQuest({ params: { id } });
      // A deleted quest leaves both: it is neither open nor anybody's.
      dropFromAssigned(id);
      invalidateProjectQuests();
      await refreshCount();
    },
    shelveMany: async (ids) => {
      const outcome = await settle(ids, (id, options) =>
        questApi.shelveQuest({ params: { id } }, options),
      );
      invalidateProjectQuests();
      await refreshCount();
      return outcome;
    },
    unshelveMany: async (ids) => {
      const outcome = await settle(ids, (id, options) =>
        questApi.unshelveQuest({ params: { id } }, options),
      );
      invalidateProjectQuests();
      await refreshCount();
      return outcome;
    },
    readyMany: async (ids) => {
      // One `readyQuest` per id: a quest its epic owns is refused on its
      // own, so the caller sends loose drafts only.
      const outcome = await settle(ids, (id, options) =>
        questApi.readyQuest({ params: { id } }, options),
      );
      invalidateProjectQuests();
      await refreshCount();
      return outcome;
    },
    removeMany: async (ids) => {
      const outcome = await settle(ids, (id, options) =>
        questApi.deleteQuest({ params: { id } }, options),
      );
      for (const id of outcome.done) {
        dropFromAssigned(id);
      }
      invalidateProjectQuests();
      await refreshCount();
      return outcome;
    },
    assignMany: async (ids, userId) => {
      // One `assignQuest` per id (#Q3714): a refusal (a rank that cannot
      // work quests, an epic not yet workable) is that row's alone.
      const outcome = await settle(ids, (id, options) =>
        questApi
          .assignQuest({ params: { id }, body: { userId } }, options)
          .then((quest) => {
            trackAssign(quest);
            return quest;
          }),
      );
      invalidateProjectQuests();
      return outcome;
    },
    attachToRelease: async (ids, releaseId) => {
      // A quest update carrying `releaseId`, the same write the quest rail
      // and the epic page make. No atom moves: membership in a release is
      // not part of the open count or the assigned list.
      const outcome = await settle(ids, (id, options) =>
        questApi.updateQuestById(
          { params: { id }, body: { releaseId } },
          options,
        ),
      );
      invalidateProjectQuests();
      return outcome;
    },
    refreshCount,
  };
};

export interface QuestMutations {
  /**
   * Whether the viewer's rank allows each transition, one flag per verb.
   *
   * Read off each action's own `can()`, which since epic #E39 answers for the
   * project currently open rather than for the application - so a Viewer gets
   * `false` everywhere and a Contributor gets `true` on the work.
   *
   * ⚠️ Not enforcement. The server's gate answers the real request; this only
   * stops a surface offering an action it knows will be refused.
   */
  can: {
    accept: boolean;
    unassign: boolean;
    complete: boolean;
    markLanded: boolean;
    requestReview: boolean;
    approve: boolean;
    requestChanges: boolean;
    shelve: boolean;
    unshelve: boolean;
    hold: boolean;
    unhold: boolean;
    ready: boolean;
    draft: boolean;
    remove: boolean;
    update: boolean;
  };
  accept: (id: number) => Promise<QuestResource>;
  /**
   * Hand a quest to a member, yourself included, without starting it
   * (#E196).
   */
  assign: (id: number, userId: string) => Promise<QuestResource>;
  unassign: (id: number) => Promise<QuestResource>;
  /**
   * Stop a started quest: back to `todo`, its assignee and their reminder
   * kept (`unassignQuest` with `keepAssignee`, #E196). The board's drag from
   * In progress to To do (#Q4872).
   */
  stop: (id: number) => Promise<QuestResource>;
  complete: (id: number, body: CompleteQuestBody) => Promise<QuestResource>;
  /**
   * Mark landed (#Q5099): clear a `landing` quest, which then completes.
   * Its pull request is left alone. Callers confirm first (`useMarkLanded`).
   */
  markLanded: (id: number) => Promise<QuestResource>;
  requestReview: (id: number, message?: string) => Promise<QuestResource>;
  approve: (id: number, message?: string) => Promise<QuestResource>;
  requestChanges: (id: number, reason: string) => Promise<QuestResource>;
  shelve: (id: number) => Promise<QuestResource>;
  unshelve: (id: number) => Promise<QuestResource>;
  /**
   * Block a quest on something outside itself. `reason` is required by the
   * server, and it is posted as a comment on the quest rather than stored on
   * a field, so an `@handle` in it reaches that person's inbox.
   */
  hold: (id: number, reason: string, until?: string) => Promise<QuestResource>;
  unhold: (id: number) => Promise<QuestResource>;
  /**
   * Mark a loose draft ready, or a loose to-do quest draft (#E178). Refused
   * server-side on a quest filed under an epic, whose status decides.
   */
  ready: (id: number) => Promise<QuestResource>;
  draft: (id: number) => Promise<QuestResource>;
  remove: (id: number) => Promise<void>;
  /**
   * The bulk forms of shelve, unshelve and delete: one call per id, all at
   * once, the atoms moved once for the whole batch, and every refusal
   * reported rather than thrown. The caller decides what to do with a
   * selection that mixes eligible and ineligible rows; these send what they
   * are given.
   */
  shelveMany: (ids: number[]) => Promise<BulkOutcome>;
  unshelveMany: (ids: number[]) => Promise<BulkOutcome>;
  removeMany: (ids: number[]) => Promise<BulkOutcome>;
  /**
   * Mark every id ready, each through `readyQuest`. A quest filed under an
   * epic is refused server-side, its epic's status deciding.
   */
  readyMany: (ids: number[]) => Promise<BulkOutcome>;
  /**
   * Assign every id to one member (#Q3714), each through `assignQuest`.
   */
  assignMany: (ids: number[], userId: string) => Promise<BulkOutcome>;
  /**
   * Attach every id to one release. Refused server-side for a published
   * release, which is why the caller only ever offers open ones.
   */
  attachToRelease: (ids: number[], releaseId: number) => Promise<BulkOutcome>;
  /**
   * Re-derive the open-quest badge. Exposed for the one caller that changes
   * the number without going through a transition here - the table's own
   * bulk paths.
   */
  refreshCount: () => Promise<void>;
}

/**
 * What closing a quest may carry: the summary of what was done, and a
 * reason per objective being closed without having been done.
 */
export interface CompleteQuestBody {
  message?: string;
  waive?: Array<{ objectiveId: number; reason: string }>;
}
