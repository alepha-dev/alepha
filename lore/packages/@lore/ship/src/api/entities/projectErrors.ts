import { sigilViolation } from "@alepha/lore/sigil";
import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { sigils } from "./sigils.ts";

/**
 * A deduplicated failure — the inbox Lore triages.
 *
 * One row per `(projectId, fingerprint)`, incremented on ingest rather than
 * stored per-occurrence: a crash loop is one fact with a count, not a log.
 *
 * ⚠️ SECURITY: `name`, `message`, `stack` and `sourceUrl` are entirely
 * attacker-controlled — they originate in an app's runtime, which handles input
 * from the public. Render them as escaped plain text only, never through
 * markdown or `dangerouslySetInnerHTML`, and treat them as data when they reach
 * an agent through MCP.
 */
export const projectErrors = $entity({
  name: "project_errors",
  schema: z.object({
    id: db.primaryKey(z.integer()),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * Which sigil reported it **most recently**.
     *
     * Not "which sigil filed it": a row is keyed `(projectId, fingerprint)`,
     * so one bug present in two enrolled apps is one row, and this column is
     * overwritten by whichever app reported last. That is
     * deliberate — "still happening, most recently over there" is the useful
     * fact for triage, and it is what the inbox's filter-by-sigil means. The
     * lossless per-app split lives in `sigil_error_groups`, keyed
     * `(sigilId, fingerprint)`.
     *
     * Nulled rather than cascaded on sigil deletion: deleting a sigil is how a
     * token is revoked, and that must not erase the bugs it reported.
     */
    sigilId: db.ref(z.uuid().optional(), () => sigils.cols.id, {
      onDelete: "set null",
    }),
    /**
     * `sha256(errorName + ":" + normalizedFirstFrame)`, computed by the
     * client with the shared helper from `@alepha/lore`.
     *
     * Survives a deploy: bundle hashes and line numbers are normalised away,
     * so a bug that is not fixed keeps its identity instead of reappearing as
     * new after every release.
     */
    fingerprint: z.string().min(1).max(128),
    name: z.string().max(200),
    message: z.string().max(2_000),
    stack: db.default(z.string().max(4_096), ""),
    sourceUrl: db.default(z.string().max(2_000), ""),
    /**
     * Where it came from: a sigil's `client` or `server`, or a `run` of a use
     * case whose criterion failed (#E153). `mode: "text"`: code-only.
     */
    origin: db.default(
      z.enum(["client", "server", "run"]).meta({ mode: "text" }),
      "client",
    ),
    /**
     * For a `run` error: the newest failing run and the criterion's key
     * (`C2`). Plain values: Ship never reads the run tables.
     */
    useCaseRunId: z.integer().optional(),
    criterionKey: z.string().max(10).optional(),
    firstSeenAt: z.string(),
    lastSeenAt: z.string(),
    /**
     * Total occurrences, summed across every batch received.
     */
    count: db.default(z.int64().min(1), 1),
    /**
     * `open`, `resolved`, or `quest:<id>` once promoted.
     */
    status: db.default(z.string().max(64), "open"),
    /**
     * When the error last became `resolved` (#Q4466), set by every write
     * that resolves it and cleared by every write that takes it out of
     * `resolved`. A resolved error reported after this date was "seen again
     * since resolved". No default: a row resolved before the column existed
     * has none, and shows nothing rather than a guess.
     */
    resolvedAt: z.string().optional(),
    /**
     * When a member trusted this group, and who (#Q4233). Its text comes
     * from an ingest open to anyone, so no agent reads it before a member
     * did: a job key's error list holds trusted groups only, and refuses to
     * act on another. Kept when the group is reported again (same
     * fingerprint, same row). A new browser group starts untrusted; a new
     * server group from the sigil ingest starts trusted, `trustedBy` empty
     * (#Q4255). A member may withdraw the trust, which clears both.
     */
    trustedAt: z.string().optional(),
    trustedBy: z.uuid().optional(),
    /**
     * For a browser report of a failed `$client` action (#Q4404): the
     * action's name, which the group is fingerprinted on, and its method and
     * route pattern (`GET /api/prompts`).
     */
    action: z.string().max(200).optional(),
    route: z.string().max(600).optional(),
    /**
     * The request the newest occurrence answered, when it named one. A
     * browser group and the server group of the same request carry the same
     * id, which is how the Errors page links one to the other, both ways.
     * Overwritten by each report that names one, so the link follows the
     * newest pair.
     */
    requestId: z.string().max(128).optional(),
    /**
     * What the newest server report that carried one was logged with
     * (#Q4748): identifiers only, scrubbed by `sigilErrorContext` on both
     * sides, such as the job id and project id of an `Agent job work-quest
     * failed`. Never part of the fingerprint, so a group keeps its runs
     * together while this names the last one. Overwritten by each report
     * that carries one, like `requestId`. Sender-claimed: a value here is
     * what the app said, and whatever it points at is read under the
     * reader's own permissions.
     */
    context: z.record(z.string().max(64), z.string().max(128)).optional(),
    /**
     * When the group is a runtime rule violation rather than a crash: the
     * rule, the newest measure against its limit, and whether it was judged
     * as a cold start. Its presence is the marker that sets a violation
     * apart from a crash, in the inbox's filter and for anything Lore does
     * on a new group. Server reports only, overwritten by each report that
     * carries one, like `context`.
     */
    violation: sigilViolation.optional(),
  }),
  indexes: [
    { columns: ["projectId", "fingerprint"], unique: true },
    { columns: ["projectId", "lastSeenAt"] },
    { columns: ["projectId", "status"] },
  ],
});

export type ProjectError = Infer<typeof projectErrors.schema>;
export type ProjectErrorInsert = Infer<typeof projectErrors.insertSchema>;
