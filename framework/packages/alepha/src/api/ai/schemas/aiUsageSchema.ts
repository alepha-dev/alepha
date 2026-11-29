import { type Infer, z } from "alepha";

/**
 * Tokens spent over the period by one slice of the report (a user, a model,
 * a day, or all of them). `inputTokens` includes `cachedInputTokens`: the
 * cache reads are a part of the input, not beside it.
 *
 * `cost` is the estimated spend, in the report's `currency`, present only
 * when every model the slice used has a price in the `api.ai` parameter: a
 * partial sum would read as the whole.
 */
const tokens = {
  inputTokens: z.integer(),
  outputTokens: z.integer(),
  cachedInputTokens: z.integer(),
  /**
   * Model calls: one per assistant message the turns recorded.
   */
  calls: z.integer(),
  cost: z.number().optional(),
};

/**
 * The admin AI usage report: who consumed what over one month, from the
 * assistant messages of `ai_messages`.
 */
export const aiUsageSchema = z.object({
  /**
   * `YYYY-MM`, the month reported.
   */
  month: z.text(),
  /**
   * First instant of the month, inclusive, ISO.
   */
  from: z.text(),
  /**
   * First instant of the next month, exclusive, ISO.
   */
  to: z.text(),
  /**
   * ISO 4217 code of every `cost`, from the `api.ai` parameter.
   */
  currency: z.text(),
  /**
   * Models used over the month that have no price: their tokens are counted,
   * their spend is not, and any slice that used one carries no `cost`.
   */
  unpricedModels: z.array(z.text()),
  totals: z.object({
    ...tokens,
    conversations: z.integer(),
    users: z.integer(),
  }),
  /**
   * One row per day that saw a call, in order. `day` is `YYYY-MM-DD`.
   */
  byDay: z.array(z.object({ day: z.text(), ...tokens })),
  /**
   * One row per model, most tokens first. A call that recorded no model
   * reads `model: ""`.
   */
  byModel: z.array(z.object({ model: z.text(), ...tokens })),
  /**
   * One row per user, most tokens first. `user` is the account's summary
   * when the app registers `alepha/api/users` and the account still exists.
   */
  byUser: z.array(
    z.object({
      userId: z.text(),
      user: z
        .object({
          email: z.text().optional(),
          username: z.text().optional(),
          firstName: z.text().optional(),
          lastName: z.text().optional(),
        })
        .optional(),
      conversations: z.integer(),
      ...tokens,
    }),
  ),
});

export type AiUsage = Infer<typeof aiUsageSchema>;
