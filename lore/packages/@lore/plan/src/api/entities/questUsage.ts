import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { questUsageCostKindSchema } from "../schemas/questUsageCostKindSchema.ts";
import { questUsageSourceSchema } from "../schemas/questUsageSourceSchema.ts";
import { quests } from "./quests.ts";

/**
 * What working a quest cost (#E212, #Q5134): one row per session or job
 * that worked it, and per model, added at any time by any agent, a
 * completed quest included (a review after the close).
 *
 * Tokens are kept apart, never folded: `inputTokens` is fresh input, the
 * cache's reads and writes are their own columns, since a cache read costs
 * about a tenth of a fresh token. `source` says how far the figures are
 * trusted, and the headline total sums `job` and `measured` rows only;
 * `self-reported` ones are summed apart (`QuestUsageService.totalOf`).
 *
 * Hangs off its quest with `cascade` (a hard delete wipes its usage) and
 * off `projects` the same way. A leaf: nothing references it.
 */
export const questUsage = $entity({
  name: "quest_usage",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    questId: db.ref(z.integer(), () => quests.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The agent: Bay's adapter names (`claude`, `copilot`, `antigravity`),
     * `gemini-cli` and `codex` for interactive sessions, or any other id.
     * A free string, no mapping table.
     */
    agent: z.string().min(1).max(64),
    /**
     * The model the figures are for: one row per model. Absent when the
     * agent did not say.
     */
    model: z.string().max(128).optional(),
    /**
     * Fresh input tokens, the cache's reads and writes excluded.
     */
    inputTokens: z.integer().min(0).optional(),
    outputTokens: z.integer().min(0).optional(),
    cacheReadTokens: z.integer().min(0).optional(),
    cacheWriteTokens: z.integer().min(0).optional(),
    /**
     * Requests, for an agent that bills by the request (Copilot's premium
     * requests).
     */
    requests: z.integer().min(0).optional(),
    turns: z.integer().min(0).optional(),
    durationSec: z.integer().min(0).optional(),
    /**
     * Dollars, with what they are in `costKind`. Absent when `unknown`.
     */
    costUsd: z.number().min(0).optional(),
    costKind: questUsageCostKindSchema.meta({ mode: "text" }),
    source: questUsageSourceSchema.meta({ mode: "text" }),
    /**
     * Who recorded it: the caller, or a job's starter for a `job` row.
     */
    authorId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The agent job whose totals this is, on a `job` row: a soft reference
     * to `host_jobs`, whose history outlives nothing here.
     */
    jobId: z.uuid().optional(),
    /**
     * Set on a `job` row cut from a job that worked several quests
     * (#Q5135): how the job's totals were shared across them. `time`: by
     * each quest's accept-to-complete window; `message`: by what the job's
     * own transcript says was spent in each window (#Q5165, Claude jobs).
     */
    split: z.enum(["time", "message"]).meta({ mode: "text" }).optional(),
    /**
     * The model price row an API-equivalent cost was computed with, so a
     * later price change recomputes nothing already priced.
     */
    priceRef: z.string().max(64).optional(),
  }),
  indexes: [
    // A quest's entries, oldest first.
    { columns: ["questId", "createdAt"] },
    // A project's usage over a period (the dashboard).
    { columns: ["projectId", "createdAt"] },
    // A job's entries: a rerun adds its own, never overwrites.
    { columns: ["jobId"] },
  ],
});

export type QuestUsage = Infer<typeof questUsage.schema>;
