import type { HostJobSummary, HostJobTotals } from "@lore/core/api";
import type { AgentJobStepsValue } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import type { ModelPrice } from "../entities/modelPrices.ts";
import { quests } from "../entities/quests.ts";
import { questUsage } from "../entities/questUsage.ts";
import type { QuestUsageCostKind } from "../schemas/questUsageCostKindSchema.ts";
import { ModelPriceService } from "./ModelPriceService.ts";

/**
 * An agent job's totals become usage entries on the quests it worked
 * (#E212, #Q5135), when it ends.
 *
 * - **Which quests**: those its steps say it accepted (`steps.quests`). One
 *   quest takes the whole; several share it (epic decision 7), per model,
 *   marked as a split: a Claude job by what its own transcript says was
 *   spent in each quest's accept-to-complete window (`message`, #Q5165),
 *   any other by the share of time each window took (`time`). A job that
 *   accepted no quest (feedback, chat, an epic review) writes nothing.
 * - **One entry per model**: Claude's `modelUsage`, Bay's `models`; else one
 *   entry with the model the job named, or none.
 * - **Cost kind**: Claude Code computes its dollars client-side whatever the
 *   account, so they are `billed` only on an `ANTHROPIC_API_KEY` account,
 *   `api-equivalent` otherwise; no dollars is `unknown`.
 * - **Never twice**: a job's entries are written once, so an end raised
 *   again adds nothing; a rerun is another job, with its own entries.
 *
 * Written as the job's starter, `source: "job"`, with the job's id.
 */
export class QuestJobUsage {
  /**
   * The account variables whose dollars are charged as they are counted.
   */
  public static readonly BILLED_ENVS = new Set(["ANTHROPIC_API_KEY"]);

  protected readonly log = $logger();
  protected readonly rows = $repository(questUsage);
  protected readonly quests = $repository(quests);
  protected readonly prices = $inject(ModelPriceService);

  protected readonly onJobEnded = $hook({
    on: "host:job:ended",
    handler: async ({ job, totals, steps }) => {
      try {
        await this.record(job, totals, steps);
      } catch (error) {
        this.log.warn("could not record an ended job's usage on its quests", {
          jobId: job.id,
          error,
        });
      }
    },
  });

  /**
   * Writes the job's entries; answers how many.
   */
  public async record(
    job: HostJobSummary,
    totals: HostJobTotals | undefined,
    steps: AgentJobStepsValue | undefined,
  ): Promise<number> {
    if (job.kind !== "agent" || !totals || !this.hasFigures(totals)) return 0;
    const worked = (steps?.quests ?? []).filter((it) => it.acceptedAt);
    if (worked.length === 0) return 0;
    const already = await this.rows.findOne({
      where: { jobId: { eq: job.id } },
    });
    if (already) return 0;
    const rows = await this.quests.findMany({
      where: {
        projectId: { eq: job.projectId },
        shortId: { inArray: worked.map((it) => it.shortId) },
      },
    });
    const byShortId = new Map(rows.map((row) => [row.shortId, row]));
    const targets = worked
      .map((it) => ({ step: it, quest: byShortId.get(it.shortId) }))
      .filter((it) => it.quest !== undefined);
    if (targets.length === 0) return 0;

    const windows = targets.map((it) => it.step);
    const shares = this.sharesOf(windows, job.endedAt);
    // A Claude job's transcript says what was spent when (#Q5165): each
    // quest gets what its window spent, per model. Without it (an ACP
    // agent, a transcript missing), the time split stands.
    const exact =
      targets.length > 1
        ? this.messageSharesOf(windows, totals.timeline, job.endedAt)
        : undefined;
    const split = targets.length > 1;
    const parts = this.partsOf(job, totals);
    // Resolve price rows once per distinct model needing pricing before the
    // quest loop so multi-quest jobs never trip `db.repeated-query` on
    // `model_prices` (#Q5495).
    const modelsToPrice = parts
      .filter(
        (part) =>
          part.costUsd == null && part.costKind === "unknown" && !!part.model,
      )
      .map((part) => part.model as string);
    const priceRows: Map<string, ModelPrice> =
      modelsToPrice.length > 0
        ? await this.prices.findByModels(modelsToPrice)
        : new Map();

    const entries: Parameters<typeof this.rows.createMany>[0] = [];
    for (const [index, { quest }] of targets.entries()) {
      for (const part of parts) {
        // A model the transcript does not name keeps the time split.
        const byMessage = exact?.get(part.model ?? "");
        const share = this.slice(
          part,
          byMessage?.weight ?? shares,
          index,
          byMessage?.tokens,
        );
        // A quest the transcript says spent nothing with this model.
        if (this.isEmpty(share)) continue;
        // No dollars from the agent: priced from the model's row (#Q5136).
        const priceRow =
          share.costUsd == null && share.costKind === "unknown" && share.model
            ? priceRows.get(share.model)
            : undefined;
        const priced = priceRow
          ? this.prices.costOf(share, priceRow)
          : undefined;
        entries.push({
          projectId: job.projectId,
          questId: quest!.id,
          ...share,
          ...priced,
          source: "job",
          jobId: job.id,
          ...(job.startedBy ? { authorId: job.startedBy } : {}),
          ...(split
            ? { split: byMessage ? ("message" as const) : ("time" as const) }
            : {}),
        });
      }
    }
    if (entries.length === 0) return 0;
    await this.rows.createMany(entries);
    return entries.length;
  }

  /**
   * Each quest's share of the job, by its accept-to-complete window (a
   * quest left open runs to the job's end). Shares add up to 1; windows of
   * no length share equally.
   */
  public sharesOf(
    quests: Pick<
      AgentJobStepsValue["quests"][number],
      "acceptedAt" | "completedAt"
    >[],
    endedAt: string | undefined,
  ): number[] {
    const end = endedAt ? Date.parse(endedAt) : Number.NaN;
    const lengths = quests.map((it) => {
      const from = Date.parse(it.acceptedAt ?? "");
      const to = it.completedAt ? Date.parse(it.completedAt) : end;
      const length = to - from;
      return Number.isFinite(length) && length > 0 ? length : 0;
    });
    const sum = lengths.reduce((a, b) => a + b, 0);
    if (sum <= 0) return quests.map(() => 1 / quests.length);
    return lengths.map((it) => it / sum);
  }

  /**
   * Each quest's share of what the job spent with each model, from its
   * timeline (#Q5165): a stretch counts for the quest whose
   * accept-to-complete window holds its start (the latest accepted, when
   * windows overlap), or, outside every window (setup before the first
   * accept, wrap-up after the last complete), for the nearest one.
   *
   * Per model: `tokens` gives each token kind its own shares, so a quest
   * gets the cache reads and the output its own window spent; `weight`
   * weighs a stretch's tokens at Claude's price ratios (output five times
   * input, a cache read a tenth, a cache write a quarter more) and shares
   * the model's dollars, turns and time. A kind the timeline never saw has
   * no shares and follows `weight`. Nothing when the timeline is empty.
   */
  public messageSharesOf(
    quests: Pick<
      AgentJobStepsValue["quests"][number],
      "acceptedAt" | "completedAt"
    >[],
    timeline: HostJobTotals["timeline"],
    endedAt: string | undefined,
  ): Map<string, MessageShares> | undefined {
    if (!timeline?.length || quests.length === 0) return undefined;
    const end = endedAt ? Date.parse(endedAt) : Number.POSITIVE_INFINITY;
    const windows = quests.map((it) => {
      const from = Date.parse(it.acceptedAt ?? "");
      const to = it.completedAt ? Date.parse(it.completedAt) : end;
      return { from, to: Number.isFinite(to) ? to : Number.POSITIVE_INFINITY };
    });
    const questOf = (at: number): number => {
      let inside = -1;
      for (const [index, window] of windows.entries()) {
        if (at >= window.from && at <= window.to) {
          if (inside < 0 || window.from >= windows[inside]!.from) {
            inside = index;
          }
        }
      }
      if (inside >= 0) return inside;
      let nearest = 0;
      let distance = Number.POSITIVE_INFINITY;
      for (const [index, window] of windows.entries()) {
        const gap = at < window.from ? window.from - at : at - window.to;
        if (gap < distance) {
          distance = gap;
          nearest = index;
        }
      }
      return nearest;
    };
    const kinds = [
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
    ] as const;
    const sums = new Map<
      string,
      Record<(typeof kinds)[number] | "weight", number[]>
    >();
    for (const bucket of timeline) {
      const at = Date.parse(bucket.at);
      if (!Number.isFinite(at)) continue;
      const weight =
        bucket.inputTokens +
        bucket.outputTokens * 5 +
        bucket.cacheReadTokens * 0.1 +
        bucket.cacheWriteTokens * 1.25;
      if (weight <= 0) continue;
      const index = questOf(at);
      const key = bucket.model ?? "";
      const row =
        sums.get(key) ??
        (Object.fromEntries(
          [...kinds, "weight"].map((it) => [it, quests.map(() => 0)]),
        ) as Record<(typeof kinds)[number] | "weight", number[]>);
      row.weight[index]! += weight;
      for (const kind of kinds) row[kind][index]! += bucket[kind];
      sums.set(key, row);
    }
    const normal = (row: number[]) => {
      const sum = row.reduce((a, b) => a + b, 0);
      return sum > 0 ? row.map((it) => it / sum) : undefined;
    };
    const shares = new Map<string, MessageShares>();
    for (const [key, row] of sums) {
      const weight = normal(row.weight);
      if (!weight) continue;
      const tokens: MessageShares["tokens"] = {};
      for (const kind of kinds) {
        const share = normal(row[kind]);
        if (share) tokens[kind] = share;
      }
      shares.set(key, { weight, tokens });
    }
    return shares.size > 0 ? shares : undefined;
  }

  /**
   * The job's figures, one part per model: what a quest's entries are cut
   * from. Turns and duration ride on the first part only, so a sum over a
   * job's entries counts them once.
   */
  public partsOf(job: HostJobSummary, totals: HostJobTotals): JobUsagePart[] {
    const agent = totals.agent ?? job.input.agent ?? "unknown";
    const durationSec =
      job.startedAt && job.endedAt
        ? Math.max(
            0,
            Math.round(
              (Date.parse(job.endedAt) - Date.parse(job.startedAt)) / 1000,
            ),
          )
        : undefined;
    const kindOf = (cost: number | undefined): QuestUsageCostKind =>
      cost === undefined
        ? "unknown"
        : totals.accountEnv && QuestJobUsage.BILLED_ENVS.has(totals.accountEnv)
          ? "billed"
          : "api-equivalent";
    const models = totals.models ?? [];
    const parts: JobUsagePart[] =
      models.length > 0
        ? models.map((it) => ({
            agent,
            model: it.model,
            inputTokens: it.inputTokens,
            outputTokens: it.outputTokens,
            cacheReadTokens: it.cacheReadTokens,
            cacheWriteTokens: it.cacheWriteTokens,
            costUsd: it.costUsd,
            costKind: kindOf(it.costUsd),
          }))
        : [
            {
              agent,
              model: job.input.model ?? undefined,
              // Fresh input: Bay's `inputTokens` counts the cache. With
              // the cache unknown (an older Bay), it is all there is.
              inputTokens:
                totals.inputTokens === undefined
                  ? undefined
                  : Math.max(
                      0,
                      totals.inputTokens -
                        (totals.cacheReadTokens ?? 0) -
                        (totals.cacheWriteTokens ?? 0),
                    ),
              outputTokens: totals.outputTokens,
              cacheReadTokens: totals.cacheReadTokens,
              cacheWriteTokens: totals.cacheWriteTokens,
              costUsd: totals.costUsd,
              costKind: kindOf(totals.costUsd),
            },
          ];
    // The main model first: the one that cost or wrote the most.
    parts.sort(
      (a, b) =>
        (b.costUsd ?? 0) - (a.costUsd ?? 0) ||
        (b.outputTokens ?? 0) - (a.outputTokens ?? 0),
    );
    parts[0] = {
      ...parts[0]!,
      turns: totals.turns,
      durationSec,
    };
    return parts;
  }

  /**
   * One quest's cut of a part: each count by its share (a token kind by
   * its own when the transcript gave one), the remainder of the rounding
   * on the largest share so the cuts add up to the whole.
   */
  public slice(
    part: JobUsagePart,
    shares: number[],
    index: number,
    tokens: MessageShares["tokens"] = {},
  ): Omit<JobUsagePart, never> {
    const cut = (
      value: number | undefined,
      round: boolean,
      own: number[] = shares,
    ) => {
      if (value === undefined || value === null) return undefined;
      const each = own.map((share) =>
        round ? Math.floor(value * share) : value * share,
      );
      if (!round) {
        return Math.round((each[index] ?? 0) * 1_000_000) / 1_000_000;
      }
      const given = each.reduce((a, b) => a + b, 0);
      // The rounding's remainder goes to the largest share, so a quest
      // with none of a kind gets none of it.
      const top = own.indexOf(Math.max(...own));
      return index === top
        ? (each[index] ?? 0) + (value - given)
        : (each[index] ?? 0);
    };
    const out: JobUsagePart = {
      agent: part.agent,
      costKind: part.costKind,
      ...(part.model ? { model: part.model } : {}),
    };
    for (const key of [
      "inputTokens",
      "outputTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
      "requests",
      "turns",
      "durationSec",
    ] as const) {
      const value = cut(
        part[key],
        true,
        key in tokens ? tokens[key as keyof typeof tokens] : shares,
      );
      if (value !== undefined) out[key] = value;
    }
    const cost = cut(part.costUsd, false);
    if (cost !== undefined) out.costUsd = cost;
    return out;
  }

  protected isEmpty(part: JobUsagePart): boolean {
    return [
      part.inputTokens,
      part.outputTokens,
      part.cacheReadTokens,
      part.cacheWriteTokens,
      part.requests,
      part.turns,
      part.durationSec,
      part.costUsd,
    ].every((it) => !it);
  }

  protected hasFigures(totals: HostJobTotals): boolean {
    return [
      totals.turns,
      totals.inputTokens,
      totals.outputTokens,
      totals.costUsd,
      totals.models?.length || undefined,
    ].some((it) => it !== undefined && it !== null);
  }
}

/**
 * One model's shares of a job's quests, from its timeline (#Q5165): its
 * dollars, turns and time by `weight`, each token kind by its own.
 */
export interface MessageShares {
  weight: number[];
  tokens: Partial<
    Record<
      "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens",
      number[]
    >
  >;
}

/**
 * One model's figures of a job, before it is cut across quests.
 */
export interface JobUsagePart {
  agent: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  requests?: number;
  turns?: number;
  durationSec?: number;
  costUsd?: number;
  costKind: QuestUsageCostKind;
}
