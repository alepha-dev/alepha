import { auditActor, auditScope } from "@lore/core/api";
import type { Project } from "@lore/core/schemas";
import { formatReference } from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DbEntityNotFoundError } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError } from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { workRelations } from "../relations/workRelations.ts";
import type { ReleaseCascade } from "../schemas/releaseCascadeSchema.ts";
import { DefaultReleaseService } from "./DefaultReleaseService.ts";
import { PlanAudits } from "./PlanAudits.ts";
import { QuestDraftService } from "./QuestDraftService.ts";
import { ReleaseCascadeService } from "./ReleaseCascadeService.ts";
import { ReleaseGateService } from "./ReleaseGateService.ts";
import { WorkEventSources } from "./WorkEventSources.ts";

/**
 * The action a caller is about to take on a quest, as the word the refusal
 * uses. The verbs that open or advance work share one message shape; the
 * verb is the only thing that differs between them.
 */
export type EpicWorkflowVerb =
  | "accept"
  | "assign"
  | "complete"
  | "unshelve"
  | "unhold";

/**
 * What a caller is about to do to an epic's quest set. `add` and `remove`
 * are the attach and detach paths; `delete` is `deleteQuest`, which is a
 * removal too, only louder, and gets its own wording so the message can
 * name shelve as the route.
 */
export type EpicPlanEdit =
  | { kind: "add" }
  | { kind: "remove"; quest: Pick<Quest, "shortId"> }
  | { kind: "delete"; quest: Pick<Quest, "shortId"> };

/**
 * The single place the epic workflow is written: which action is allowed in
 * which status, the words a refusal carries, and the two transitions no
 * person makes by hand.
 *
 * ## Four statuses, two of them automatic (#Q2223)
 *
 * `draft` and `ready` are set by hand, both ways, and they are the whole
 * of the manual surface. `in_progress` is written by the first quest of a
 * `ready` epic to be accepted or assigned ({@link startIfReady}), and
 * `completed` by the request that resolves its last open quest
 * ({@link completeIfResolved}). It replaced epic #31's Begin and Conclude
 * clicks, which carried no decision: the Work-on-it prompt told the agent to
 * make both itself.
 *
 * The status is still the permission, which is what epic #31 established and
 * this keeps: an agent told the status on every call worked epic #27 to 9 of
 * 9 while `planned` (today's `draft`), so a note is decoration and a refusal is information.
 * One service, so `QuestController`, `EpicController` and the MCP layer
 * cannot drift on the rules: duplicating a precondition across endpoints is
 * how the 13-endpoint bug happened (folio #20).
 *
 * A refusal is a product surface. An agent reads it and has to know what to
 * do next, so every message names the epic by its per-project number and
 * names the fix, except where the fix is somebody else's call: a `draft`
 * epic's refusal says it is not ready, and deliberately does not tell the
 * agent how to make it ready. All of them are `BadRequestError`, the same
 * 400 the questline gate in `acceptQuest` throws, so the wording reaches the
 * caller on every transport, MCP included.
 *
 * ## `shelved` (#E78)
 *
 * A fifth status, outside the two pairs above: the whole plan set aside.
 * `EpicController.shelveEpic` and `unshelveEpic` move it; while it holds,
 * every verb that opens work and every plan edit is refused here, and
 * `dependsOn` keeps blocking because the gate tests `completed`. Design in
 * folio #1365.
 *
 * ⚠️ **The epic's status writes its quests' draft, and nothing else of
 * them** (#Q4373, epic #E178). A `draft` epic's to-do quests carry
 * `draftAt`, a ready or in-progress epic's carry none, and every write of
 * it goes through `QuestDraftService`: `WorkEventSources.setEpicStatus` on
 * the manual edges, `EpicController.attachQuest` / `detachQuest` when a
 * quest moves, {@link unshelve} back to `draft`, and {@link sweep} when a
 * split write left the two apart. Two other carve-outs: the default
 * release on {@link startIfReady}, which writes `releaseId` and nothing else,
 * and the epic shelve, whose whole point is to shelve the quests themselves
 * (`EpicController.shelveEpic`, through `QuestShelvingService`).
 */
export class EpicWorkflowService {
  protected readonly eventSources = $inject(WorkEventSources);
  protected readonly epics = $repository(epics);
  protected readonly epicsWith = $repository(workRelations, "epics");
  protected readonly quests = $repository(quests);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly audits = $inject(PlanAudits);
  protected readonly cascade = $inject(ReleaseCascadeService);
  protected readonly drafts = $inject(QuestDraftService);
  /**
   * Where an epic ships when nobody said (#E48). Read when the epic starts,
   * and best effort: starting an epic must never fail over a planning
   * convenience.
   */
  protected readonly defaults = $inject(DefaultReleaseService);
  protected readonly releaseGate = $inject(ReleaseGateService);

  /**
   * The epic a quest belongs to, or `undefined` when it has none or the row
   * is gone. `quests.epicId` is `ON DELETE SET NULL`, so a physical delete
   * clears the column; a soft-deleted epic does not, and `findOne` respects
   * `deletedAt`, so it comes back as missing here. A missing epic row is
   * never a reason to refuse: the quest is loose, which is the most common
   * case of all. `QuestController.getQuestline` applies the same reading.
   */
  async epicOf(quest: Pick<Quest, "epicId">): Promise<Epic | undefined> {
    if (quest.epicId == null) return undefined;
    return await this.epics.findOne({ where: { id: { eq: quest.epicId } } });
  }

  /**
   * The epic a caller already read with {@link epicOf}, or a read of it
   * when it passed none (`undefined`). A quest action reads its epic once
   * and hands it to every rule below (#Q2637): `completeQuest` used to read
   * the same row four times. `null` is "read, and there is none".
   */
  protected async epicFor(
    quest: Pick<Quest, "epicId">,
    known: Epic | null | undefined,
  ): Promise<Epic | undefined> {
    if (known === null) return undefined;
    return known ?? (await this.epicOf(quest));
  }

  /**
   * You can work on a quest only if its epic is `ready` or `in_progress`.
   *
   * Called first thing by every action that opens or advances work: accept,
   * assign, complete, unshelve and unhold. Accept and complete are the
   * obvious two; the other three each touch work by another door
   * (assigning names an owner, unshelving turns a resolved quest back into
   * an open one, unholding turns a blocked one back into a workable one),
   * and none of them may reopen a completed or shelved epic.
   *
   * Shelve, hold and unassign are deliberately NOT gated: they move a quest
   * toward resolution or away from work, and shelving is the only exit for a
   * `todo` quest sitting in a `completed` epic from before this rule existed.
   *
   * Unshelve and unhold are also allowed while `draft` or `ready`.
   * Shelving, holding and their reversals there are edits to an open plan
   * ("out of scope" and "back in scope", "blocked" and "unblocked"), and a
   * plan that lets a quest be set aside but never brought back would be
   * asymmetric for no reason. They start nothing. What neither may do is
   * re-open work inside a `completed` epic.
   *
   * Assign is the third plan-only verb (#E196): it names who owns a quest
   * and starts nothing, so a draft or ready epic allows it with no start
   * gate. Only accept starts a quest.
   *
   * ⚠️ A `ready` epic is where the START is decided, so this is also where
   * `dependsOn` is checked: accepting or completing a quest of a
   * ready epic is what moves it to `in_progress`, and that move is refused
   * while the predecessor is not `completed`. The caller performs the move
   * with {@link startIfReady} once its own write has succeeded, so a refusal
   * further down (the questline gate, an unknown assignee) never leaves an
   * epic started with nothing accepted in it.
   *
   * Reported BEFORE the questline gate where both apply, because the epic
   * reason is usually fixed somewhere else first.
   */
  async assertQuestWorkable(
    quest: Pick<Quest, "shortId" | "epicId">,
    verb: EpicWorkflowVerb,
    known?: Epic | null,
  ): Promise<void> {
    const epic = await this.epicFor(quest, known);
    if (!epic || epic.status === "in_progress") return;

    // Plan-only verbs: they edit an open plan and start nothing. Assign joins
    // unshelve and unhold since #E196: it sets who owns the quest, never its
    // start, so it is allowed in a draft or ready epic with no start gate.
    const reopensPlan =
      verb === "unshelve" || verb === "unhold" || verb === "assign";

    if (epic.status === "draft") {
      if (reopensPlan) return;
      throw new BadRequestError(
        `Cannot ${verb} quest ${formatReference("quest", quest.shortId)}: Epic ${formatReference("epic", epic.number)} is a draft, and not ready for development yet.`,
      );
    }

    if (epic.status === "ready") {
      if (reopensPlan) return;
      await this.assertCanStart(epic, quest, verb);
      return;
    }

    // A shelved epic refuses every verb that opens work, unshelve and unhold
    // included (#E78): its quests come back together, with the epic, or the
    // `shelvedWithEpic` mark goes stale (folio #1365).
    if (epic.status === "shelved") {
      throw new BadRequestError(
        `Cannot ${verb} quest ${formatReference("quest", quest.shortId)}: Epic ${formatReference("epic", epic.number)} is shelved. Unshelve the epic first.`,
      );
    }

    // Landing (#Q5099): its work ended, its pull request has not merged.
    // Refused as completed is: a quest reopened inside it would move it
    // back, and only the merge hook's close rule may do that.
    throw new BadRequestError(
      `Cannot ${verb} quest ${formatReference("quest", quest.shortId)}: Epic ${formatReference("epic", epic.number)} is ${epic.status === "landing" ? "landing: its work is done and its pull request has not merged" : "completed"}. File this in a new epic.`,
    );
  }

  /**
   * A `ready` epic cannot start while its predecessor is not completed.
   *
   * This is the gate `epics.dependsOn` did not have on 2026-09-01 and has
   * since 2026-09-04; the column's own comment holds the record of both
   * decisions, and of why it moved from Begin to the start with #Q2223. One
   * lookup and not a graph walk, since an epic takes at most one predecessor;
   * cycles are refused on write by `EpicDependencyService`, which is a
   * different failure with a different message.
   *
   * A deleted predecessor is `ON DELETE SET NULL` and allows; a soft-deleted
   * one is missing here and allows too, for the reason {@link epicOf} gives.
   */
  protected async assertCanStart(
    epic: Pick<Epic, "number" | "dependsOn">,
    quest: Pick<Quest, "shortId">,
    verb: EpicWorkflowVerb,
  ): Promise<void> {
    if (epic.dependsOn == null) return;

    const predecessor = await this.epics.findOne({
      where: { id: { eq: epic.dependsOn } },
    });
    // Waits for `completed`, the merge, never `landing` (#Q5099, review
    // 24): the successor's branch is cut from a main that must hold the
    // predecessor's code. A dependant QUEST starts at landing, since the
    // quest gate reads `completedAt`.
    if (!predecessor || predecessor.status === "completed") return;

    throw new BadRequestError(
      predecessor.status === "landing"
        ? `Cannot ${verb} quest ${formatReference("quest", quest.shortId)}: Epic ${formatReference("epic", epic.number)} depends on Epic ${formatReference("epic", predecessor.number)}, which is landing: its work is done and its pull request has not merged yet.`
        : `Cannot ${verb} quest ${formatReference("quest", quest.shortId)}: Epic ${formatReference("epic", epic.number)} depends on Epic ${formatReference("epic", predecessor.number)}, which is not completed.`,
    );
  }

  /**
   * A quest enters or leaves an epic only while the epic is `draft` or
   * `ready`.
   *
   * Once the epic is `in_progress` the quest set is what was committed, and
   * once it is `completed` nothing moves at all. Whatever the quest's own
   * status: the review of epic #31 proposed letting a completed or shelved
   * quest through in any phase, since it carries no work, and the owner
   * declined it ("freeze for now"). One rule, no carve-out. If it is ever
   * wanted, it is one condition here.
   *
   * The `add` message is the one that teaches the workflow, so it names both
   * escape routes. `remove` and `delete` name shelve, which is what "this
   * quest will not be done" looks like inside a frozen plan.
   */
  assertPlanEditable(
    epic: Pick<Epic, "number" | "status">,
    edit: EpicPlanEdit,
  ): void {
    if (epic.status === "draft" || epic.status === "ready") return;

    // Shelved (#E78): no quest enters or leaves a parked plan, so that
    // unshelving brings back exactly what shelving set aside.
    if (epic.status === "shelved") {
      const subject =
        edit.kind === "add"
          ? "add a quest"
          : `${edit.kind} quest ${formatReference("quest", edit.quest.shortId)}`;
      throw new BadRequestError(
        `Cannot ${subject}: Epic ${formatReference("epic", epic.number)} is shelved. Unshelve the epic first.`,
      );
    }

    const frozen = epic.status === "in_progress";
    const phase = frozen
      ? "is in progress. Its plan is frozen."
      : epic.status === "landing"
        ? "is landing."
        : "is completed.";

    if (edit.kind === "add") {
      const fix = frozen
        ? " File this in a new epic, or add an objective to a quest already in it."
        : " File this in a new epic.";
      throw new BadRequestError(
        `Cannot add a quest: Epic ${formatReference("epic", epic.number)} ${phase}${fix}`,
      );
    }

    const fix = frozen ? " Shelve it instead." : "";
    throw new BadRequestError(
      `Cannot ${edit.kind} quest ${formatReference("quest", edit.quest.shortId)}: Epic ${formatReference("epic", epic.number)} ${phase}${fix}`,
    );
  }

  /**
   * {@link assertPlanEditable} for a caller that holds the quest and not the
   * epic: `deleteQuest`, which only knows the row it is about to remove.
   */
  async assertQuestDeletable(
    quest: Pick<Quest, "shortId" | "epicId">,
  ): Promise<void> {
    const epic = await this.epicOf(quest);
    if (!epic) return;
    this.assertPlanEditable(epic, { kind: "delete", quest });
  }

  /**
   * An epic is deleted while it is `draft` or `ready` (#Q2666), or
   * `shelved` with no completed quest (#Q3950).
   *
   * Deleting an epic deletes its quests, and that is the rule
   * {@link assertPlanEditable} already applies to deleting one quest out of
   * an epic, one level up. An `in_progress` epic holds started work and a
   * `completed` one is the record of shipped work (commits, changelog
   * entries): neither is a mis-created plan, so the refusal names shelving,
   * which keeps the record and takes the work out of the backlog.
   *
   * A `shelved` epic is a plan set aside, and deleting it is how one is
   * abandoned for good: its open quests were reset to to do by the shelve,
   * so they hold no work in progress. What it may still hold is a completed
   * quest, if it had started, and that is the record of shipped work a
   * completed epic is refused for: `completed` counts them, and one is
   * enough to refuse, naming how many.
   */
  assertEpicDeletable(
    epic: Pick<Epic, "number" | "status">,
    completed = 0,
  ): void {
    if (epic.status === "draft" || epic.status === "ready") return;

    const reference = formatReference("epic", epic.number);
    if (epic.status === "shelved") {
      if (completed === 0) return;
      throw new BadRequestError(
        `Cannot delete Epic ${reference}: it is shelved but holds ${completed} completed ${completed === 1 ? "quest" : "quests"}, the record of shipped work. Keep it shelved.`,
      );
    }
    if (epic.status === "completed" || epic.status === "landing") {
      throw new BadRequestError(
        `Cannot delete Epic ${reference}: it is ${epic.status}, and its quests are the record of shipped work.`,
      );
    }
    throw new BadRequestError(
      `Cannot delete Epic ${reference}: it is in progress, and deleting it would delete started work. Shelve the epic instead.`,
    );
  }

  /**
   * A review is filed, answered, waived or overturned only while the epic is
   * `draft` or `ready` (#E121, owner's call of 2026-11-08).
   *
   * The review set locks with the quest set: once work starts, the plan the
   * reviews argued about is the plan being worked, and a question still open
   * at that point stays open in the record, read-only. `subject` is the verb
   * phrase the refusal opens with ("file a review", "answer item 3").
   */
  assertReviewWritable(
    epic: Pick<Epic, "number" | "status">,
    subject: string,
  ): void {
    if (epic.status === "draft" || epic.status === "ready") return;

    const reference = formatReference("epic", epic.number);
    const why =
      epic.status === "in_progress"
        ? "is in progress, and its reviews are locked with its plan"
        : epic.status === "shelved"
          ? "is shelved, and its reviews are locked with its plan"
          : `is ${epic.status}, and its reviews are the record`;
    throw new BadRequestError(
      `Cannot ${subject}: Epic ${reference} ${why}. Reviews are written only while an epic is draft or ready.`,
    );
  }

  /**
   * The only status moves a person makes: `draft` to `ready` and back.
   *
   * `ready` to `draft` stays open because nothing has started: the epic
   * leaves `ready` on its own the moment a quest is accepted, so a ready
   * epic is by construction one nobody is working. Anything else is refused.
   * `in_progress` and `completed` are never a request's to ask for (the body
   * schema does not even offer them), and an epic that has left `ready` does
   * not come back: its plan is frozen, or it is the record.
   *
   * Asking for the status the epic already has never reaches this; the
   * controller answers it as a no-op first.
   */
  assertManualEdge(
    epic: Pick<Epic, "number" | "status">,
    to: "draft" | "ready",
  ): void {
    if (epic.status === "draft" && to === "ready") return;
    if (epic.status === "ready" && to === "draft") return;

    const move = `Cannot move Epic ${formatReference("epic", epic.number)} from ${epic.status} to ${to}.`;
    if (epic.status === "shelved") {
      throw new BadRequestError(`${move} It is shelved. Unshelve it first.`);
    }
    if (epic.status === "completed" || epic.status === "landing") {
      throw new BadRequestError(
        `${move} It is ${epic.status}. Create a new epic that depends on it.`,
      );
    }
    throw new BadRequestError(
      `${move} Work has started and its plan is frozen. Shelve what will not be done, or create a new epic.`,
    );
  }

  /**
   * Move a `ready` epic to `in_progress`, because one of its quests was just
   * accepted, assigned or completed.
   *
   * Called by the quest actions AFTER their own write, never before: the
   * check that may refuse the start ({@link assertCanStart}) already ran in
   * {@link assertQuestWorkable}, and writing the epic last means no refusal
   * later in the handler can leave a started epic with nothing started in
   * it. Answers `undefined`, and writes nothing, for a loose quest and for an
   * epic in any other status, so every caller can call it unconditionally.
   *
   * ⚠️ **The default release lands here**, where Begin used to attach it
   * (#E48). An epic that names no release takes the project's default when
   * work starts, and `ReleaseCascadeService` carries it down to every quest
   * of the epic that named none. Attaching at completion instead would
   * produce an epic that reads 0/0: its quests complete one at a time while
   * the epic still names no release, each stamped individually by
   * `QuestController.attachToDefaultRelease`, and the epic then completes
   * into a release holding none of its own work. Best effort: `openDefault`
   * answers `undefined` for a project with no default, for one whose default
   * has been published, and for a read that failed.
   *
   * The cascade runs AFTER the epic's own write, for the reason
   * `EpicController.updateEpic` gives: the other order can leave quests
   * pointing at a release the epic is not in. `previous` is `null`, and that
   * is load-bearing: the follower test
   * selects exactly the quests that name nothing, and a quest given an
   * explicit release while the epic was a draft keeps its own.
   */
  async startIfReady(
    quest: Pick<Quest, "shortId" | "epicId">,
    user: UserAccountToken | undefined,
    known?: Epic | null,
  ): Promise<ReleaseCascade | undefined> {
    const epic = await this.epicFor(quest, known);
    if (!epic || epic.status !== "ready") return undefined;
    return await this.start(epic, user, { quest: quest.shortId });
  }

  /**
   * Move a `ready` epic to `in_progress`, in ONE guarded statement (#Q2547).
   *
   * The status the caller read is re-checked by the UPDATE's own WHERE, so
   * two concurrent accepts cannot both start the epic: the loser matches no
   * row, and returns without cascading or logging. Only the winner carries
   * the release down and writes the audit.
   */
  protected async start(
    epic: Epic,
    user: UserAccountToken | undefined,
    metadata: Record<string, unknown>,
  ): Promise<ReleaseCascade | undefined> {
    const releaseId =
      epic.releaseId == null
        ? await this.startableDefault(epic.projectId)
        : undefined;

    let updated: Epic;
    try {
      updated = await this.epics.updateOne(
        { id: { eq: epic.id }, status: { eq: "ready" } },
        {
          status: "in_progress",
          startedAt: this.dt.nowISOString(),
          ...(releaseId != null ? { releaseId } : {}),
        },
      );
    } catch (error) {
      // Another request started it first.
      if (error instanceof DbEntityNotFoundError) return undefined;
      throw error;
    }

    const cascade =
      releaseId != null
        ? await this.cascade.toQuests(updated, null, releaseId)
        : undefined;

    await this.logStatus(epic, "in_progress", user, {
      ...metadata,
      ...(cascade ? { cascade } : {}),
    });

    return cascade;
  }

  /**
   * The default release an epic takes as it starts, unless that one still
   * waits for another to be published (#Q6321): taking it would leave the
   * epic started and the rest of its quests refused. Its quests then land in
   * the default one by one as they complete. Best effort, as the default is.
   */
  protected async startableDefault(
    projectId: number,
  ): Promise<number | undefined> {
    const release = await this.defaults.openDefault(projectId);
    if (!release || release.dependsOn == null) return release?.id;
    const blocked = await this.releaseGate
      .blockedReleases(projectId)
      .catch(() => undefined);
    return blocked && !blocked.has(release.id) ? release.id : undefined;
  }

  /**
   * Move an `in_progress` epic to `completed`, because the quest just
   * completed or shelved was its last open one.
   *
   * Every quest must be completed or shelved, because `completed` is
   * terminal: an open quest left inside a completed epic could never be
   * accepted again, in any epic. It is the rule `completeQuest` applies one
   * level down, where every objective must be ticked or waived, and shelving
   * is the epic-level equivalent of waiving. It used to be the precondition
   * of a Conclude click; the click only ever restated this count.
   *
   * An ACCEPTED quest counts as open: the state tested is "neither completed
   * nor shelved", not "not accepted".
   *
   * Only from `in_progress`. A `ready` epic whose quests all get shelved
   * stays `ready`, since nothing in it was ever worked, and its plan is still
   * open for a quest that will be. Called AFTER the quest's own write, so the
   * count sees it resolved; a no-op for anything that is not the last one.
   */
  async completeIfResolved(
    quest: Pick<Quest, "shortId" | "epicId">,
    user: UserAccountToken | undefined,
    known?: Epic | null,
    project?: Project,
  ): Promise<void> {
    const epic = await this.epicFor(quest, known);
    if (!epic || epic.status !== "in_progress") return;

    const to = await this.finish(epic, project);
    if (to) await this.logStatus(epic, to, user, { quest: quest.shortId });
  }

  /**
   * A `landing` epic whose last landing quest was cleared moves to
   * `completed` (#Q5099): by the merge hook, a person's pull request closed,
   * or Mark landed. One guarded statement, `NOT EXISTS` a landing quest, so
   * two clears at once complete it once. `completedAt` is kept: it is when
   * the work ended, and `epic.completed` already fired then.
   */
  async landIfCleared(
    epicId: number,
    user?: UserAccountToken,
  ): Promise<boolean> {
    const ids = await this.epics.updateMany(
      {
        id: { eq: epicId },
        status: { eq: "landing" },
        notExists: this.quests.subquery({
          epicId: { eq: epicId },
          landingAt: { isNotNull: true },
        }),
      },
      { status: "completed" },
    );
    if (ids.length === 0) return false;
    const epic = await this.epics.findById(epicId);
    if (epic) {
      await this.logStatus({ ...epic, status: "landing" }, "completed", user, {
        landed: true,
      });
    }
    return true;
  }

  /**
   * A `landing` epic one of whose quests was reopened, a job's pull request
   * closed unmerged (#Q5099), goes back to `in_progress`: its work is not
   * done. Its `completedAt` is cleared, as the quest's is.
   */
  async reopenLanding(epicId: number, user?: UserAccountToken): Promise<void> {
    const ids = await this.epics.updateMany(
      { id: { eq: epicId }, status: { eq: "landing" } },
      { status: "in_progress", completedAt: null as never },
    );
    if (ids.length === 0) return;
    const epic = await this.epics.findById(epicId);
    if (epic) {
      await this.logStatus(
        { ...epic, status: "landing" },
        "in_progress",
        user,
        {
          reopened: true,
        },
      );
    }
  }

  /**
   * The open quests of an epic, as a subquery for `notExists`: not completed,
   * not shelved, not deleted (the repository's own soft-delete filter).
   * `epicId` is a value for one epic, or the outer `epics.id` column to
   * correlate over every epic a query reads.
   */
  protected openQuestsOf(epicId: number | typeof this.epics.table.id) {
    return this.quests.subquery({
      epicId: { eq: epicId },
      completedAt: { isNull: true },
      shelvedAt: { isNull: true },
    });
  }

  /**
   * Move an `in_progress` epic with no open quest to `completed`, or to
   * `landing` when one of its quests is landing (#Q5099), in ONE guarded
   * statement, and say where it moved (#Q2547), `undefined` when it did not.
   *
   * The count is in the UPDATE's WHERE (`NOT EXISTS` an open quest), not
   * read first, so a quest reopened between a count and a write cannot leave
   * an open quest inside a completed epic, and two concurrent completions
   * never both log the move. Only the request whose statement changed the row
   * logs it.
   */
  protected async finish(
    epic: Epic,
    project?: Project,
  ): Promise<"completed" | "landing" | undefined> {
    // Read before the write: a quest whose pull request merges between the
    // two leaves the epic `landing` with nothing landing, which the merge
    // hook's own `landIfCleared` and the sweep both complete.
    const to =
      (await this.quests.count({
        epicId: epic.id,
        landingAt: { isNotNull: true },
      })) > 0
        ? "landing"
        : "completed";
    try {
      await this.eventSources.completeEpic(
        epic,
        {
          id: { eq: epic.id },
          status: { eq: "in_progress" },
          notExists: this.openQuestsOf(epic.id),
        },
        this.dt.nowISOString(),
        project,
        to,
      );
      return to;
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) return undefined;
      if (error instanceof ConflictError) {
        const current = await this.epics.findById(epic.id);
        if (
          !current ||
          current.status !== "in_progress" ||
          (await this.quests.count({
            epicId: epic.id,
            completedAt: { isNull: true },
            shelvedAt: { isNull: true },
          })) > 0
        )
          return undefined;
      }
      throw error;
    }
  }

  /**
   * An epic is shelved from `draft`, `ready` or `in_progress` (#E78).
   * `completed` is terminal, and shelving would misreport shipped work as
   * set aside. An epic already `shelved` passes: a second `shelveEpic` is
   * how a shelve that failed halfway finishes its quests.
   */
  assertShelvable(epic: Pick<Epic, "number" | "status">): void {
    if (epic.status === "review") {
      throw new BadRequestError(
        `Cannot shelve Epic ${formatReference("epic", epic.number)}: it is in review. Request changes to return it to in progress first.`,
      );
    }
    if (epic.status === "landing") {
      throw new BadRequestError(
        `Cannot shelve Epic ${formatReference("epic", epic.number)}: it is landing, its work done. Mark it landed, or close its pull request.`,
      );
    }
    if (epic.status !== "completed") return;
    throw new BadRequestError(
      `Cannot shelve Epic ${formatReference("epic", epic.number)}: it is completed. Completed is terminal.`,
    );
  }

  /**
   * Only a `shelved` epic is unshelved. Its status is all this reads: the
   * quests it brings back are the ones carrying `quests.shelvedWithEpic`.
   */
  assertUnshelvable(epic: Pick<Epic, "number" | "status">): void {
    if (epic.status === "shelved") return;
    throw new BadRequestError(
      `Cannot unshelve Epic ${formatReference("epic", epic.number)}: it is ${epic.status.replace("_", " ")}, not shelved.`,
    );
  }

  /**
   * Move an epic to `shelved`, in ONE guarded statement, BEFORE its quests
   * are shelved (folio #1365): with the epic already `shelved`,
   * {@link completeIfResolved} cannot complete it as its last open quest
   * goes, and a failure halfway leaves a shelved epic that a second
   * `shelveEpic` finishes. Answers the row, written or not.
   */
  async shelve(epic: Epic, user: UserAccountToken): Promise<Epic> {
    if (epic.status === "shelved") return epic;

    let updated: Epic;
    try {
      updated = await this.epics.updateOne(
        { id: { eq: epic.id }, status: { eq: epic.status } },
        { status: "shelved" },
      );
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) {
        throw new BadRequestError(
          `Cannot shelve Epic ${formatReference("epic", epic.number)}: it changed while this request ran. Read it again.`,
        );
      }
      throw error;
    }

    await this.logStatus(epic, "shelved", user, {});
    return updated;
  }

  /**
   * Move a `shelved` epic back, AFTER its quests are unshelved, so a failure
   * halfway leaves it `shelved` with the rest still marked for a retry.
   *
   * The target is the rule of folio #1365: `in_progress` when `startedAt` is
   * set, since that is exactly "one of its quests had started" and is never
   * cleared, and `draft` otherwise (#Q3949): a plan back from the shelf is
   * reviewed again before its quests are workable, so it is marked ready by
   * hand, as a new plan is. Back in progress,
   * it completes on the spot when nothing is left open, as
   * {@link completeIfResolved} would have.
   */
  async unshelve(
    epic: Epic,
    user: UserAccountToken,
    options: { tracked?: boolean } = {},
  ): Promise<Epic> {
    const to = epic.startedAt ? "in_progress" : "draft";

    let updated: Epic;
    try {
      updated = await this.epics.updateOne(
        { id: { eq: epic.id }, status: { eq: "shelved" } },
        { status: to },
      );
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) {
        throw new BadRequestError(
          `Cannot unshelve Epic ${formatReference("epic", epic.number)}: it changed while this request ran. Read it again.`,
        );
      }
      throw error;
    }

    await this.logStatus(epic, to, user, {});
    // Back to `draft`, its quests are drafts again (#Q4373). After the epic,
    // as `setEpicStatus` drafts: a failure here leaves a draft epic with
    // to-do quests, which the sweep re-stamps.
    // `tracked`: the caller records its quests' status changes (#Q5832).
    if (to === "draft") {
      await this.drafts.draftEpic(epic.id, user.id, {
        track: !options.tracked,
      });
    }

    const finished =
      to === "in_progress" ? await this.finish(updated) : undefined;
    if (finished) {
      await this.logStatus(updated, finished, user, {});
      return await this.epics.getById(epic.id);
    }
    return updated;
  }

  /**
   * Heal the epics a failed follow-up transition left behind (#Q2547).
   *
   * Because the quest write and the epic write that follows it run in separate
   * statements, a failure in between cannot be retried through the quest
   * action: the quest is already accepted or completed. Both states are fixed
   * here, by the same guarded statements the actions use:
   *
   * - an `in_progress` epic with no open quest is completed;
   * - a `ready` epic that already holds an accepted or completed quest is
   *   started, its release carried down as `startIfReady` does, so its plan
   *   freezes as it should have;
   * - a `draft` epic with a to-do quest that is not a draft has it drafted,
   *   and a `ready` or `in_progress` epic with a draft quest has it marked
   *   to do (#Q4373), both through `QuestDraftService`, so the invariant of
   *   the class comment holds again. `drafted` and `readied` count quests.
   *
   * Runs from `EpicJobs.sweep`. No user: the audit row names nobody.
   */
  async sweep(): Promise<{
    started: number;
    completed: number;
    drafted: number;
    readied: number;
  }> {
    let started = 0;
    let completed = 0;
    let drafted = 0;
    let readied = 0;

    const undrafted = await this.epicsWith.findMany({
      where: {
        status: { eq: "draft" },
        quests: {
          acceptedAt: { isNull: true },
          completedAt: { isNull: true },
          draftAt: { isNull: true },
        },
      },
    });
    for (const epic of undrafted) {
      drafted += (await this.drafts.draftEpic(epic.id)).length;
    }

    const stillDraft = await this.epicsWith.findMany({
      where: {
        status: { inArray: ["ready", "in_progress"] },
        quests: { draftAt: { isNotNull: true } },
      },
    });
    for (const epic of stillDraft) {
      readied += (await this.drafts.releaseEpic(epic.id)).length;
    }

    // A relation filter is an EXISTS over the epic's quests, read through
    // the quests repository, so a soft-deleted quest never matches.
    const stuckReady = await this.epicsWith.findMany({
      where: {
        status: { eq: "ready" },
        quests: {
          or: [
            { acceptedAt: { isNotNull: true } },
            { completedAt: { isNotNull: true } },
          ],
        },
      },
    });
    for (const epic of stuckReady) {
      await this.start(epic, undefined, { sweep: true });
      started += 1;
    }

    const stuckInProgress = await this.epics.findMany({
      where: {
        status: { eq: "in_progress" },
        notExists: this.openQuestsOf(this.epics.table.id),
      },
    });
    for (const epic of stuckInProgress) {
      const to = await this.finish(epic);
      if (to) {
        await this.logStatus(epic, to, undefined, { sweep: true });
        completed += 1;
      }
    }

    // A landing epic with no landing quest left (#Q5099): a clear that
    // failed halfway, or a merge seen between `finish`'s read and its write.
    const stuckLanding = await this.epics.findMany({
      where: {
        status: { eq: "landing" },
        notExists: this.quests.subquery({
          epicId: { eq: this.epics.table.id },
          landingAt: { isNotNull: true },
        }),
      },
    });
    for (const epic of stuckLanding) {
      if (await this.landIfCleared(epic.id)) completed += 1;
    }

    return { started, completed, drafted, readied };
  }

  /**
   * The audit row for an automatic move, shaped like the one
   * `EpicController.setEpicStatus` writes for a manual one (`status`, with
   * `from` and `to`), plus the quest whose request caused it. The feed then
   * reads the same whichever way an epic moved, and says why.
   */
  protected async logStatus(
    epic: Pick<Epic, "number" | "title" | "projectId" | "status">,
    to: Epic["status"],
    user: UserAccountToken | undefined,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.audits.epic.logSuccess("status", {
      ...auditActor(user),
      ...auditScope(epic.projectId),
      resourceType: "epic",
      resourceId: String(epic.number),
      description: epic.title,
      metadata: { from: epic.status, to, ...metadata },
    });
  }
}
