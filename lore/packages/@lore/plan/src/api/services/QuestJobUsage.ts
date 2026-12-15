import type { HostJobSummary, HostJobTotals } from "@lore/core/api";
import type { AgentJobStepsValue } from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { quests } from "../entities/quests.ts";
import { questUsage } from "../entities/questUsage.ts";
import type { QuestUsageCostKind } from "../schemas/questUsageCostKindSchema.ts";
import { ModelPriceService } from "./ModelPriceService.ts";

/**
 * An agent job's totals become usage entries on the quests it worked
 * (#E212, #Q5135), when it ends.
 *
 * - **Which quests**: those its steps say it accepted (`steps.quests`). One
 *   quest takes the whole; several share it by time (epic decision 7): each
 *   gets the share of the job's tokens, requests and dollars matching its
 *   accept-to-complete window, per model, marked as a split. A job that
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

    const shares = this.sharesOf(
      targets.map((it) => it.step),
      job.endedAt,
    );
    const split = targets.length > 1;
    const parts = this.partsOf(job, totals);
    let written = 0;
    for (const [index, { quest }] of targets.entries()) {
      for (const part of parts) {
        const share = this.slice(part, shares, index);
        // No dollars from the agent: priced from the model's row (#Q5136).
        const priced = await this.prices.price(share);
        await this.rows.create({
          projectId: job.projectId,
          questId: quest!.id,
          ...share,
          ...priced,
          source: "job",
          jobId: job.id,
          ...(job.startedBy ? { authorId: job.startedBy } : {}),
          ...(split ? { split: "time" as const } : {}),
        });
        written++;
      }
    }
    return written;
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
   * One quest's cut of a part: each count by its share, the remainder of
   * the rounding on the last quest so the cuts add up to the whole.
   */
  public slice(
    part: JobUsagePart,
    shares: number[],
    index: number,
  ): Omit<JobUsagePart, never> {
    const cut = (value: number | undefined, round: boolean) => {
      if (value === undefined || value === null) return undefined;
      const each = shares.map((share) =>
        round ? Math.floor(value * share) : value * share,
      );
      if (!round) {
        return Math.round((each[index] ?? 0) * 1_000_000) / 1_000_000;
      }
      const given = each.reduce((a, b) => a + b, 0);
      return index === shares.length - 1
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
      const value = cut(part[key], true);
      if (value !== undefined) out[key] = value;
    }
    const cost = cut(part.costUsd, false);
    if (cost !== undefined) out.costUsd = cost;
    return out;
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
