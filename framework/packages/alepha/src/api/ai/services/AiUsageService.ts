import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  $repository,
  RepositoryProvider,
  SqlExpressionProvider,
} from "alepha/orm";

import { aiMessageEntity } from "../entities/aiMessageEntity.ts";
import type { AiUsage } from "../schemas/aiUsageSchema.ts";
import { AiSettings } from "./AiSettings.ts";

/**
 * Tokens of one slice of the report, before pricing.
 */
interface AiUsageTokens {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  calls: number;
}

/**
 * One price of the `api.ai` parameter, per million tokens.
 */
interface AiUsagePrice {
  model: string;
  input: number;
  cachedInput?: number;
  output: number;
}

/**
 * The admin AI usage report: tokens per user, per model and per day over a
 * month, and their estimated spend where the `api.ai` parameter prices the
 * model.
 *
 * Four aggregates over the assistant rows of `ai_messages` in the month,
 * each a single grouped query on the `createdAt` index, so the report costs
 * the same on D1 whatever the number of users. Nothing is stored: it reads
 * what the turns already recorded.
 */
export class AiUsageService {
  protected readonly messages = $repository(aiMessageEntity);
  protected readonly sqlx = $inject(SqlExpressionProvider);
  protected readonly repositoryProvider = $inject(RepositoryProvider);
  protected readonly settings = $inject(AiSettings);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The ISO currency of a price nobody named.
   */
  public static readonly DEFAULT_CURRENCY = "USD";

  /**
   * The report for `month` (`YYYY-MM`, UTC), the current month by default.
   */
  public async usage(month?: string): Promise<AiUsage> {
    const { from, to, key } = this.period(month);
    const settings = await this.settings.load();
    const prices = settings.prices ?? [];
    const t = this.messages.table;
    const where = {
      role: { eq: "assistant" as const },
      createdAt: { gte: from, lt: to },
    };
    const sums = {
      inputTokens: { sum: true },
      outputTokens: { sum: true },
      cachedInputTokens: { sum: true },
      id: { count: true },
    } as const;

    const [byUserModel, conversationsByUser, overall, byDay] =
      await Promise.all([
        this.messages.aggregate({
          select: { userId: true, model: true, ...sums },
          where,
          groupBy: ["userId", "model"],
        }),
        this.messages.aggregate({
          select: { userId: true, conversationId: { countDistinct: true } },
          where,
          groupBy: ["userId"],
        }),
        this.messages.aggregate({
          select: {
            conversationId: { countDistinct: true },
            userId: { countDistinct: true },
          },
          where,
        }),
        this.messages.aggregate({
          select: { day: { expr: this.sqlx.dateDay(t.createdAt) }, ...sums },
          where,
          groupBy: ["day"],
          orderBy: "day",
        }),
      ]);

    const rows = byUserModel.map((row) => ({
      userId: String(row.userId),
      model: row.model ?? "",
      ...this.tokensOf(row),
    }));
    const unpriced = new Set(
      rows
        .map((row) => row.model)
        .filter((model) => !prices.some((p) => p.model === model)),
    );

    const users = new Map<string, AiUsageTokens & { models: Set<string> }>();
    const models = new Map<string, AiUsageTokens & { cost?: number }>();
    for (const row of rows) {
      const user = users.get(row.userId) ?? {
        ...this.zero(),
        models: new Set(),
      };
      this.add(user, row);
      user.models.add(row.model);
      users.set(row.userId, user);
      const model = models.get(row.model) ?? this.zero();
      this.add(model, row);
      models.set(row.model, model);
    }

    const conversations = new Map(
      conversationsByUser.map((row) => [
        String(row.userId),
        Number(row.conversationId?.countDistinct ?? 0),
      ]),
    );
    const summaries = await this.userSummaries([...users.keys()]);
    const weight = (s: AiUsageTokens) => s.inputTokens + s.outputTokens;

    const totals = rows.reduce((sum, row) => this.add(sum, row), this.zero());
    const allModels = new Set(rows.map((row) => row.model));

    return {
      month: key,
      from,
      to,
      // Checked again here: a version saved under an older schema comes back
      // as stored, and `Intl` throws on a code that is not one.
      currency: /^[A-Z]{3}$/.test(settings.currency ?? "")
        ? (settings.currency as string)
        : AiUsageService.DEFAULT_CURRENCY,
      unpricedModels: [...unpriced].sort(),
      totals: {
        ...totals,
        cost: this.costOf(rows, prices, allModels),
        conversations: Number(overall[0]?.conversationId?.countDistinct ?? 0),
        users: Number(overall[0]?.userId?.countDistinct ?? 0),
      },
      byDay: byDay.map((row) => ({
        day: String(row.day).slice(0, 10),
        ...this.tokensOf(row),
      })),
      byModel: [...models.entries()]
        .map(([model, sum]) => ({
          model,
          ...sum,
          cost: this.costOf(
            rows.filter((r) => r.model === model),
            prices,
            new Set([model]),
          ),
        }))
        .sort((a, b) => weight(b) - weight(a)),
      byUser: [...users.entries()]
        .map(([userId, { models: used, ...sum }]) => ({
          userId,
          user: summaries.get(userId),
          conversations: conversations.get(userId) ?? 0,
          ...sum,
          cost: this.costOf(
            rows.filter((r) => r.userId === userId),
            prices,
            used,
          ),
        }))
        .sort((a, b) => weight(b) - weight(a)),
    };
  }

  /**
   * The month's bounds, `[from, to)`, as ISO instants.
   */
  protected period(month?: string): { from: string; to: string; key: string } {
    const key =
      month ?? new Date(this.dateTime.nowMillis()).toISOString().slice(0, 7);
    const [year, index] = key.split("-").map(Number) as [number, number];
    return {
      key,
      from: new Date(Date.UTC(year, index - 1, 1)).toISOString(),
      to: new Date(Date.UTC(year, index, 1)).toISOString(),
    };
  }

  /**
   * The sums of one aggregate row, as numbers: Postgres answers a `SUM` of
   * integers as a string.
   */
  protected tokensOf(row: {
    inputTokens?: { sum: number | null } | null;
    outputTokens?: { sum: number | null } | null;
    cachedInputTokens?: { sum: number | null } | null;
    id?: { count: number } | null;
  }): AiUsageTokens {
    return {
      inputTokens: Number(row.inputTokens?.sum ?? 0),
      outputTokens: Number(row.outputTokens?.sum ?? 0),
      cachedInputTokens: Number(row.cachedInputTokens?.sum ?? 0),
      calls: Number(row.id?.count ?? 0),
    };
  }

  protected zero(): AiUsageTokens {
    return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, calls: 0 };
  }

  protected add<T extends AiUsageTokens>(sum: T, row: AiUsageTokens): T {
    sum.inputTokens += row.inputTokens;
    sum.outputTokens += row.outputTokens;
    sum.cachedInputTokens += row.cachedInputTokens;
    sum.calls += row.calls;
    return sum;
  }

  /**
   * The estimated spend of `rows`, or `undefined` when one of `models` has
   * no price: a sum missing a model would read as the whole.
   *
   * A cache read is a part of the input: it is charged at `cachedInput`, and
   * the rest of the input at `input`.
   */
  protected costOf(
    rows: Array<AiUsageTokens & { model: string }>,
    prices: AiUsagePrice[],
    models: Set<string>,
  ): number | undefined {
    if (models.size === 0) {
      return prices.length > 0 ? 0 : undefined;
    }
    let cost = 0;
    for (const model of models) {
      const price = prices.find((p) => p.model === model);
      if (!price) {
        return undefined;
      }
      for (const row of rows) {
        if (row.model !== model) continue;
        const cached = Math.min(row.cachedInputTokens, row.inputTokens);
        cost +=
          ((row.inputTokens - cached) * price.input +
            cached * (price.cachedInput ?? price.input) +
            row.outputTokens * price.output) /
          1_000_000;
      }
    }
    return cost;
  }

  /**
   * Each user's name and email, when the app registers `alepha/api/users`.
   *
   * The `users` repository is looked up in the registry rather than
   * imported, as `PaymentService` does: `alepha/api/ai` does not depend on
   * the users module. An id that is not a UUID (an app keying its users
   * otherwise) is left out of the query, which Postgres would refuse.
   */
  protected async userSummaries(
    ids: string[],
  ): Promise<Map<string, NonNullable<AiUsage["byUser"][number]["user"]>>> {
    const out = new Map<
      string,
      NonNullable<AiUsage["byUser"][number]["user"]>
    >();
    const uuids = ids.filter((id) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      ),
    );
    const repository = this.repositoryProvider
      .getRepositories()
      .find((repo) => repo.entity.name === "users");
    if (!repository || uuids.length === 0) {
      return out;
    }
    // In slices: every id is a bound parameter, and D1 takes 100 a
    // statement, so a month with more active users than that would fail.
    const size = Math.max(1, repository.provider.maxBoundParameters - 10);
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < uuids.length; i += size) {
      rows.push(
        ...((await repository.findMany({
          where: { id: { inArray: uuids.slice(i, i + size) } },
        } as never)) as Array<Record<string, unknown>>),
      );
    }
    for (const row of rows) {
      const text = (key: string) =>
        typeof row[key] === "string" ? (row[key] as string) : undefined;
      out.set(String(row.id), {
        email: text("email"),
        username: text("username"),
        firstName: text("firstName"),
        lastName: text("lastName"),
      });
    }
    return out;
  }
}
