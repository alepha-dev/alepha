import { type Infer, z } from "alepha";

import {
  reportsFigureSchema,
  reportsPeriodSchema,
  reportsPointSchema,
} from "./reportsFigureSchema.ts";

const share = z.object({
  /**
   * The value the matching filter takes, empty for what has none.
   */
  key: z.text(),
  received: z.integer(),
  shipped: z.integer(),
  /**
   * Received to shipped, the median.
   */
  minutes: z.number().optional(),
});

/**
 * The Reports Feedback tab (#Q5976): from received to shipped. A feedback is
 * shipped once every quest it became is done. Durations are in minutes.
 */
export const reportsFeedbackSchema = z.object({
  period: reportsPeriodSchema,
  received: reportsFigureSchema,
  /**
   * Received to accepted or rejected, the median.
   */
  answered: reportsFigureSchema,
  /**
   * Waiting for an answer now, whenever it came.
   */
  waiting: z.integer(),
  /**
   * Received to shipped, the median over what the period received.
   */
  shipping: reportsFigureSchema,
  shippingP85: z.number().optional(),
  /**
   * How many shipped in each point, whenever they were received.
   */
  shipped: z.array(reportsPointSchema),
  /**
   * How far what the period received has come.
   */
  steps: z.object({
    received: z.integer(),
    accepted: z.integer(),
    withQuest: z.integer(),
    shipped: z.integer(),
  }),
  by: z.object({
    page: z.array(share),
    area: z.array(share),
  }),
  /**
   * What somebody still waits for, the oldest first.
   */
  open: z.array(
    z.object({
      shortId: z.integer(),
      title: z.string(),
      minutes: z.number(),
      state: z.enum(["waiting", "accepted", "noQuest"]),
    }),
  ),
  /**
   * Every page of the period, before the page filter: the filter's options.
   */
  pages: z.array(z.text()),
});

export type ReportsFeedback = Infer<typeof reportsFeedbackSchema>;
