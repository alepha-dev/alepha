import { BoundParameters, JobKeyService } from "@lore/core/api";
import { $inject, Alepha } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import type { Epic } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { type QuestUsage, questUsage } from "../entities/questUsage.ts";
import type { EpicUsage } from "../schemas/epicUsageSchema.ts";
import type { QuestUsageEntry } from "../schemas/questUsageEntrySchema.ts";
import type { QuestUsageInput } from "../schemas/questUsageInputSchema.ts";
import type { QuestUsageResource } from "../schemas/questUsageResourceSchema.ts";
import type { QuestUsageSum } from "../schemas/questUsageSumSchema.ts";
import type { QuestUsageTotal } from "../schemas/questUsageTotalSchema.ts";
import { ModelPriceService } from "./ModelPriceService.ts";

/**
 * What working a quest cost (#E212, #Q5134): the one writer of
 * `quest_usage`, and the sums every view reads.
 *
 * - A caller records `measured` or `self-reported` entries; `job` entries
 *   are Lore's own, written when an agent job ends.
 * - **No double count with jobs**: an agent job's key (a chat's included)
 *   is refused a `measured` or `self-reported` entry, since the job's own
 *   entry covers its work.
 * - The headline total sums `job` and `measured` entries; `self-reported`
 *   ones are summed apart.
 */
export class QuestUsageService {
  /**
   * The most entries a read lists, the newest: a quest worked by more
   * sessions than this is not one quest. Its total still sums them all.
   */
  public static readonly MAX_ENTRIES = 200;

  protected readonly alepha = $inject(Alepha);
  protected readonly rows = $repository(questUsage);
  protected readonly quests = $repository(quests);
  protected readonly bound = $inject(BoundParameters);
  protected readonly prices = $inject(ModelPriceService);

  /**
   * Records a caller's entry on a quest, completed or not. Refused to an
   * agent job's key, and for an entry that says nothing or whose dollars
   * do not say what they are.
   */
  public async add(
    quest: Pick<Quest, "id" | "projectId">,
    input: QuestUsageInput,
    user: UserAccountToken,
  ): Promise<QuestUsage> {
    await this.refuseJobKey(user);
    const values = this.valuesOf(input);
    // No dollars of its own: priced from the model's row (#Q5136).
    const priced = await this.prices.price(values);
    return await this.rows.create({
      projectId: quest.projectId,
      questId: quest.id,
      ...values,
      ...priced,
      authorId: user.id,
    });
  }

  /**
   * Refuses an agent job's key before anything is written: what
   * `quest_complete`'s `usage` checks before it completes the quest.
   */
  public async refuseJobKey(user: UserAccountToken): Promise<void> {
    const keys = this.alepha.inject(JobKeyService);
    const key =
      (await keys.scopeOf(user).catch(() => undefined)) ??
      (await keys.current().catch(() => undefined));
    if (!key) return;
    throw new ForbiddenError(
      "An agent job does not record its usage: Lore writes the job's own entry from its agent's totals when it ends, so a measured or self-reported entry from it would count the same work twice.",
    );
  }

  /**
   * The columns an input writes, checked: at least one figure, and dollars
   * only with what they are.
   */
  public valuesOf(input: QuestUsageInput) {
    const agent = input.agent.trim();
    if (!agent) {
      throw new BadRequestError("A usage entry names its agent.");
    }
    const figures = [
      input.inputTokens,
      input.outputTokens,
      input.cacheReadTokens,
      input.cacheWriteTokens,
      input.requests,
      input.turns,
      input.durationSec,
      input.costUsd,
    ];
    if (figures.every((it) => it === undefined || it === null)) {
      throw new BadRequestError(
        "A usage entry carries at least one figure: tokens, requests, turns, duration or dollars. With nothing measured, record nothing rather than zeros.",
      );
    }
    const costKind =
      input.costKind ?? (input.costUsd == null ? "unknown" : undefined);
    if (costKind === undefined) {
      throw new BadRequestError(
        "`costUsd` needs `costKind`: `billed` when an API-key account was charged, `api-equivalent` when the dollars are what the tokens would cost at API prices.",
      );
    }
    if (costKind === "unknown" && input.costUsd != null) {
      throw new BadRequestError(
        "`costKind: unknown` carries no `costUsd`: say whether the dollars are `billed` or `api-equivalent`.",
      );
    }
    if (costKind !== "unknown" && input.costUsd == null) {
      throw new BadRequestError(
        `\`costKind: ${costKind}\` needs \`costUsd\`. Leave both out and Lore prices the tokens.`,
      );
    }
    const model = input.model?.trim();
    return {
      agent,
      ...(model ? { model } : {}),
      ...this.defined({
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        cacheReadTokens: input.cacheReadTokens,
        cacheWriteTokens: input.cacheWriteTokens,
        requests: input.requests,
        turns: input.turns,
        durationSec: input.durationSec,
        costUsd: input.costUsd,
      }),
      costKind,
      source: input.source,
    };
  }

  /**
   * A quest's entries, oldest first, and their total.
   */
  public async usageOf(questId: number): Promise<QuestUsageResource> {
    const rows = await this.rows.findMany({
      where: { questId: { eq: questId } },
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
    });
    const entries = rows.map((row) => this.entryOf(row));
    // The total is every entry's; the list, the newest {@link MAX_ENTRIES}.
    return {
      entries: entries.slice(-QuestUsageService.MAX_ENTRIES),
      total: this.totalOf(entries),
    };
  }

  /**
   * The entries of several quests: an epic's total, a dashboard's period.
   * Chunked under D1's bound parameters.
   */
  public async entriesOf(questIds: number[]): Promise<QuestUsage[]> {
    if (questIds.length === 0) return [];
    return await this.bound.collect(questIds, (batch) =>
      this.rows.findMany({ where: { questId: { inArray: batch } } }),
    );
  }

  /**
   * An epic's total over its quests (#Q5138), its deleted ones
   * aside: what the epic shipped, not a job run on the epic itself.
   */
  public async epicUsageOf(
    epic: Pick<Epic, "id" | "projectId">,
  ): Promise<EpicUsage> {
    const rows = await this.quests.findMany({
      where: { projectId: { eq: epic.projectId }, epicId: { eq: epic.id } },
      columns: ["id"],
    });
    const entries = await this.entriesOf(rows.map((it) => it.id));
    return {
      total: this.totalOf(entries.map((it) => this.entryOf(it))),
      quests: new Set(entries.map((it) => it.questId)).size,
    };
  }

  /**
   * A row as it is read back.
   */
  public entryOf(row: QuestUsage): QuestUsageEntry {
    return {
      id: row.id,
      createdAt: row.createdAt,
      agent: row.agent,
      costKind: row.costKind,
      source: row.source,
      ...this.defined({
        model: row.model ?? undefined,
        inputTokens: row.inputTokens ?? undefined,
        outputTokens: row.outputTokens ?? undefined,
        cacheReadTokens: row.cacheReadTokens ?? undefined,
        cacheWriteTokens: row.cacheWriteTokens ?? undefined,
        requests: row.requests ?? undefined,
        turns: row.turns ?? undefined,
        durationSec: row.durationSec ?? undefined,
        costUsd: row.costUsd ?? undefined,
        authorId: row.authorId ?? undefined,
        jobId: row.jobId ?? undefined,
        split: row.split ?? undefined,
        priceRef: row.priceRef ?? undefined,
      }),
    };
  }

  /**
   * The headline over `job` and `measured` entries, the self-reported ones
   * apart.
   */
  public totalOf(
    entries: Pick<
      QuestUsageEntry,
      | "source"
      | "costKind"
      | "costUsd"
      | "inputTokens"
      | "outputTokens"
      | "cacheReadTokens"
      | "cacheWriteTokens"
      | "requests"
      | "turns"
      | "durationSec"
    >[],
  ): QuestUsageTotal {
    return {
      ...this.sumOf(entries.filter((it) => it.source !== "self-reported")),
      selfReported: this.sumOf(
        entries.filter((it) => it.source === "self-reported"),
      ),
    };
  }

  /**
   * A plain sum. An entry with unknown cost adds to `unpriced`, never $0.
   */
  public sumOf(
    entries: Parameters<QuestUsageService["totalOf"]>[0],
  ): QuestUsageSum {
    const sum: QuestUsageSum = {
      entries: 0,
      costUsd: 0,
      billedUsd: 0,
      apiEquivalentUsd: 0,
      unpriced: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      requests: 0,
      turns: 0,
      durationSec: 0,
    };
    for (const entry of entries) {
      sum.entries++;
      if (entry.costKind === "unknown" || entry.costUsd == null) {
        sum.unpriced++;
      } else if (entry.costKind === "billed") {
        sum.billedUsd += entry.costUsd;
      } else {
        sum.apiEquivalentUsd += entry.costUsd;
      }
      sum.inputTokens += entry.inputTokens ?? 0;
      sum.outputTokens += entry.outputTokens ?? 0;
      sum.cacheReadTokens += entry.cacheReadTokens ?? 0;
      sum.cacheWriteTokens += entry.cacheWriteTokens ?? 0;
      sum.requests += entry.requests ?? 0;
      sum.turns += entry.turns ?? 0;
      sum.durationSec += entry.durationSec ?? 0;
    }
    sum.billedUsd = this.cents(sum.billedUsd);
    sum.apiEquivalentUsd = this.cents(sum.apiEquivalentUsd);
    sum.costUsd = this.cents(sum.billedUsd + sum.apiEquivalentUsd);
    return sum;
  }

  /**
   * Dollars to a hundredth of a cent: floating sums drift otherwise.
   */
  protected cents(value: number): number {
    return Math.round(value * 10_000) / 10_000;
  }

  protected defined<T extends Record<string, unknown>>(values: T): Partial<T> {
    return Object.fromEntries(
      Object.entries(values).filter(
        ([, it]) => it !== undefined && it !== null,
      ),
    ) as Partial<T>;
  }
}
