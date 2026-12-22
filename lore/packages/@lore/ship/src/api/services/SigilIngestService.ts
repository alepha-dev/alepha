import type { SigilForwarded, SigilViolation } from "@alepha/lore/sigil";
import { sigilFingerprintSource } from "@alepha/lore/sigil";
import { sigilHost, sigilNormalizeReportedConfig } from "@alepha/lore/sigil";
import {
  sanitizeClientViolation,
  sigilErrorContext,
  sigilScrubUrl,
} from "@alepha/lore/sigil";
import {
  bucketIndex,
  REQUEST_BUCKETS,
  type VitalMetric,
} from "@alepha/lore/sigil";
import { ProjectSecurityService } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, sql } from "alepha/orm";

import { DeployAnalytics } from "../entities/deployAnalytics.ts";
import { projectErrors } from "../entities/projectErrors.ts";
import { sigilErrorGroups } from "../entities/sigilErrorGroups.ts";
import { type Sigil, type SigilKind, sigils } from "../entities/sigils.ts";
import { ErrorTrustEvents } from "./ErrorTrustEvents.ts";
import { ProjectErrorRuleService } from "./ProjectErrorRuleService.ts";
import { ProjectErrorThread } from "./ProjectErrorThread.ts";
import {
  type SigilVisitEvent,
  SigilVisitService,
} from "./SigilVisitService.ts";

/**
 * What one sigil is allowed to write, right now.
 *
 * The sigil's own kinds under the project's `sigils` master switch — and, for
 * `feedback` alone, the project's `feedback` flag on top. The three project
 * flags that used to be intersected in as well are retired; see
 * {@link SigilIngestService.gatesFor}, which is the definition this interface
 * only names.
 *
 * The one definition of what the sink accepts, applied by `absorb` on
 * write. The `GET /sigils/config` advertisement that used to share it is
 * gone.
 */
export interface SigilGates {
  views: boolean;
  errors: boolean;
  vitals: boolean;
  feedback: boolean;
}

/**
 * Turns one sigil envelope into rows.
 *
 * Almost everything here is an upsert into a bucket, never an append of an
 * event: what an operator asks of this data is an aggregate ("how many", "how
 * often", "how bad"), and computing aggregates from retained events costs
 * more every day the app succeeds. The one exception is the page view log
 * (`DeployAnalytics.pageviews`), kept 90 days, which is what counts distinct
 * visitors and visits exactly; sessions and visits are rows of their own
 * (`SigilVisitService`).
 *
 * ## Errors are written twice, on purpose
 *
 * `sigil_error_groups` dedups on `(sigilId, fingerprint)` and `projectErrors` on
 * `(projectId, fingerprint)`, and both are written for every accepted error.
 * They are not two copies of one thing — they answer two different questions:
 *
 * - *"Is this still happening over there?"* is per sigil, because an error
 *   budget shared across every app reporting into a project is nobody's budget.
 *   That is `sigil_error_groups`.
 * - *"Have we decided what to do about this bug?"* is one decision per bug, not
 *   one per place it was seen. An inbox that lists the same `TypeError` twice
 *   because a second app has it too is a worse inbox, and `projectErrors.status` —
 *   open, resolved, `quest:<id>` — is exactly the kind of state that must not
 *   fork. That is `projectErrors`.
 *
 * So the counts differ by design: a group's `count` is what that app saw, a
 * error's `count` is the project-wide total, which is the right sort key for
 * triage by blast radius. `projectErrors.sigilId` records the **most recent**
 * reporter, which is what the inbox's "filter by sigil" dropdown means; the
 * per-app breakdown lives in the groups, where it is not lossy.
 */
export class SigilIngestService {
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly rules = $inject(ProjectErrorRuleService);
  protected readonly trustEvents = $inject(ErrorTrustEvents);
  protected readonly thread = $inject(ProjectErrorThread);
  /**
   * The capability read behind {@link gatesFor}. Cached and memoised there,
   * so an ingest batch pays for it once.
   */
  protected readonly security = $inject(ProjectSecurityService);

  /**
   * Where views and vitals actually live: the portable `$analytics()`
   * datasets declared on `DeployAnalytics`, the only write for both.
   */
  protected readonly datasets = $inject(DeployAnalytics);

  /**
   * Sessions and visits: who visited, and how each visit went.
   */
  protected readonly visits = $inject(SigilVisitService);

  /**
   * The most a stored `count` ever holds, on a group or an error.
   *
   * The envelope caps what one report adds, but the sum still grows without
   * bound across reports, and a row past the safe-integer range fails the
   * `z.integer()` decode of every read that returns it: the whole error
   * list, `error_list` and the error page, with no way to delete the row
   * from the UI. A billion occurrences reads the same in triage as more.
   */
  protected readonly maxCount = 1_000_000_000;

  /**
   * Minimum interval between redundant `sigils` liveness updates for one sigil
   * when neither `lastSeenHostname` nor `reportedConfig` changed (#Q5415).
   *
   * `lastSeenAt` is only read at coarse granularity (the 24 h silent threshold
   * and relative timestamps), whereas updating the single `sigils` row on every
   * ingest batch serializes concurrent bursts on its Postgres row lock and
   * starves the connection pool.
   */
  public static readonly LIVENESS_THROTTLE_MS = 60_000;

  /**
   * Upper bound on {@link lastStamped} entries retained per process.
   */
  protected static readonly MAX_STAMPED_ENTRIES = 10_000;

  /**
   * Per-sigil in-process liveness memo: suppresses redundant `UPDATE sigils`
   * calls across concurrent bursts (which all read the same pre-update row in
   * `SigilTokenService.verify`) and sequential batches within
   * {@link LIVENESS_THROTTLE_MS}.
   */
  protected readonly lastStamped = new Map<
    string,
    {
      atMs: number;
      host?: string;
      configJson?: string;
      hasReportedConfigAt: boolean;
    }
  >();

  protected readonly projects = $repository(projects);
  protected readonly sigils = $repository(sigils);
  protected readonly errorGroups = $repository(sigilErrorGroups);
  protected readonly projectErrors = $repository(projectErrors);

  /**
   * Absorbs one batch.
   *
   * Every section is gated on {@link gatesFor}: Errors, Beacon and Vitals on
   * the project's `sigils` master switch and the sigil's own kinds; Feedback
   * additionally on the project's `feedback` flag. Enforcing here matters
   * because the reporting client fails open on any config error — a well-behaved app stops sending at the
   * source, but this is the backstop, not a replacement for it.
   *
   * `lastSeenAt` is stamped whatever happens, including for a batch every gate
   * rejected. It answers "did this app report", which is Lore's own
   * bookkeeping — the app never sends a liveness signal of its own, and this
   * is deliberately not one: an app that reports nothing is silent here too.
   */
  async absorb(sigil: Sigil, envelope: SigilForwarded): Promise<void> {
    const now = new Date(this.dateTime.nowMillis()).toISOString();
    const gates = await this.gatesFor(sigil);

    // The three sections write to disjoint tables and each depends on nothing
    // but `gatesFor`, so nothing orders them against each other.
    //
    // Awaited in turn they cost their round trips to the D1 primary END TO
    // END, which against D1 is the whole cost: a batch spends ~50ms of CPU
    // across ~900ms of wall time. Issuing them together is also the headroom a
    // stalled primary eats before `DATABASE_TIMEOUT` fires — the errors of
    // 2026-08-29/30 all timed out on the FIRST statement of the request, with
    // the primary's queue already deep when it arrived.
    //
    // The liveness stamp is deliberately NOT one of these; see below.
    const sections: Array<Promise<void>> = [];

    if (envelope.errors?.length && gates.errors) {
      sections.push(this.absorbErrors(sigil, envelope.errors, now));
    }
    // One call, both arrays. They land in the same bucket map so that a view
    // and its engagement arriving in one envelope produce ONE row rather than
    // two that have to be summed back together at read time — which is the
    // common case, since a visitor who engages usually does so before the
    // first flush.
    if (
      (envelope.views?.length || envelope.engagements?.length) &&
      gates.views
    ) {
      sections.push(
        this.absorbViews({
          sigil,
          views: envelope.views ?? [],
          engagements: envelope.engagements ?? [],
          stamp: envelope,
          visitor: envelope.visitor,
          now,
        }),
      );
    }
    if (envelope.vitals?.length && gates.vitals) {
      sections.push(this.absorbVitals(sigil, envelope.vitals, now));
    }
    // The server's half of the vitals (#Q3777), behind the same gate.
    if (envelope.requests?.length && gates.vitals) {
      sections.push(this.absorbRequests(sigil, envelope.requests, now));
    }

    // `lastSeenHostname` rides along on the update `lastSeenAt` was already
    // making, so knowing where an app answers costs no extra statement — which
    // against D1 is a network round-trip, not a function call.
    //
    // Normalized again here rather than trusted. `sigilHost` already ran on
    // the sender, but the sender is whoever holds this token: the header it
    // read is whatever the inbound request claimed, and the field on the wire
    // is whatever the process chose to put there. The value ends up in an
    // `href` on this app's own pages, so it is checked where it is stored.
    //
    // An envelope with no host leaves the column alone rather than clearing
    // it. A batch from a cron or a server error raised at boot has no inbound
    // request to name, and letting that erase a known address would mean the
    // UI blinked empty every time an app reported from somewhere other than a
    // page view.
    const host = sigilHost(envelope.host);
    // Same treatment, same reasoning: normalized again rather than trusted,
    // and an envelope that carries none leaves the stored copy alone. An older
    // client sends nothing on every batch, and letting that erase what a newer
    // deploy reported would make the field flicker between "known" and
    // "unknown" depending on which process flushed last.
    //
    // It never touches `kinds`, and `gatesFor` never reads it. This is the
    // app's claim about itself, stored beside what the sink actually accepts so
    // the two can be shown disagreeing.
    const reportedConfig = sigilNormalizeReportedConfig(envelope.config);

    // `allSettled`, not `all`. `all` rejects on the first failure and leaves
    // the other promises to reject with nobody attached — an unhandled
    // rejection, which on Workers can take the isolate down and so would cost
    // the requests running beside this one. Every outcome is observed here and
    // the first failure is rethrown below, so the caller still sees it.
    const outcomes = await Promise.allSettled(sections);
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed) {
      throw failed.reason;
    }

    // AFTER the sections, and only if they all succeeded — this one statement
    // stays sequential on purpose. `lastSeenAt` answers "did this app report",
    // so a batch that failed to write must not come out looking like one that
    // reported successfully. Folding it into the group above costs one round
    // trip less and makes a 500 stamp liveness anyway; `lore-analytics.spec.ts`
    // pins that and is what caught it.
    //
    // A batch every gate rejected still stamps, which is not the same case: it
    // reported, and there was simply nothing this sink would keep.
    //
    // Request durations are the exception: that dataset is buffered (#Q6076),
    // so its section succeeds once the rows are in memory. `lastSeenAt` then
    // says the batch was received, not that its durations were stored, and a
    // flush that fails later shows only in the log.
    await this.stampLiveness(sigil, host, reportedConfig);
  }

  /**
   * Stamps `lastSeenAt`, `lastSeenHostname` and `reportedConfig` on `sigils`,
   * skipping redundant writes within {@link LIVENESS_THROTTLE_MS} when neither
   * the host nor the reported config changed (#Q5415).
   *
   * Always writes immediately on first stamp (`lastSeenAt` unset), on a host
   * or config change (or unset `reportedConfigAt`), and once the throttle
   * window elapses. Reads the current clock here (after sections finish) and
   * treats any already-newer stamp (out-of-order concurrent completion or
   * multi-replica clock skew) as recent without regressing `lastSeenAt`
   * backwards. Updates the in-process memo synchronously before awaiting the
   * DB write so concurrent burst requests for the same sigil do not serialize
   * on the single `sigils` row lock, and rolls the memo back if the write
   * fails.
   */
  protected async stampLiveness(
    sigil: Sigil,
    host: string | undefined,
    reportedConfig: ReturnType<typeof sigilNormalizeReportedConfig>,
  ): Promise<void> {
    const stampMs = this.dateTime.nowMillis();
    const sigilAtMs = sigil.lastSeenAt ? Date.parse(sigil.lastSeenAt) : NaN;
    const validSigilAtMs = Number.isFinite(sigilAtMs) ? sigilAtMs : undefined;
    const previous = this.lastStamped.get(sigil.id);
    const useMemo =
      previous !== undefined &&
      (validSigilAtMs === undefined || previous.atMs >= validSigilAtMs);

    const lastSeenMs = useMemo ? previous.atMs : validSigilAtMs;
    const knownHost = useMemo
      ? (previous.host ?? sigil.lastSeenHostname)
      : sigil.lastSeenHostname;
    const knownConfigJson = useMemo
      ? (previous.configJson ??
        (sigil.reportedConfig
          ? this.stableJson(sigil.reportedConfig)
          : undefined))
      : sigil.reportedConfig
        ? this.stableJson(sigil.reportedConfig)
        : undefined;
    const knownReportedConfigAt = useMemo
      ? previous.hasReportedConfigAt || Boolean(sigil.reportedConfigAt)
      : Boolean(sigil.reportedConfigAt);

    // Treat any stamp newer than `stampMs` (from an out-of-order concurrent
    // batch or a peer replica with slight clock skew) as already recent.
    const isRecent =
      lastSeenMs !== undefined &&
      stampMs - lastSeenMs < SigilIngestService.LIVENESS_THROTTLE_MS;
    const hostChanged = host !== undefined && host !== knownHost;
    const configJson = reportedConfig
      ? this.stableJson(reportedConfig)
      : undefined;
    const configChanged =
      reportedConfig !== undefined &&
      (!knownReportedConfigAt || configJson !== knownConfigJson);

    if (isRecent && !hostChanged && !configChanged) {
      return;
    }

    const effectiveMs =
      lastSeenMs !== undefined ? Math.max(stampMs, lastSeenMs) : stampMs;
    const effectiveNow = new Date(effectiveMs).toISOString();

    const next = {
      atMs: effectiveMs,
      host: host ?? knownHost,
      configJson: configJson ?? knownConfigJson,
      hasReportedConfigAt: Boolean(reportedConfig || knownReportedConfigAt),
    };
    if (
      !this.lastStamped.has(sigil.id) &&
      this.lastStamped.size >= SigilIngestService.MAX_STAMPED_ENTRIES
    ) {
      const oldest = this.lastStamped.keys().next().value;
      if (oldest !== undefined) {
        this.lastStamped.delete(oldest);
      }
    }
    this.lastStamped.set(sigil.id, next);

    try {
      await this.sigils.updateById(sigil.id, {
        lastSeenAt: effectiveNow,
        ...(host ? { lastSeenHostname: host } : {}),
        ...(reportedConfig
          ? { reportedConfig, reportedConfigAt: effectiveNow }
          : {}),
      });
    } catch (error) {
      if (this.lastStamped.get(sigil.id) === next) {
        if (previous) {
          this.lastStamped.set(sigil.id, previous);
        } else {
          this.lastStamped.delete(sigil.id);
        }
      }
      throw error;
    }
  }

  /**
   * Key-order-independent JSON serialization for comparing `reportedConfig`
   * against Postgres `jsonb` rows whose object keys may be reordered on read.
   */
  protected stableJson(value: unknown): string {
    if (Array.isArray(value)) {
      return `[${value.map((item) => (item === undefined ? "null" : this.stableJson(item))).join(",")}]`;
    }
    if (value && typeof value === "object") {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entryValue]) => entryValue !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries
        .map(
          ([key, entryValue]) =>
            `${JSON.stringify(key)}:${this.stableJson(entryValue)}`,
        )
        .join(",")}}`;
    }
    return JSON.stringify(value);
  }

  /**
   * What this sigil may report.
   *
   * Answered in one place. It used to be asked in two (here on write, and by
   * the former `GET /sigils/config` on read), and stating it twice is how a
   * sink ends up advertising a capability it then discards.
   *
   * Errors, Beacon and Vitals are **the sigil's own decision**, under the
   * project's `sigils` master switch. They used to be intersected with
   * project-level feature flags as well, because `kinds` had no update path and
   * an owner needed some lever — but that lever applied to every enrolled app
   * at once. `SigilController.updateSigil` is now that lever, per app, and the
   * three project flags are retired.
   *
   * Feedback is the exception and stays project-gated: `features.feedback` also
   * governs the first-party form at `/p/:projectId/request`, which exists with
   * no app enrolled at all.
   *
   * A sigil whose project is gone reports nothing. It cannot normally happen —
   * `sigils.projectId` cascades — but answering "everything on" to a token with
   * no project behind it is the wrong default.
   */
  async gatesFor(sigil: Sigil): Promise<SigilGates> {
    const capabilities = await this.security.capabilitiesOf(sigil.projectId);

    // `ship.track` is what `features.sigils` was: the switch above the
    // telemetry surfaces. An option of a capability that is off reads false,
    // so a project without Apps at all reports nothing, which is also the
    // right answer for a sigil whose project is gone.
    const master = this.security.capabilityOption(
      capabilities,
      "ship",
      "track",
    );

    return {
      views: master && this.carries(sigil, "beacon"),
      errors: master && this.carries(sigil, "errors"),
      vitals: master && this.carries(sigil, "vitals"),
      // The one place a capability reads another's state, and it NARROWS:
      // Feedback must never silently enable tracking. Feedback arrives through
      // the first-party form as well as through a sigil, so it cannot live on
      // the app's own `kinds` alone.
      feedback:
        master &&
        this.security.capabilityOption(capabilities, "plan", "feedback") &&
        this.carries(sigil, "feedback"),
    };
  }

  /*
   * `configFor` lived here: the standing answer to "how much should I send",
   * served by `GET /sigils/config`. Both are gone — an app declares what it
   * collects in its own `SIGIL_CONFIG`, because a fetched config could not
   * survive a serverless isolate or a prerender.
   *
   * `gatesFor` stayed, and now has one caller instead of two. It was written to
   * be shared so the advertisement and the write could not disagree; with only
   * the write left, it is simply the rule.
   */

  /**
   * Merges errors into their per-app group, then into the project's
   * triage inbox.
   *
   * `count` comes from the sender, which has already collapsed a window's worth
   * of identical failures. Adding it rather than incrementing by one is what
   * keeps a crash loop's real magnitude visible without storing it.
   *
   * Ignore rules are applied once, before either write. Filtering on read would
   * let a muted error keep growing both tables and keep inflating every count.
   */
  protected async absorbErrors(
    sigil: Sigil,
    errors: NonNullable<SigilForwarded["errors"]>,
    now: string,
  ): Promise<void> {
    const ignoreRules = await this.rules.listForProject(sigil.projectId);

    // Two statements for the whole envelope rather than two per error. Against
    // D1 an `await` is a network round-trip, not a function call, so the old
    // serial loop cost `2n + 1` of them and measured ~1.0-1.6s of wall time per
    // ingest against ~10ms of CPU — the request was almost entirely spent
    // waiting. The envelope caps `errors` at 20, so one statement per table is
    // always enough and there is nothing here to chunk.
    const folded = await this.foldByFingerprint(errors, ignoreRules);
    if (folded.length === 0) {
      return;
    }
    // On unless the project turned it off (#Q4257).
    const project = await this.projects.findOne({
      where: { id: { eq: sigil.projectId } },
    });
    const trustServer = project?.trustServerErrors !== false;

    await this.errorGroups.upsertMany(
      folded.map((error) => ({
        sigilId: sigil.id,
        fingerprint: error.fingerprint,
        name: error.name,
        message: error.message,
        stackSample: error.stack,
        sourceUrl: error.sourceUrl,
        origin: error.origin,
        firstSeenAt: now,
        lastSeenAt: now,
        count: error.count,
      })),
      {
        target: ["sigilId", "fingerprint"],
        // Only the count and the last sighting move. `stackSample` and
        // `firstSeenAt` deliberately do not: the newest sample of a recurring
        // error is rarely the informative one, and letting it drift means the
        // stored stack stops matching the stored first sighting.
        //
        // The increment reads `excluded`, not a captured number: one `set`
        // clause serves every row in the batch, so `+ ${seen}` would add one
        // row's count to all of them. `excluded` is the row being inserted.
        set: {
          count: this.cappedSum(
            this.errorGroups.table.count,
            this.errorGroups.excluded("count"),
          ),
          lastSeenAt: now,
        },
      },
    );

    // What the batch's errors already are, in one read: the server groups
    // this ingest creates trusted on arrival get `error.trusted` (#Q4331),
    // once each, so it needs the ones not stored before it; and a resolved
    // error reported again goes back to open (#Q5198), which its thread
    // says, so it needs the ones resolved before it.
    const stored = new Map(
      (
        await this.projectErrors.findMany({
          where: {
            projectId: { eq: sigil.projectId },
            fingerprint: { inArray: folded.map((it) => it.fingerprint) },
          },
        })
      ).map((row) => [row.fingerprint, row]),
    );
    const created = trustServer
      ? folded.filter(
          (error) =>
            error.origin === "server" && !stored.has(error.fingerprint),
        )
      : [];
    const reopened = folded
      .map((error) => stored.get(error.fingerprint))
      .filter((row) => row?.status === "resolved");

    await this.projectErrors.upsertMany(
      folded.map((error) => ({
        projectId: sigil.projectId,
        sigilId: sigil.id,
        fingerprint: error.fingerprint,
        name: error.name,
        message: error.message,
        stack: error.stack,
        sourceUrl: error.sourceUrl,
        origin: error.origin,
        firstSeenAt: now,
        lastSeenAt: now,
        count: error.count,
        // A server group is trusted on arrival, with no member named
        // (#Q4255). Its origin cannot come from a browser: the app's
        // same-origin proxy rewrites every browser error to `client`, and
        // only the app's server holds the sigil token. Its reporter drops
        // every 4xx too, so the validation and 404 echoes of request input
        // never arrive. A browser group still waits for a member (#Q4233).
        // Insert only: `set` below leaves the trust alone, so a group
        // reported again keeps the state it has, a withdrawn trust included.
        // Unless the project asked for a member's say on every group
        // (`trustServerErrors` off, #Q4257).
        trustedAt: error.origin === "server" && trustServer ? now : undefined,
        action: error.action,
        route: error.route,
        requestId: error.requestId,
        context: error.context,
        violation: error.violation,
      })),
      {
        target: ["projectId", "fingerprint"],
        set: {
          count: this.cappedSum(
            this.projectErrors.table.count,
            this.projectErrors.excluded("count"),
          ),
          lastSeenAt: now,
          // The newest request that named one, so the link to the other
          // side's group follows the newest pair (#Q4404); a report naming
          // none keeps the one stored.
          requestId: sql`COALESCE(${this.projectErrors.excluded("requestId")}, ${this.projectErrors.table.requestId})`,
          // The newest context likewise (#Q4748): it names the run that
          // failed last, and a report carrying none keeps the stored one.
          context: sql`COALESCE(${this.projectErrors.excluded("context")}, ${this.projectErrors.table.context})`,
          // The newest measure of a violation likewise: the latest crossing
          // of its rule, and a report carrying none keeps the stored one.
          violation: sql`COALESCE(${this.projectErrors.excluded("violation")}, ${this.projectErrors.table.violation})`,
          // Update `message`, `route` and `stack` alongside `violation` so inbox
          // rows do not stay stuck on the first cold-start measurement (#Q5492),
          // stale multi-flight `loop.blocked` suspects (#Q5542) or a caller
          // that is gone (#Q6064): a violation is grouped by its action, never
          // its stack, so two callers share one row. The newest stack is taken
          // even when empty, or a new measure would sit beside an old stack.
          // Non-violation crash groups, whose stack is their identity, keep
          // their original message, route and stack.
          message: sql`CASE WHEN ${this.projectErrors.excluded("violation")} IS NOT NULL THEN ${this.projectErrors.excluded("message")} ELSE ${this.projectErrors.table.message} END`,
          route: sql`CASE WHEN ${this.projectErrors.excluded("violation")} IS NOT NULL THEN ${this.projectErrors.excluded("route")} ELSE ${this.projectErrors.table.route} END`,
          stack: sql`CASE WHEN ${this.projectErrors.excluded("violation")} IS NOT NULL THEN ${this.projectErrors.excluded("stack")} ELSE ${this.projectErrors.table.stack} END`,
          // A resolved error reported again goes back to open (#Q5198): the
          // fix did not hold, and the inbox's open view is where that must
          // show. Only `resolved` moves: a forwarded error keeps its quest.
          // Its resolve date goes with it, as every write taking an error
          // out of `resolved` clears it (#Q4466).
          status: sql`CASE WHEN ${this.projectErrors.table.status} = 'resolved' THEN 'open' ELSE ${this.projectErrors.table.status} END`,
          resolvedAt: sql`CASE WHEN ${this.projectErrors.table.status} = 'resolved' THEN NULL ELSE ${this.projectErrors.table.resolvedAt} END`,
          // Which app reported it last. Deliberately overwritten:
          // "still happening, most recently over there" is the useful fact
          // for triage, and the per-app split is kept in full by
          // `sigil_error_groups`.
          sigilId: sigil.id,
        },
      },
    );

    // After the change, never before it (#E185). Lore reopened it, nobody
    // did: no actor.
    for (const row of reopened) {
      if (row) await this.thread.record(row.id, "sigil_reopened");
    }

    if (created.length > 0) {
      await this.trustEvents.arrived(
        await this.projectErrors.findMany({
          where: {
            projectId: { eq: sigil.projectId },
            fingerprint: { inArray: created.map((it) => it.fingerprint) },
            trustedAt: { isNotNull: true },
            trustedBy: { isNull: true },
          },
        }),
      );
    }

    // The series the two upserts above structurally cannot hold: both keep
    // one row per fingerprint with a running total, so neither can say WHEN
    // the occurrences happened (feedback #2085).
    //
    // One `recordMany` for the whole envelope, and the rows are the same
    // `folded` list the upserts used - the sender already collapsed a window
    // of identical failures into a count, and `foldByFingerprint` collapsed
    // again. On Workers this is a `writeDataPoint` per row into Analytics
    // Engine rather than a D1 round trip, which is what keeps it off the
    // latency budget this method was rewritten for.
    //
    // Left to throw, like the views and vitals writes: there is no other
    // copy of this batch's timing, so swallowing a failure would lose it
    // silently.
    await this.datasets.errors.recordMany(
      folded.map((error) => ({
        sigilId: sigil.id,
        origin: error.origin,
        fingerprint: error.fingerprint,
        count: error.count,
        hour: this.hourBucket(now),
      })),
    );
  }

  /**
   * `column + incoming` (the upsert's `excluded.count`), never past
   * {@link maxCount}.
   *
   * A `CASE` rather than `MIN(a, b)` / `LEAST(a, b)`: SQLite (D1) has only the
   * first and Postgres only the second, and this runs on both.
   */
  protected cappedSum(
    column: typeof this.projectErrors.table.count,
    incoming: ReturnType<typeof sql>,
  ) {
    return sql`CASE WHEN ${column} + ${incoming} > ${this.maxCount} THEN ${this.maxCount} ELSE ${column} + ${incoming} END`;
  }

  /**
   * Accepted errors reduced to one row per fingerprint, counts summed.
   *
   * ⚠️ **Not an optimisation — `upsertMany` requires it.** Two rows with the
   * same conflict target in one statement is a case the engines disagree on:
   * Postgres refuses outright, SQLite quietly applies them in sequence. Two
   * reports can share a fingerprint whenever they share a `name` and `stack`,
   * which is precisely what a fingerprint is hashed from, so this is ordinary
   * input rather than a corner case.
   *
   * The fold reproduces what the serial upsert loop did row by row: the
   * first occurrence supplies the descriptive fields and later ones
   * contribute only their count, but for what the newest report owns (the
   * request, the context, and a violation's measure, message, route and
   * stack). That is the same precedence a conflicting `set` gives an
   * already-stored row, so a batch behaves identically whether its
   * fingerprint was seen a moment ago in this envelope or an hour ago in
   * another.
   */
  protected async foldByFingerprint(
    errors: NonNullable<SigilForwarded["errors"]>,
    ignoreRules: Awaited<ReturnType<ProjectErrorRuleService["listForProject"]>>,
  ): Promise<FoldedError[]> {
    const folded = new Map<string, FoldedError>();

    for (const error of errors) {
      if (this.rules.matches(error.message, ignoreRules)) {
        continue;
      }

      // Hashed from the shared source string, so the group this lands in is the
      // same one the sender aggregated under.
      const source =
        error.origin === "server"
          ? sigilScrubUrl(error.route || error.sourceUrl)
          : undefined;
      const fingerprint = await this.crypto.hash(
        sigilFingerprintSource(error.name, error.stack, error.action, source),
      );
      const seen = error.count ?? 1;

      const already = folded.get(fingerprint);
      if (already) {
        already.count = Math.min(already.count + seen, this.maxCount);
        // The newest request, as the upsert keeps it (#Q4404).
        if (error.requestId) already.requestId = error.requestId;
        const context = this.contextOf(error);
        if (context) already.context = context;
        const violation = this.violationOf(error);
        if (violation) {
          already.violation = violation;
          already.message = error.message;
          already.route = error.route;
          already.stack = error.stack;
        }
        continue;
      }

      folded.set(fingerprint, {
        fingerprint,
        name: this.errorName(error.name),
        message: error.message,
        stack: error.stack,
        // `sourceUrl` is scrubbed at the source too, in the reporting package.
        // Repeating it here is not belt-and-braces: a browser bundle and the
        // sink it reports to deploy independently, so every app that has not
        // yet taken the upgrade is still sending `location.href` with its query
        // string — and this is the last point before it lands somewhere every
        // project member can read and the retention sweep will not reclaim.
        sourceUrl: sigilScrubUrl(error.sourceUrl),
        origin: error.origin ?? "client",
        count: seen,
        action: error.action,
        route: error.route,
        requestId: error.requestId,
        context: this.contextOf(error),
        violation: this.violationOf(error),
      });
    }

    return [...folded.values()];
  }

  /**
   * A server report's context, scrubbed again here (#Q4748): the sender
   * holds the token, and is trusted no further than a browser on what it
   * puts in a row every member reads. A client report carries none: the
   * app's proxy drops it, and an older proxy may not.
   */
  protected contextOf(
    error: NonNullable<SigilForwarded["errors"]>[number],
  ): Record<string, string> | undefined {
    if (error.origin !== "server") return undefined;
    return sigilErrorContext(error.context);
  }

  /**
   * A runtime rule violation: accepted unconditionally for server reports,
   * and accepted for client/browser reports ONLY when the rule is on the
   * shared `SIGIL_BROWSER_VIOLATION_RULES` allowlist and passes strict
   * payload bounds (#Q5384). Server rules arriving with `origin: "client"`
   * are always dropped.
   */
  protected violationOf(
    error: NonNullable<SigilForwarded["errors"]>[number],
  ): FoldedError["violation"] {
    if (!error.violation) return undefined;
    if (error.origin === "server") return error.violation;
    return sanitizeClientViolation(error.violation);
  }

  protected async absorbViews(options: {
    sigil: Sigil;
    views: NonNullable<SigilForwarded["views"]>;
    engagements: NonNullable<SigilForwarded["engagements"]>;
    /**
     * The proxy-stamped fields, taken whole rather than spread into
     * parameters.
     *
     * ⚠️ It was ten positional arguments and `auth` would have made eleven,
     * six of them `string | undefined` in a row - a call site where
     * transposing two is a silent bug the compiler cannot see, and the seam
     * that has already absorbed five fields will take more.
     */
    stamp: Pick<
      SigilForwarded,
      | "country"
      | "device"
      | "traffic"
      | "browser"
      | "os"
      | "auth"
      | "visitorPeriod"
      | "network"
    >;
    visitor: string | undefined;
    now: string;
  }): Promise<void> {
    const { sigil, views, engagements, stamp, visitor, now } = options;

    // Folded before the write, not just for speed: the store turns a batch
    // into ONE statement, one `ON CONFLICT` clause, and Postgres refuses to
    // touch the same row twice inside one. Folding is what makes the batch
    // both legal and correct — each bucket has to carry its own count,
    // because the store's SET clause adds `excluded` rather than a literal 1.
    type Bucket = {
      hour: string;
      path: string;
      country: string;
      referrer: string;
      campaign: string;
      device: string;
      traffic: string;
      browser: string;
      os: string;
      auth: string;
      count: number;
      engaged: number;
      entries: number;
    };
    const buckets = new Map<string, Bucket>();
    // `||`, not `??`: the wire schema allows an empty string and the column
    // is `min(1)`, so a proxy that stamps `country: ""` rather than omitting
    // the field would 500 the whole batch. Same for the device stamp, which
    // an older app's proxy does not send at all.
    const iso = stamp.country || "ZZ";
    const dev = stamp.device || "desktop";
    // `human` for the same reason `desktop` is the device fallback, and for one
    // more: an app whose proxy predates this stamp sends nothing, and counting
    // every such app's readers as crawlers would be the one direction this
    // classification is not allowed to be wrong in. Unknown is a person.
    const kind = stamp.traffic || "human";
    // `other` for both, and for the same reason `desktop` is the device
    // fallback: an app whose proxy predates these stamps sends nothing, and
    // `other` is the bucket that already means "we cannot name it". Naming one
    // wrongly is the direction these classifiers are not allowed to be wrong
    // in - see `sigilBrowserName`.
    const ua = stamp.browser || "other";
    const system = stamp.os || "other";
    // `anon` for the same reason `human` is the traffic fallback: an app whose
    // proxy predates this stamp sends nothing, and counting its readers as
    // signed in would be the direction this one must not be wrong in. Unknown
    // is anonymous.
    const audience = stamp.auth || "anon";

    const bucketFor = (
      hour: string,
      path: string,
      referrer: string,
      campaign: string,
    ): Bucket => {
      const key = `${hour}|${path}|${iso}|${referrer}|${campaign}|${dev}|${kind}|${ua}|${system}|${audience}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          hour,
          path,
          country: iso,
          referrer,
          campaign,
          device: dev,
          traffic: kind,
          browser: ua,
          os: system,
          auth: audience,
          count: 0,
          engaged: 0,
          entries: 0,
        };
        buckets.set(key, bucket);
      }
      return bucket;
    };

    // The same events, one by one, for the session and visit write.
    const events: SigilVisitEvent[] = [];

    for (const view of views) {
      const at = this.eventTime(view.ts, now);
      const hour = this.hourBucket(at);
      const path = this.normalizePath(view.path);
      const referrer = this.normalizeReferrer(view.referrer);
      const campaign = this.normalizeCampaign(view.campaign);
      const bucket = bucketFor(hour, path, referrer, campaign);
      bucket.count += 1;
      if (view.entry) bucket.entries += 1;
      events.push({
        at,
        path,
        kind: "view",
        referrer,
        campaign,
        entry: !!view.entry,
      });
    }

    // An engagement carries no arrival facts of its own — it is a later
    // signal about a path, not a second arrival — so it lands in the
    // `direct`/`none` bucket. That may be a different row from the view it
    // describes, which is fine and is the property `engaged` being a separate
    // measure buys: the two sum independently at read time.
    for (const engagement of engagements) {
      const at = this.eventTime(engagement.ts, now);
      const path = this.normalizePath(engagement.path);
      bucketFor(this.hourBucket(at), path, "direct", "none").engaged += 1;
      events.push({
        at,
        path,
        kind: "engagement",
        referrer: "direct",
        campaign: "none",
        entry: false,
      });
    }

    // Sessions and visits, beside the dataset write rather than before it:
    // the two touch disjoint tables. A declared bot gets none (it has no
    // session or visit to carry), and its views still land in `sigil_views`
    // below, exactly as before.
    const visit = this.visits.record({
      sigilId: sigil.id,
      visitor,
      visitorPeriod: stamp.visitorPeriod,
      stamp: {
        country: iso,
        device: dev,
        traffic: kind,
        browser: ua,
        os: system,
        auth: audience,
        network: stamp.network,
      },
      events,
      now,
      // One row per event in the 90 day log, appended as soon as the batch
      // knows its visit, beside the visit write.
      placed: (placement) =>
        this.datasets.pageviews.append(
          events.map((event) => ({
            at: Date.parse(event.at),
            sigilId: sigil.id,
            sessionId: placement.sessionId,
            visitId: placement.visitId,
            path: event.path,
            country: iso,
            device: dev,
            browser: ua,
            os: system,
            referrer: placement.referrer,
            campaign: placement.campaign,
            traffic: kind,
            auth: audience,
            network: placement.network ?? null,
            views: event.kind === "view" ? 1 : 0,
            engaged: event.kind === "engagement" ? 1 : 0,
          })),
        ),
    });

    // The only write for `sigil_views` — `InsightsController` reads it back
    // through the same `DeployAnalytics` declaration. Nothing catches a
    // failure here: there is no other copy of this batch to fall back on, so
    // a throw is real data loss and has to surface as one.
    const recorded = this.datasets.views.recordMany(
      [...buckets.values()].map((bucket) => ({
        sigilId: sigil.id,
        path: bucket.path,
        country: bucket.country,
        referrer: bucket.referrer,
        campaign: bucket.campaign,
        device: bucket.device,
        traffic: bucket.traffic,
        browser: bucket.browser,
        os: bucket.os,
        auth: bucket.auth,
        count: bucket.count,
        engaged: bucket.engaged,
        entries: bucket.entries,
        hour: bucket.hour,
      })),
    );
    await Promise.all([visit, recorded]);
  }

  /**
   * The campaign tag to store, `none` when there is nothing usable.
   *
   * Same posture as {@link normalizeReferrer}: the browser already sends a
   * short lowercased token, and this is the second line of defence because
   * the envelope is accepted from anyone holding a sigil token. The character
   * class is deliberately narrow — a campaign is a slug someone typed into a
   * URL, and anything else is either a mistake or an attempt to mint
   * unbounded dimension values.
   */
  protected normalizeCampaign(campaign: string | undefined): string {
    const value = (campaign ?? "").trim().toLowerCase();
    if (!value || value.length > 64) return "none";
    if (!/^[a-z0-9._-]+$/.test(value)) return "none";
    return value;
  }

  /**
   * The referrer host to store, `direct` when there is nothing usable.
   *
   * The browser already sends a bare, cross-origin, lowercased host — this is
   * the second line of defence, because the envelope is accepted from anyone
   * holding a sigil token and an older client predating the field sends
   * nothing at all. Anything with a slash, a scheme, an `@` or whitespace in
   * it is not a host, so it is discarded rather than cleaned: a half-parsed
   * URL in a leaderboard reads as data, and `direct` at least reads as
   * "unknown".
   *
   * `direct` deliberately unites several causes — no referrer, a same-origin
   * one, `referrer-policy: no-referrer`, and every non-landing view in a
   * session. They are indistinguishable here, and splitting them would need
   * the client to be trusted about which of them applied.
   */
  protected normalizeReferrer(referrer: string | undefined): string {
    const host = (referrer ?? "").trim().toLowerCase();
    if (!host || host.length > 253) return "direct";
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(host)) return "direct";
    return host;
  }

  protected async absorbVitals(
    sigil: Sigil,
    vitals: NonNullable<SigilForwarded["vitals"]>,
    now: string,
  ): Promise<void> {
    // Fold the batch into one sample per `(hour, metric, path, bucket)`. Same
    // two reasons as views: one statement carries one `ON CONFLICT` clause and
    // Postgres refuses duplicate conflict targets inside it, and the
    // increments have to add up.
    const samples = new Map<
      string,
      {
        hour: string;
        metric: VitalMetric;
        path: string;
        bucket: number;
        count: number;
      }
    >();

    for (const vital of vitals) {
      const hour = this.hourBucket(this.eventTime(vital.ts, now));
      const path = this.normalizePath(vital.path);
      // Boundaries come from the package, so the chart and the ingest agree on
      // what "good" means without either side restating it.
      const metric = vital.metric as VitalMetric;
      const bucket = bucketIndex(metric, vital.value);

      const key = `${hour}|${metric}|${path}|${bucket}`;
      const sample = samples.get(key);
      if (sample) sample.count += 1;
      else samples.set(key, { hour, metric, path, bucket, count: 1 });
    }

    // The only write for `sigil_vitals` — no repository write behind it at
    // all anymore. See `absorbViews`'s comment on why a throw here is left to
    // propagate rather than caught.
    await this.datasets.vitals.recordMany(
      [...samples.values()].map((sample) => ({
        sigilId: sigil.id,
        metric: sample.metric,
        path: sample.path,
        bucket: sample.bucket,
        samples: sample.count,
        hour: sample.hour,
      })),
    );
  }

  /**
   * Server request durations (#Q3777), already folded by the sender: one
   * row per `(route, method, status, bucket)`, folded again here since one
   * envelope may repeat a line (two flushes merged by a retry, a hostile
   * sender). The route is cut to the column's bounds and is otherwise the
   * sender's pattern; a bucket past the overflow is clamped to it.
   *
   * Resolves once the rows are buffered, not stored: see `requests` in
   * `DeployAnalytics` for why, and what a crash can lose.
   */
  protected async absorbRequests(
    sigil: Sigil,
    requests: NonNullable<SigilForwarded["requests"]>,
    now: string,
  ): Promise<void> {
    const hour = this.hourBucket(now);
    const rows = new Map<
      string,
      {
        route: string;
        method: string;
        status: string;
        bucket: number;
        count: number;
      }
    >();
    for (const request of requests) {
      const route = request.route.trim().slice(0, 512) || "/";
      const method = request.method.toUpperCase().slice(0, 16);
      const bucket = Math.min(request.bucket, REQUEST_BUCKETS.length);
      const key = `${method} ${route}\u0000${request.status}\u0000${bucket}`;
      const row = rows.get(key);
      if (row) row.count += request.count;
      else
        rows.set(key, {
          route,
          method,
          status: request.status,
          bucket,
          count: request.count,
        });
    }
    await this.datasets.requests.recordMany(
      [...rows.values()].map((row) => ({
        sigilId: sigil.id,
        route: row.route,
        method: row.method,
        status: row.status,
        bucket: row.bucket,
        samples: row.count,
        hour,
      })),
    );
  }

  /**
   * Whether this sigil was issued the capability a section needs.
   *
   * `SigilKind`, not `string`: a typo here does not throw, it silently
   * disables that capability for every sigil forever, and the only symptom is
   * a table that stays empty. The compiler is the only thing that catches it.
   */
  protected carries(sigil: Sigil, kind: SigilKind): boolean {
    return (sigil.kinds ?? []).includes(kind);
  }

  /**
   * A non-empty name for an error group.
   *
   * The wire schema allows an empty `name` and the group's does not — an error
   * thrown as a bare string arrives with nothing there. It still has to be
   * storable, and it still has to fingerprint to the same value the sender
   * used, so the substitution happens on the way to storage only.
   */
  protected errorName(name: string): string {
    return name.trim() || "Error";
  }

  /**
   * Strips query and fragment.
   *
   * Without it, `/search?q=…` makes every distinct query its own row, and the
   * table's storage stops being bounded by page cardinality — which is the
   * property that makes rolling up on write affordable.
   */
  protected normalizePath(path: string): string {
    return path.split(/[?#]/)[0].slice(0, 1024) || "/";
  }

  /**
   * When an event happened, for bucketing — the client's claim if it is
   * credible, else when this batch arrived.
   *
   * Absorb time was the only answer until the envelope carried `ts`, and it is
   * wrong by however long the batch waited: five seconds in the browser queue,
   * up to ten more in the app's sink provider, plus whatever a retry added. An
   * event a few seconds before the hour therefore landed in the next bucket,
   * which defeats the reason the buckets are hourly — reading a 14:00 deploy
   * against 13:00.
   *
   * **The value is client-supplied, so it is clamped rather than trusted.**
   * Whoever holds the sigil token can claim any time at all; unclamped, that
   * turns "can inflate today's count" — already true of every count a token
   * holder reports — into "can rewrite last month's chart", which is a
   * different and worse property. Outside the window the timestamp is
   * discarded, not rejected: a batch is not worth refusing over a bad clock,
   * and absorb time is exactly as good as what came before.
   *
   * Six hours back covers any plausible retry or queue stall; five minutes
   * forward covers ordinary client clock skew without opening the future.
   */
  protected eventTime(ts: number | undefined, now: string): string {
    if (ts === undefined) return now;

    const MAX_PAST_MS = 6 * 60 * 60 * 1000;
    const MAX_FUTURE_MS = 5 * 60 * 1000;
    const nowMs = Date.parse(now);
    if (Number.isNaN(nowMs)) return now;
    if (ts > nowMs + MAX_FUTURE_MS || ts < nowMs - MAX_PAST_MS) return now;

    return new Date(ts).toISOString();
  }

  /**
   * `YYYY-MM-DDTHH`, UTC.
   */
  protected hourBucket(at: string): string {
    return at.slice(0, 13);
  }
}

/**
 * One accepted error, with every same-fingerprint sibling in its envelope
 * already summed into `count`.
 *
 * Produced by {@link SigilIngestService.foldByFingerprint} and written to both
 * `sigil_error_groups` and `projectErrors`, which is why it carries the union of what
 * the two tables need under neutral names — `stack` becomes `stackSample` on
 * one of them.
 */
interface FoldedError {
  fingerprint: string;
  name: string;
  message: string;
  stack: string;
  sourceUrl: string;
  origin: "client" | "server";
  count: number;
  action?: string;
  route?: string;
  requestId?: string;
  context?: Record<string, string>;
  violation?: SigilViolation;
}
