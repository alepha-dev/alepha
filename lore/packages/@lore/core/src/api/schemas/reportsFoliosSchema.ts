import { type Infer, z } from "alepha";

import {
  reportsFigureSchema,
  reportsPeriodSchema,
} from "./reportsFigureSchema.ts";

const folio = z.object({
  shortId: z.integer(),
  title: z.string(),
});

/**
 * The Reports Folios tab (#Q5980): what was written in the period, and the
 * state of the whole library. Titles and dates only: a protected folio's
 * content is encrypted, and no report reads one.
 */
export const reportsFoliosSchema = z.object({
  period: reportsPeriodSchema,
  /**
   * Every folio of the project, whatever the period.
   */
  total: z.integer(),
  created: reportsFigureSchema,
  /**
   * The revisions saved, a folio's first version aside.
   */
  revised: reportsFigureSchema,
  /**
   * The folios nobody revised for `days`.
   */
  stale: z.object({ count: z.integer(), days: z.integer() }),
  /**
   * The folios no quest, epic or folio links to. A pinned one is not: it is
   * read without a link.
   */
  unlinked: z.integer(),
  /**
   * Per top-level directory. No name is the project's root.
   */
  directories: z.array(
    z.object({ name: z.string().optional(), folios: z.integer() }),
  ),
  linked: z.array(folio.extend({ links: z.integer() })),
  tidy: z.object({
    /**
     * Pinned ones first, then the oldest.
     */
    stale: z.array(folio.extend({ days: z.number() })),
    /**
     * The oldest first.
     */
    unlinked: z.array(folio),
  }),
});

export type ReportsFolios = Infer<typeof reportsFoliosSchema>;
