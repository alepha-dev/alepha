import { $inject, AlephaError } from "alepha";
import type { UserAccountToken } from "alepha/security";

import type { Project } from "../entities/projects.ts";
import type { DashboardCardResource } from "../schemas/dashboardCardResourceSchema.ts";
import type { DashboardCardValue } from "../schemas/dashboardCardValueSchema.ts";
import { DashboardMetricCatalog } from "../schemas/DashboardMetricCatalog.ts";
import type { DashboardScope } from "../schemas/dashboardScopeSchema.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import { DashboardReadShare } from "./DashboardReadShare.ts";

/**
 * The slots of the computed board, in the order they render (folio #F1364).
 */
export type DashboardSlot =
  | "headline"
  | "needsYou"
  | "yourWork"
  | "flow"
  | "plan"
  | "apps"
  | "knowledge"
  | "feed"
  /**
   * The only slot of a DORMANT project's board (#Q2662): what it shipped
   * last, under the "quiet since" line, instead of a page of slots that
   * would all collapse.
   */
  | "dormant";

/**
 * One tile a module offers to a slot of the computed board.
 */
export interface DashboardSlotCandidate {
  slot: DashboardSlot;
  /**
   * Order inside the slot, ascending: the first candidate that passes both
   * gates fills it.
   */
  rank: number;
  metric: string;
  filters?: Record<string, unknown>;
  /**
   * What the tile points at. Absent, the project itself, as a project-board
   * card that was never asked would be stored.
   */
  scope?: (project: Project) => DashboardScope;
  size?: number;
  height?: number;
  /**
   * The SLOT's own data gate, on top of the metric's `empty`: "needs you is
   * hidden at zero", "flow needs five completions in the window". A rule
   * about where the tile sits rather than about the metric, so a customized
   * board showing the same metric is not bound by it.
   */
  keep?: (value: DashboardCardValue) => boolean;
}

/**
 * One computed slot that became final (#Q5144).
 */
export interface DashboardSlotDecision {
  slot: DashboardSlot;
  /**
   * The tile that fills the slot. Absent, the slot is dropped: no candidate
   * passed the gates, and the layout closes up.
   */
  card?: DashboardCardResource;
  value?: DashboardCardValue;
}

/**
 * Told how a computed board takes shape while it resolves (#Q5144), so the
 * page can lay it out before the slowest metric answers.
 */
export interface DashboardComputeListener {
  /**
   * Once, before anything resolves: the slots that have at least one
   * offered candidate, in reading order. Only these can be decided.
   */
  slots?: (slots: DashboardSlot[]) => void;
  /**
   * Each slot the first time it is final, in slot order within one call.
   * A final slot never changes again; see `DashboardSlotRegistry.final`.
   */
  decided?: (decisions: DashboardSlotDecision[]) => void;
}

/**
 * What one load of the computed board produced.
 */
export interface ComputedDashboard {
  cards: DashboardCardResource[];
  values: DashboardCardValue[];
}

/**
 * The default board of a project with no stored cards, computed on every load
 * and never written (#E77, #Q2652, folio #F1364).
 *
 * ## Slots, filled by modules, naming no module
 *
 * Core declares the slots and their order. Each module registers candidate
 * tiles into them with a rank, the way it registers metrics; core never names
 * a metric of its own here.
 *
 * ## Two gates
 *
 * A candidate is OFFERED when its metric's `needs` pass for the project (the
 * capability gate, `DashboardMetricRegistry.answers`), and KEPT when its value
 * is not `empty` and not failed, and passes the slot's own `keep` (the data
 * gate). The first kept candidate fills its slot; a slot nobody fills
 * disappears and the layout closes up.
 *
 * ## One request, resolved in rank waves
 *
 * ⚠️ The board is ONE request, and each wave is ONE grouped pass of
 * `DashboardMetricRegistry` (folio #1057), never a request or a resolve per
 * slot. A wave resolves the best remaining candidate of every slot still
 * undecided, so a candidate that loses to a better-ranked one is never
 * resolved (#Q3493, folio #F1411). That was the ONE resolve of every offered
 * candidate until 2026-11-12: on D1 every query is a round trip, and the
 * losing candidates were thirteen of a board's fifty-two.
 *
 * A wave does not wait for the one before it to finish (#Q5144): the moment
 * any metric group settles, whatever the data gate needs next is resolved,
 * so a slow metric holds its own slot and the slots that may depend on it,
 * never the whole board. See {@link resolveEagerly}.
 *
 * ## Nothing is written
 *
 * A capability switched on or off changes the board on the next load, with
 * nothing to migrate. "Customize" is what copies the tiles into storage.
 */
export class DashboardSlotRegistry {
  protected readonly metrics = $inject(DashboardMetricRegistry);
  protected readonly catalog = $inject(DashboardMetricCatalog);
  protected readonly candidates: DashboardSlotCandidate[] = [];

  /**
   * The slot order, which is the board's reading order.
   */
  readonly slots: DashboardSlot[] = [
    "headline",
    "needsYou",
    "yourWork",
    "flow",
    "plan",
    "apps",
    "knowledge",
    "feed",
  ];

  /**
   * Offer a tile to a slot. A metric may sit in several slots, once each.
   */
  register(candidate: DashboardSlotCandidate): void {
    if (
      this.candidates.some(
        (it) => it.slot === candidate.slot && it.metric === candidate.metric,
      )
    ) {
      throw new AlephaError(
        `Dashboard slot '${candidate.slot}' already offers '${candidate.metric}'`,
      );
    }
    this.candidates.push(candidate);
  }

  /**
   * Every candidate of one slot, best first.
   */
  of(slot: DashboardSlot): DashboardSlotCandidate[] {
    return this.candidates
      .filter((it) => it.slot === slot)
      .sort((a, b) => a.rank - b.rank);
  }

  /**
   * Compute one project's board for one reader.
   */
  async compute(
    project: Project,
    user: UserAccountToken,
    windowDays: number = DashboardMetricRegistry.DEFAULT_WINDOW_DAYS,
    options: {
      dormant?: boolean;
      listener?: DashboardComputeListener;
      /**
       * Stops launching resolves once it aborts: the reader left the page
       * (another project, another dashboard) while the board was still
       * streaming in (#Q5144).
       */
      signal?: AbortSignal;
    } = {},
  ): Promise<ComputedDashboard> {
    // Read once for the board, never once per wave (#Q5337, #Q5354): each
    // wave shares the same capabilities, permissions and read share.
    const [capabilities, held] = await Promise.all([
      this.metrics.capabilitiesOf([project.id]),
      this.metrics.permissionsOf(user, [project]),
    ]);
    const reads = new DashboardReadShare();
    const slots: DashboardSlot[] = options.dormant ? ["dormant"] : this.slots;

    // The capability gate, per candidate. Synthetic ids are negative so they
    // can never be mistaken for a stored card's.
    const offered: Array<{
      candidate: DashboardSlotCandidate;
      card: DashboardCardResource;
    }> = [];
    for (const slot of slots) {
      for (const candidate of this.of(slot)) {
        const descriptor = this.catalog.find(candidate.metric);
        if (!descriptor || !this.catalog.offers(candidate.metric, "project")) {
          continue;
        }
        if (!this.metrics.answers(descriptor, project.id, capabilities)) {
          continue;
        }
        offered.push({
          candidate,
          card: {
            id: -(offered.length + 1),
            metric: candidate.metric,
            scope: candidate.scope?.(project) ??
              this.catalog.forcedScope(
                candidate.metric,
                "project",
                project.id,
              ) ?? {
                kind: "projects",
                projectIds: [project.id],
              },
            filters: this.catalog.parseFilters(
              candidate.metric,
              candidate.filters ?? {},
            ),
            size: candidate.size ?? 1,
            height: candidate.height ?? 1,
            position: 0,
            slot,
          },
        });
      }
    }

    // Rank waves (#Q3493): resolve only what the data gate still needs to
    // see, until every slot is decided. Each wave is one grouped resolve.
    const valueOf = new Map<number, DashboardCardValue>();
    const listener = options.listener;
    const listed = slots.filter((slot) =>
      offered.some((it) => it.candidate.slot === slot),
    );
    listener?.slots?.(listed);
    // The slots already told final, so none is told twice.
    const told = new Set<DashboardSlot>();
    const announce = () => {
      if (!listener?.decided) return;
      const decisions = this.final(listed, offered, valueOf).filter(
        (decision) => !told.has(decision.slot),
      );
      for (const decision of decisions) told.add(decision.slot);
      if (decisions.length > 0) listener.decided(decisions);
    };
    announce();
    await this.resolveEagerly(
      slots,
      offered,
      valueOf,
      options.signal,
      (cards, onResolved) =>
        this.metrics.resolveForProject(
          cards,
          user,
          project,
          capabilities,
          windowDays,
          undefined,
          (resolved) => {
            onResolved(resolved);
            announce();
          },
          held,
          reads,
        ),
    );
    announce();

    const { winners } = this.select(slots, offered, valueOf);
    const cards: DashboardCardResource[] = [];
    const kept: DashboardCardValue[] = [];
    for (const winner of winners) {
      cards.push({ ...winner.card, position: cards.length });
      kept.push(valueOf.get(winner.card.id)!);
    }
    return { cards, values: kept };
  }

  /**
   * Resolve candidates until the data gate needs nothing more, starting the
   * next wave the moment any metric group settles rather than when the whole
   * wave has (#Q5144).
   *
   * Every launch is still one grouped resolve of all that is newly needed,
   * a candidate is never asked for twice, and a candidate the data gate
   * never reaches is never resolved: the board is the one sequential waves
   * gave, sooner.
   */
  protected resolveEagerly(
    slots: DashboardSlot[],
    offered: Array<{
      candidate: DashboardSlotCandidate;
      card: DashboardCardResource;
    }>,
    valueOf: Map<number, DashboardCardValue>,
    signal: AbortSignal | undefined,
    resolve: (
      cards: DashboardCardResource[],
      onResolved: (values: DashboardCardValue[]) => void,
    ) => Promise<DashboardCardValue[]>,
  ): Promise<void> {
    const inFlight = new Set<number>();
    let running = 0;
    return new Promise<void>((done, fail) => {
      const record = (values: DashboardCardValue[]) => {
        for (const value of values) valueOf.set(value.cardId, value);
      };
      const pump = () => {
        // Nobody is listening any more: launch nothing new, and stop waiting
        // on what is in flight.
        if (signal?.aborted) {
          done();
          return;
        }
        const { needed } = this.select(slots, offered, valueOf);
        const fresh = needed.filter((it) => !inFlight.has(it.card.id));
        if (fresh.length === 0) {
          if (running === 0) done();
          return;
        }
        for (const it of fresh) inFlight.add(it.card.id);
        running += 1;
        resolve(
          fresh.map((it) => it.card),
          (values) => {
            record(values);
            pump();
          },
        )
          .then((values) => {
            record(values);
            // A resolve that answered nothing for a card would loop
            // forever: record it as failed, which the data gate drops.
            for (const it of fresh) {
              if (!valueOf.has(it.card.id)) {
                valueOf.set(it.card.id, {
                  cardId: it.card.id,
                  ok: false,
                  detail: {},
                  scopeNames: [],
                } as DashboardCardValue);
              }
            }
            running -= 1;
            pump();
          })
          .catch(fail);
      };
      pump();
    });
  }

  /**
   * The slots whose outcome can no longer change, with that outcome, in slot
   * order (#Q5144).
   *
   * A slot walks its candidates as {@link select} does. It is FINAL when its
   * own walk needs nothing more, and no earlier slot that is not final yet
   * offers a metric this slot's walk went through: only an earlier slot can
   * change a later one, by taking (or leaving) a metric the later one walked
   * past or settled on ("releases to publish" is a headline candidate AND a
   * plan candidate). Every candidate of such an earlier slot counts, not just
   * the unresolved ones, since its own choice may still move.
   *
   * Conservative on purpose: a slot held a little longer than needed costs a
   * skeleton for a moment, a slot told final too early would show a tile the
   * returned board does not have. Once nothing is unresolved, every slot is
   * final and the outcomes are exactly {@link select}'s winners.
   */
  protected final(
    slots: DashboardSlot[],
    offered: Array<{
      candidate: DashboardSlotCandidate;
      card: DashboardCardResource;
    }>,
    valueOf: Map<number, DashboardCardValue>,
  ): DashboardSlotDecision[] {
    const decisions: DashboardSlotDecision[] = [];
    const shown = new Set<string>();
    // Every candidate metric of the earlier slots that are not final yet.
    const unsettled = new Set<string>();

    for (const slot of slots) {
      const candidates = offered.filter((o) => o.candidate.slot === slot);
      const walked: string[] = [];
      let winner: (typeof offered)[number] | undefined;
      let needs = false;
      for (const it of candidates) {
        walked.push(it.candidate.metric);
        if (shown.has(it.candidate.metric)) continue;
        const value = valueOf.get(it.card.id);
        if (!value) {
          needs = true;
          break;
        }
        if (!value.ok || value.empty) continue;
        if (it.candidate.keep && !it.candidate.keep(value)) continue;
        winner = it;
        break;
      }

      const isFinal = !needs && !walked.some((metric) => unsettled.has(metric));
      if (!isFinal) {
        for (const it of candidates) unsettled.add(it.candidate.metric);
        continue;
      }
      if (winner) {
        shown.add(winner.candidate.metric);
        decisions.push({
          slot,
          card: winner.card,
          value: valueOf.get(winner.card.id),
        });
      } else {
        decisions.push({ slot });
      }
    }

    return decisions;
  }

  /**
   * The data gate over what is resolved so far: the first candidate per slot
   * whose value is kept, a metric that already filled an earlier slot not
   * drawn twice ("releases to publish" is a headline candidate AND a plan
   * candidate).
   *
   * ## Waves (#Q3493)
   *
   * Each slot walks its candidates best first, as it always did, and stops
   * at the first one not resolved yet: that one is `needed`, and resolving
   * it is what moves the slot on. Every pass starts from scratch in slot
   * order and commits nothing, so a later slot that briefly holds a metric
   * an earlier slot ends up taking simply walks on in the next pass.
   *
   * The pass that needs nothing walked every slot over resolved values only,
   * which is exactly what resolving every candidate at once and then walking
   * would have done: the board is the same, and the candidates that lose to
   * a better-ranked one are never resolved.
   */
  protected select(
    slots: DashboardSlot[],
    offered: Array<{
      candidate: DashboardSlotCandidate;
      card: DashboardCardResource;
    }>,
    valueOf: Map<number, DashboardCardValue>,
  ) {
    const winners: Array<{
      candidate: DashboardSlotCandidate;
      card: DashboardCardResource;
    }> = [];
    const needed: typeof winners = [];
    const shown = new Set<string>();

    for (const slot of slots) {
      for (const it of offered.filter((o) => o.candidate.slot === slot)) {
        if (shown.has(it.candidate.metric)) continue;
        const value = valueOf.get(it.card.id);
        if (!value) {
          needed.push(it);
          break;
        }
        if (!value.ok || value.empty) continue;
        if (it.candidate.keep && !it.candidate.keep(value)) continue;
        winners.push(it);
        shown.add(it.candidate.metric);
        break;
      }
    }

    return { winners, needed };
  }
}
