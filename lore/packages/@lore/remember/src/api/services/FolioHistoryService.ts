import { BestEffort, BotSignatures } from "@lore/core/api";
import type { BotSignature, CommentSource } from "@lore/core/schemas";
import { $inject, Alepha, AlephaError } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { folioHistoryAtom } from "../atoms/folioHistoryAtom.ts";
import {
  type FolioRevision,
  folioRevisions,
} from "../entities/folioRevisions.ts";
import type { Folio } from "../entities/folios.ts";
import { FolioWriteSource } from "./FolioWriteSource.ts";

/**
 * Action label written on each revision. Computed from the diff between
 * the previous folio state and the new payload:
 * - `content` changed → `edit` (covers summary-only edits too — same
 *   class of "content text changed" for the user's purposes)
 * - `title` changed → `rename`
 *
 * When both apply at once, content wins so the History tab labels the
 * dominant change.
 */
export type RevisionAction = FolioRevision["action"];

/**
 * What `appendRevision` writes, and whether it was a NEW row.
 *
 * `created` is the coalesce window seen from the outside: a burst of
 * autosaves inside `COALESCE_WINDOW_MS` folds into one revision, so only
 * the first of them reports `true`. It exists because a caller cannot
 * infer it from the returned row - a folded row and a fresh one are the
 * same shape - and because `FolioController.update` passes it to the
 * client, whose History tab otherwise refetched the whole revision list
 * (up to ten FULL content snapshots) every 1.5 seconds of typing.
 */
export interface AppendedRevision {
  revision: FolioRevision;
  created: boolean;
}

/**
 * What {@link FolioHistoryService.prepareRevision} decided before the folio
 * write, for {@link FolioHistoryService.recordRevision} to finish after it.
 */
export interface RevisionPlan {
  action: RevisionAction;
  /**
   * The same author's open revision to fold into, if any.
   */
  open?: FolioRevision;
  /**
   * What the write came from, absent for a person in the page.
   */
  source?: CommentSource;
  /**
   * The folio's first revision, recorded as it is created: there is nothing
   * to fold into, no live row to fill and no cap to enforce, so
   * {@link FolioHistoryService.recordRevision} reads nothing (#Q2637).
   */
  first?: boolean;
}

/**
 * Where a write came from: what tells an author's open revision from another
 * writer's. {@link FolioHistoryService.origin} reads it.
 */
export interface RevisionOrigin {
  source?: CommentSource;
  bot?: BotSignature;
}

interface RevisionInput {
  /**
   * New title after the change.
   */
  title: string;
  /**
   * New content after the change (plaintext markdown or protected envelope).
   */
  content: string;
  summary: string;
}

/**
 * Writer + retention sweeper for `folio_revisions`. Used by
 * `FolioController.update` on every edit; called explicitly by the `revert`
 * endpoint.
 *
 * No longer append-ONLY: see {@link FolioHistoryService.appendRevision} for
 * why a save inside the coalescing window updates the newest revision in
 * place instead of inserting beside it.
 */
export class FolioHistoryService {
  protected readonly revisions = $repository(folioRevisions);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly alepha = $inject(Alepha);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly writeSource = $inject(FolioWriteSource);
  protected readonly signatures = $inject(BotSignatures);

  /**
   * How long a revision stays open to further edits by the same author.
   *
   * An hour is long enough that one writing session is one entry, and short
   * enough that coming back after lunch starts a new one. It exists because
   * the editor auto-saves: without coalescing, every pause in typing would
   * mint a revision and the retention cap would evict the whole session's
   * history within minutes.
   */
  protected readonly COALESCE_WINDOW_MS = 60 * 60 * 1000;

  /**
   * Which revision a change earns, or `undefined` when it earns none.
   *
   * A summary edit folds under `edit`: it is body text, and splitting it out
   * would put two entries in the timeline for one save.
   */
  public decideRevisionAction(
    prev: RevisionInput,
    next: RevisionInput,
  ): RevisionAction | undefined {
    const contentChanged =
      prev.content !== next.content || prev.summary !== next.summary;
    const titleChanged = prev.title !== next.title;
    if (contentChanged) return "edit";
    if (titleChanged) return "rename";
    return undefined;
  }

  /**
   * The newest revision, if it is still open to being folded into.
   *
   * `undefined` when there is none, when it belongs to someone else, when it
   * came from somewhere else (an agent's hour of edits never folds into its
   * owner's own, nor the other way round, #Q5960), when
   * it is pinned or a revert, or when it has aged out of the window — in
   * every one of those cases the caller must insert a new row.
   */
  protected async latestRevision(
    folioId: string,
  ): Promise<FolioRevision | undefined> {
    const [head] = await this.revisions.findMany({
      where: { folioId },
      orderBy: [
        { column: "at", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      limit: 1,
    });
    return head;
  }
  protected openRevision(
    head: FolioRevision | undefined,
    byUserId: string,
    source: CommentSource | undefined,
    bot: BotSignature | undefined,
  ): FolioRevision | undefined {
    if (
      !head ||
      head.byUserId !== byUserId ||
      // Per bot, never per job: a bot's edit is not its owner's, and two runs
      // of one bot within the window are one revision (#E251), whatever
      // client each run wrote through.
      !BotSignatures.same(head.bot, bot) ||
      (!bot && !this.writeSource.same(head.source, source)) ||
      head.pinned ||
      head.action === "revert"
    )
      return undefined;
    return this.dateTime.nowMillis() - Date.parse(head.at) <
      this.COALESCE_WINDOW_MS
      ? head
      : undefined;
  }
  protected async findOpenRevision(
    folioId: string,
    byUserId: string,
    origin: RevisionOrigin | Promise<RevisionOrigin>,
  ): Promise<FolioRevision | undefined> {
    const [head, from] = await Promise.all([
      this.latestRevision(folioId),
      origin,
    ]);
    return this.openRevision(head, byUserId, from.source, from.bot);
  }

  /**
   * Where the current write came from. Both lookups swallow a failed read,
   * which inside a transaction would abort it on Postgres (`25P02`): a caller
   * that prepares its revision in one reads this BEFORE opening it, and hands
   * it to {@link prepareRevision}.
   */
  public async origin(): Promise<RevisionOrigin> {
    const [source, bot] = await Promise.all([
      this.writeSource.current(),
      this.signatures.current(),
    ]);
    return { source, bot };
  }

  /**
   * Record a revision and enforce the retention cap. Caller picks the
   * `action` (or computes it via {@link FolioHistoryService.decideRevisionAction}).
   *
   * ## Append, or fold into the one already open
   *
   * If the newest revision is the same author's, from the same place (the
   * page, one agent, the CLI, or the same bot when a bot made it), is less
   * than an hour old,
   * and is not one of the two kinds that must stay untouched, this UPDATES
   * it in place instead of inserting: same row, new snapshot, refreshed
   * timestamp. One continuous writing session is therefore one history
   * entry whose snapshot is where the session got to.
   *
   * That is what makes auto-save affordable. A save per typing pause would
   * otherwise insert a revision per pause, and the retention cap (10
   * non-pinned by default) would evict the entire session — and everything
   * before it — inside a few minutes of writing. Coalescing keeps history
   * measured in sessions rather than in keystrokes.
   *
   * Two kinds are never folded into:
   * - **pinned**, because pinning means "keep exactly this snapshot", and
   *   overwriting it would silently discard the thing the user asked to
   *   keep;
   * - **revert**, because a revert is a deliberate checkpoint — folding an
   *   edit into it would erase the evidence that a revert happened.
   *
   * The folded row keeps the action it was CREATED with, so a burst that
   * began as `create` still reads as `create` however much was typed into
   * it afterwards. The alternative — relabelling to the latest action —
   * would report a brand-new folio as an `edit`.
   *
   * ## The head holds no copy of the body
   *
   * The row this writes is the newest, so its body would be byte-identical
   * to `folio.content`: it is written with `snapshotIsLive` and an empty
   * snapshot instead, and {@link FolioHistoryService.contentOf} answers the
   * live content for it (#Q2491). Before that, any OTHER live row is filled
   * in with `previousContent`, the body the folio held before this write,
   * which is exactly what that row documented. `previousContent` is
   * therefore required on every call but a folio's first: pass the body as
   * it was read BEFORE the write.
   */
  public async appendRevision(
    folio: Folio,
    byUserId: string,
    action: RevisionAction,
    previousContent: string | undefined,
  ): Promise<AppendedRevision> {
    const plan = await this.prepareRevision(
      folio.id,
      byUserId,
      action,
      previousContent,
    );
    return await this.recordRevision(folio, byUserId, plan);
  }

  /**
   * The half of {@link appendRevision} that runs BEFORE the folio write
   * (#Q2549): pick the revision to fold into, and fill in every other live
   * row with `previousContent`.
   *
   * The newest revision stores no body, it reads the folio's live content.
   * Run after the write, a failure in between lost the pre-edit body from
   * history for good where the folio write is not in a transaction with it
   * (a revert). Run before, the worst a failure leaves is a duplicate
   * snapshot of the body the folio still holds.
   */
  public async prepareRevision(
    folioId: string,
    byUserId: string,
    action: RevisionAction,
    previousContent: string | undefined,
    origin: RevisionOrigin | Promise<RevisionOrigin> = this.origin(),
  ): Promise<RevisionPlan> {
    // A revert always gets its own row, in BOTH directions. Blocking only
    // the "fold into a revert" side was a bug: the revert's own write would
    // fold into the edit revision that preceded it, overwriting the very
    // snapshot being reverted away from and leaving no trace that a revert
    // happened at all.
    // The open revision and the live rows in one step (#Q2637): neither
    // read needs the other, only the fill below needs both.
    const [open, live, { source }] = await Promise.all([
      action === "revert"
        ? undefined
        : this.findOpenRevision(folioId, byUserId, origin),
      this.liveRevisionIds(folioId),
      origin,
    ]);

    await this.fillLive(live, previousContent, open?.id);
    return { action, open, source };
  }

  /**
   * {@link prepareRevision} for a table folio (#E144, #Q3513), whose body
   * is its columns and rows rather than `content`: `previousContent`
   * serialises the table as it stands, and is called only when a live row
   * other than the open one has to be filled in. Inside a writing session
   * the head is the open revision, so a row write reads nothing here; the
   * table is read once, when a write opens a new revision.
   */
  public async prepareRevisionLazy(
    folioId: string,
    byUserId: string,
    action: RevisionAction,
    previousContent: () => Promise<string>,
    origin: RevisionOrigin | Promise<RevisionOrigin> = this.origin(),
  ): Promise<RevisionPlan> {
    const [open, live, { source }] = await Promise.all([
      action === "revert"
        ? undefined
        : this.findOpenRevision(folioId, byUserId, origin),
      this.liveRevisionIds(folioId),
      origin,
    ]);
    if (live.some((row) => row.id !== open?.id)) {
      await this.fillLive(live, await previousContent(), open?.id);
    }
    return { action, open, source };
  }

  /**
   * The half of {@link appendRevision} that runs AFTER the folio write:
   * fold into the open revision or insert a new head, then enforce the
   * retention cap.
   */
  protected revisionData(folio: Pick<Folio, "title" | "summary">) {
    return {
      at: this.dateTime.nowISOString(),
      contentSnapshot: "",
      snapshotIsLive: true,
      titleSnapshot: folio.title,
      summarySnapshot: folio.summary,
    };
  }
  public async recordRevision(
    folio: Pick<Folio, "id" | "title" | "summary">,
    byUserId: string,
    plan: RevisionPlan,
  ): Promise<AppendedRevision> {
    const bot = await this.signatures.current();
    if (plan.open) {
      const revision = await this.revisions.updateById(plan.open.id, {
        ...this.revisionData(folio),
        ...(bot ? { bot } : {}),
      });
      await this.announce(folio.id, revision.id, false);
      return { created: false, revision };
    }
    const revision = await this.revisions.create({
      ...this.revisionData(folio),
      folioId: folio.id,
      byUserId,
      source:
        plan.source ??
        (plan.first ? await this.writeSource.current() : undefined),
      ...(bot ? { bot } : {}),
      action: plan.action,
      pinned: false,
    });
    if (!plan.first) await this.trim(folio.id);
    await this.announce(folio.id, revision.id, true);
    return { created: true, revision };
  }

  /**
   * Tell whoever listens that a folio's body moved (#E153): Plan's
   * Requirements compares the section a requirement cites. Remember knows
   * nothing of its listeners, and a failing one never fails the save. They
   * hear of it even when the client left (#Q6942).
   */
  protected async announce(
    folioId: string,
    revisionId: string,
    created: boolean,
  ): Promise<void> {
    await this.bestEffort.finish(async () => {
      try {
        await this.alepha.events.emit("folio:revision:created", {
          folioId,
          revisionId,
          created,
        });
      } catch (error) {
        this.bestEffort.report(
          "A folio:revision:created listener failed",
          error,
          { folioId },
        );
      }
    });
  }
  public async trim(folioId: string): Promise<void> {
    const cap = this.alepha.store.get(folioHistoryAtom).maxRevisions;
    const nonPinned = await this.revisions.findMany({
      where: { folioId, pinned: false },
      orderBy: [{ column: "at", direction: "desc" }],
      columns: ["id"],
    });
    if (nonPinned.length > cap)
      await this.revisions.deleteMany({
        id: { inArray: nonPinned.slice(cap).map((revision) => revision.id) },
      });
  }
  /**
   * Fill in every live revision of a folio but `keep` with the body the
   * folio held before the write in progress.
   *
   * Every live row documents the content the folio had until now, so this
   * is exact. It covers more than the head on purpose: a tie on `at` could
   * otherwise leave a second live row reading content written after it.
   *
   * ⚠️ A live row with no `previousContent` to fill it with is a caller
   * bug that would silently rewrite history, so it throws rather than
   * guessing.
   */
  protected async materializeLive(
    folioId: string,
    previousContent: string | undefined,
    keep: string | undefined,
  ): Promise<void> {
    await this.fillLive(
      await this.liveRevisionIds(folioId),
      previousContent,
      keep,
    );
  }

  /**
   * The ids of a folio's live revisions, the rows {@link fillLive} fills.
   */
  protected async liveRevisionIds(
    folioId: string,
  ): Promise<Array<{ id: string }>> {
    return await this.revisions.findMany({
      where: { folioId: { eq: folioId }, snapshotIsLive: { eq: true } },
      columns: ["id"],
    });
  }

  /**
   * {@link materializeLive} on rows already read.
   */
  protected async fillLive(
    live: Array<{ id: string }>,
    previousContent: string | undefined,
    keep: string | undefined,
  ): Promise<void> {
    const stale = live.filter((row) => row.id !== keep);
    if (stale.length === 0) return;
    if (previousContent === undefined) {
      throw new AlephaError(
        "A live folio revision needs the previous content to be filled in",
      );
    }
    await this.revisions.updateMany(
      { id: { inArray: stale.map((row) => row.id) } },
      { contentSnapshot: previousContent, snapshotIsLive: false },
    );
  }

  /**
   * Fill in every live revision with `content`, the body the folio holds
   * right now, before a write that is not itself a revision changes it
   * (an attachment rename rewriting references, #Q2550). History then keeps
   * the body as it was.
   */
  public async materializeHead(
    folioId: string,
    content: string,
  ): Promise<void> {
    await this.materializeLive(folioId, content, undefined);
  }

  /**
   * The body a revision documents: its snapshot, or the live folio's
   * content while it is the head. The one way to read a revision's body.
   */
  public contentOf(revision: FolioRevision, liveContent: string): string {
    return revision.snapshotIsLive ? liveContent : revision.contentSnapshot;
  }

  /**
   * Return revisions for a folio, newest first. Capped by the
   * retention atom (no separate pagination — there's at most N entries
   * by construction).
   */
  public async listRevisions(folioId: string): Promise<FolioRevision[]> {
    return this.revisions.findMany({
      where: { folioId: { eq: folioId } },
      orderBy: [{ column: "at", direction: "desc" }],
    });
  }

  public async findRevision(id: string): Promise<FolioRevision | undefined> {
    return this.revisions.findOne({ where: { id: { eq: id } } });
  }

  /**
   * Drop every revision of a folio. Called when the folio crosses a
   * protection boundary (clear ⇄ protected) — the stored snapshots belong
   * to the old cryptographic domain and must not outlive it.
   *
   * Going clear → protected this is a **confidentiality** requirement: the
   * plaintext snapshots are readable by any project member via
   * `GET /folios/:id/history`, so encrypting a folio without this purge
   * protects nothing that was already written.
   *
   * Going protected → clear it keeps the invariant symmetric: leftover
   * ciphertext snapshots are undecryptable noise in the History tab, and
   * reverting to one would write an envelope into a folio the client
   * renders as markdown.
   *
   * `pinned` is deliberately NOT honored here — it exempts a revision from
   * the retention sweep, not from the protection-domain purge.
   */
  public async purgeRevisions(folioId: string): Promise<void> {
    await this.revisions.deleteMany({ folioId: { eq: folioId } });
  }

  public async setPinned(id: string, pinned: boolean): Promise<void> {
    await this.revisions.updateById(id, { pinned });
  }

  /**
   * Keep the folio as it is now: its newest revision is pinned, so the trim
   * leaves it and the next edit opens a new one.
   */
  public async keepLatest(folioId: string): Promise<boolean> {
    const head = await this.latestRevision(folioId);
    if (!head) return false;
    if (!head.pinned) await this.setPinned(head.id, true);
    return true;
  }
}

declare module "alepha" {
  interface Hooks {
    /**
     * A folio's body was saved as a revision, new (`created`) or folded into
     * the open one (#E153). Emitted after the write; a listener's failure is
     * logged, never thrown into the save.
     */
    "folio:revision:created": {
      folioId: string;
      revisionId: string;
      created: boolean;
    };
  }
}
