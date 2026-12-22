import { $env, $hook, $inject, Alepha, RuntimeRulesProvider } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { SecurityProvider } from "alepha/security";
import { HttpClient } from "alepha/server";

import type { SigilConfig } from "../shared/schemas/sigilConfig.ts";
import type {
  SigilEnvelope,
  SigilForwarded,
} from "../shared/schemas/sigilEnvelope.ts";
import {
  type SigilReportedConfig,
  sigilNormalizeReportedConfig,
} from "../shared/schemas/sigilReportedConfig.ts";
import type { SigilReportedRoles } from "../shared/schemas/sigilReportedRoles.ts";
import type { SigilViolation } from "../shared/schemas/sigilViolation.ts";
import {
  type SigilClientConfig,
  sigilClientAtom,
} from "../shared/sigilClientAtom.ts";
import type { SigilTracker } from "../shared/sigilFeatures.ts";
import { sigilFingerprintSource } from "../shared/sigilFingerprint.ts";
import { sigilKeyProject } from "../shared/sigilKey.ts";
import type { SigilNetwork } from "../shared/sigilNetwork.ts";
import { SIGIL_INGEST_PATH } from "../shared/sigilPaths.ts";
import { SIGIL_DEFAULT_SINK, sigilEnv } from "../sigilEnv.ts";

/**
 * One error, and how many times it happened since the last flush.
 */
interface AggregatedError {
  name: string;
  message: string;
  stack: string;
  sourceUrl: string;
  origin?: "client" | "server";
  count: number;
  action?: string;
  route?: string;
  requestId?: string;
  context?: Record<string, string>;
  violation?: SigilViolation;
}

/**
 * Owns the app's relationship with its sink: what to collect, how
 * much, and when to send it.
 *
 * **Aggregates before sending.** Errors are keyed by fingerprint inside the
 * flush window, so a crash loop leaves one line with a count rather than a
 * thousand identical events — which is the difference between a sink that
 * survives a bad deploy and one that falls over during it.
 *
 * **No timer.** Flushing is decided at enqueue time, from the age of the
 * oldest pending item and from the caps. A `setInterval` would not survive a
 * request on workerd, and an app that only flushes when it is already busy is
 * exactly the app whose last errors before a crash are the ones worth having.
 *
 * **Works with no sink at all.** The origin carries a default, but a key does
 * not: without `SIGIL_KEY` nothing leaves the machine. The same aggregation
 * happens
 * and the result goes to the logger, so an app that must not phone home still
 * gets its crash loop collapsed into one warning — and gets it by doing
 * nothing, which is the only default worth having here.
 *
 * **What to collect is read, not asked for.** This provider used to fetch its
 * config from the sink and cache it for a minute. See {@link sigilConfig} for
 * why that had to go; the short version is that the cache could not survive a
 * serverless isolate and the fetch could not survive a prerender, and it was
 * awaited in front of the first byte of every cold page.
 */
export class SigilSinkProvider {
  /**
   * How long a batch may sit before it is worth a round trip.
   */
  protected readonly flushWindowMs = 10_000;

  /**
   * Envelope caps, mirroring the schema so a flush never builds a 413.
   */
  protected readonly caps = {
    views: 50,
    errors: 20,
    vitals: 50,
    requests: 200,
    engagements: 50,
  } as const;

  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly http = $inject(HttpClient);
  protected readonly log = $logger();
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected env = $env(sigilEnv);

  /**
   * What is waiting to be sent, **one batch per stamp**.
   *
   * There used to be one batch and one `pendingStamp`, last writer wins, on the
   * reasoning that stamps rarely differ. That is true in a browser, where a
   * batch belongs to one visitor by construction. It is false on the server,
   * where a batch spans requests: every visitor in the flush window was
   * attributed to whoever happened to be last, so uniques collapsed toward one
   * and the geography was that of the final request. Under any real load the
   * numbers were not merely noisy, they were wrong in a direction.
   *
   * Keyed by the stamp rather than carried per event, so the wire contract is
   * untouched: the sink already reads the stamp off the envelope, and one
   * envelope per stamp is a shape it and every deployed client already
   * understand.
   */
  protected readonly pending = new Map<string, PendingBatch>();
  protected oldestPendingAt?: number;
  protected flushing?: Promise<void>;

  /**
   * What this app collects, straight from `SIGIL_CONFIG`.
   *
   * `undefined` when the variable is unset, which is the ordinary case rather
   * than a broken one: every field is a switch with the answer an unconfigured
   * app wants, so an absent config reads as "collect everything". Whether
   * anything is SENT is a separate question, and only `SIGIL_KEY` answers it.
   */
  public get config(): SigilConfig | undefined {
    return this.env.SIGIL_CONFIG;
  }

  /**
   * The project this app reports into, read out of its own key.
   *
   * `undefined` for a key minted before the slug moved into the token, and for
   * no key at all. Both mean the same thing here: no feedback URL can be built.
   * Neither stops a single event from being reported, because the sink resolves
   * the project from the credential and never from anything the app says.
   */
  public project(): string | undefined {
    return sigilKeyProject(this.env.SIGIL_KEY);
  }

  protected readonly init = $hook({
    on: "start",
    handler: () => {
      if (this.alepha.isBrowser()) return;

      // One variable decides this: the key. Everything else has a default, so
      // there is no half-configured state left to warn about - an app either
      // was given a credential or was not.
      if (!this.hasSink()) {
        this.log.info(
          "Sigil not configured - capturing locally, sending nothing.",
        );
        return;
      }

      // Said out loud for the same reason the origin is: a decision nobody can
      // see is how an app ends up reporting somewhere, or nowhere, its
      // operator never chose. This is the line a developer reads when their
      // staging dashboard stays empty.
      if (!this.reports()) {
        this.log.info(
          "Sigil holds off outside production - capturing locally, sending " +
            'nothing. Set {"reportOutsideProduction":true} in SIGIL_CONFIG ' +
            "to report from this process.",
        );
        return;
      }

      // The sink carries a default, and a default nobody can see is how an app
      // ends up reporting somewhere its operator never chose. Naming the
      // resolved origin AND where it came from is the whole mitigation: a
      // self-hoster who forgot the variable reads one line instead of debugging
      // why their own Lore stayed empty while the public instance answered 401
      // to a key it has never heard of.
      const project = this.project();
      this.log.info(
        `Sigil sink: ${this.sinkOrigin()} (${
          this.env.SIGIL_SINK === SIGIL_DEFAULT_SINK
            ? "default - set SIGIL_SINK to self-host"
            : "from SIGIL_SINK"
        }), project ${project ?? "unnamed"}`,
      );

      // Worth a warning rather than silence, because everything else keeps
      // working: views, vitals and errors all arrive, so the only symptom is a
      // feedback button that never appears, which reads as a UI bug rather than
      // a stale credential.
      if (!project) {
        this.log.warn(
          "SIGIL_KEY names no project - reporting normally, but there is no " +
            "feedback link to offer. Rotate the key on the sink to get one " +
            "shaped sg_<project>_<secret>.",
        );
      }
    },
  });

  /**
   * Publish the browser-relevant subset, stamped with now.
   *
   * On `react:server:render:begin` so `exportAtoms` serializes it into the
   * page, and stamped there rather than at `start` because the stamp has to
   * describe the render: a prerender writes a build-time stamp into a file that
   * ships for weeks, and that is precisely what the browser needs to be able to
   * notice. See {@link sigilClientAtom}.
   *
   * This hook used to `await` a fetch to the sink before it could publish
   * anything, which put a round trip in front of the first byte of every cold
   * page. Reading env costs nothing, so there is no longer a reason for it to
   * be async.
   */
  protected readonly publish = $hook({
    on: "start",
    handler: () => {
      if (this.alepha.isBrowser()) return;

      this.alepha.events.on("react:server:render:begin", () => {
        this.alepha.store.set(
          sigilClientAtom,
          this.clientConfig(this.renderStamp()),
        );
      });
    },
  });

  /**
   * The stamp of the last render, reused by the next one while it is younger
   * than {@link RENDER_STAMP_REUSE_MS}.
   */
  protected lastRenderStamp = 0;

  /**
   * How long one render's stamp is reused, well inside the freshness window.
   *
   * The page cache renders a page a second time before storing it, and
   * refuses it when the two differ (#Q2943): a stamp of the render's own
   * millisecond made every page carrying this atom uncacheable. Reusing the
   * previous stamp keeps two renders seconds apart identical, and costs a
   * page at most this much of its freshness.
   */
  protected readonly RENDER_STAMP_REUSE_MS = 10_000;

  /**
   * The stamp a render publishes: the previous one while it is recent, now
   * otherwise.
   */
  protected renderStamp(): number {
    const now = this.dateTime.nowMillis();
    if (now - this.lastRenderStamp >= this.RENDER_STAMP_REUSE_MS) {
      this.lastRenderStamp = now;
    }
    return this.lastRenderStamp;
  }

  /**
   * The subset of the config the browser is allowed to see, stamped.
   *
   * Also what the ingest response hands back, so a page whose stamp has gone
   * stale gets the current answer from the call it was going to make anyway.
   */
  public clientConfig(
    configAt: number = this.dateTime.nowMillis(),
  ): SigilClientConfig {
    return {
      enabled: this.enabledTrackers(),
      feedbackButtonExcludedPaths:
        this.config?.feedbackButtonExcludedPaths ?? [],
      feedbackUrl: this.feedbackUrl(),
      feedbackButton: this.config?.feedbackButton,
      feedbackButtonShape: this.config?.feedbackButtonShape,
      feedbackButtonTheme: this.config?.feedbackButtonTheme,
      configAt,
    };
  }

  /**
   * Flush what is left on the way out.
   *
   * The batch a process is holding when it stops is the one describing why it
   * stopped.
   */
  protected readonly drain = $hook({
    on: "stop",
    handler: async () => {
      if (this.alepha.isBrowser()) return;
      await this.flush();
    },
  });

  /**
   * Whether anything may leave this machine.
   *
   * The key alone, now that the sink has a default and the project rides in the
   * key. This used to require a config as well, which made a variable that
   * carries nothing but switches load-bearing for whether reporting happened at
   * all - an app with a perfectly good credential stayed silent because its
   * JSON was missing.
   */
  public hasSink(): boolean {
    return !!this.env.SIGIL_KEY;
  }

  /**
   * Whether this process may actually deliver to the sink.
   *
   * Two conditions, and the second is what this method exists for: a
   * credential is not permission to report from anywhere. With only
   * {@link hasSink} gating delivery, every `alepha dev` session, test
   * container and CI job counted as traffic on the project's own dashboard -
   * so the numbers an operator reads to decide things included the developer
   * refreshing a page. The module's own documentation said "active in
   * production only" the whole time; only the browser half was.
   *
   * `reportOutsideProduction` turns it back on deliberately, for the one real
   * case: a staging deployment proving its enrolment works before production
   * has to.
   *
   * Distinct from {@link hasSink}, which stays "is there a credential": the
   * feedback URL is built from the key and is a LINK, not a report, so it
   * keeps working in development where it is useful.
   */
  public reports(): boolean {
    return (
      this.hasSink() &&
      (this.alepha.isProduction() ||
        this.config?.reportOutsideProduction === true)
    );
  }

  /**
   * The origin to report to, normalized.
   *
   * A missing scheme is filled in rather than rejected, because the value is
   * pasted by a human from a browser's address bar as often as it is typed. A
   * bare `lore.example.com` is concatenated into a fetch URL and into the
   * feedback link, where it silently becomes a RELATIVE path: the flush hits
   * the app's own origin and 404s into the fail-open warning, and the feedback
   * link points at a page of the app itself. Both failures look like anything
   * other than a missing `https://`.
   */
  public sinkOrigin(): string {
    const raw = (this.env.SIGIL_SINK || SIGIL_DEFAULT_SINK).trim();
    const origin = /^https?:\/\//.test(raw) ? raw : `https://${raw}`;
    return origin.replace(/\/+$/, "");
  }

  /**
   * Which trackers are on, mapped from the config's names.
   *
   * The config speaks the sink's language — `analytics`, `blights` — while the
   * envelope and the browser gate speak in terms of what is collected:
   * `views`, `errors`. Translating in one place is what lets either vocabulary
   * change without the other following.
   *
   * Everything on when there is no config, which is the ordinary shape of an
   * enrolled app: the variable exists to turn things OFF. An app that never
   * sets it collects the lot, and an app with no key collects the lot into its
   * own logger, because inert should still mean "captures locally" rather than
   * "captures nothing".
   */
  public enabledTrackers(): Record<SigilTracker, boolean> {
    const config = this.config;
    return {
      views: config?.analytics ?? true,
      errors: config?.blights ?? true,
      vitals: config?.vitals ?? true,
    };
  }

  /**
   * What this app is configured to do, resolved, for the sink to display.
   *
   * Resolved rather than raw on purpose: an app that sets nothing at all
   * reports a full answer, because "unset" and "everything on" are the same
   * running state and a page that showed them differently would be describing
   * the operator's typing rather than the app.
   *
   * Built from {@link enabledTrackers} rather than from the config's own field
   * names, so the tracker list has exactly one definition (`SIGIL_TRACKERS`)
   * and a fourth tracker needs no edit here. `feedbackButton` falls back to the
   * same default the schema applies, spelled once in {@link sigilConfig}.
   *
   * Normalized before it goes on the wire, and normalized again by the sink.
   * Not defensive theatre: this provider is substitutable (Lore replaces it to
   * report to itself in-process), so what reaches `deliver` is not guaranteed
   * to have come from here at all.
   */
  public reportedConfig(): SigilReportedConfig | undefined {
    const config = this.config;
    return sigilNormalizeReportedConfig({
      trackers: this.enabledTrackers(),
      feedback: config?.feedback ?? true,
      feedbackButton: config?.feedbackButton ?? "bottom-right",
      feedbackButtonExcludedPaths: config?.feedbackButtonExcludedPaths ?? [],
      reportOutsideProduction: config?.reportOutsideProduction ?? false,
      roles: this.reportedRoles(),
    });
  }

  /**
   * The app's roles, realm by realm, read from `SecurityProvider`.
   *
   * Only when the app registered it: `has` looks without creating, so an app
   * with no `alepha/security` reports an empty list rather than gaining a
   * security provider because its observer asked. No role is invented, and a
   * role's permissions never leave the app: a name and a description are what
   * a persona picker needs, and nothing more.
   */
  protected reportedRoles(): SigilReportedRoles {
    if (!this.alepha.has(SecurityProvider)) return [];
    const security = this.alepha.inject(SecurityProvider);
    return security.getRealms().map((realm) => ({
      realm: realm.name,
      roles: security.getRoles(realm.name).map((role) => ({
        name: role.name,
        ...(role.description ? { description: role.description } : {}),
      })),
    }));
  }

  /**
   * Where a reader goes to file feedback, derived rather than fetched.
   *
   * The sink used to hand this back, because the slug lived only there. That
   * round trip is what the slug-in-the-key removes: an app can address its own
   * project the moment it has a credential, with nothing to ask and nothing to
   * wait for before the first byte of a cold page.
   *
   * `undefined` in three cases, and only the first is a decision: the operator
   * turned feedback off, there is no key, or the key predates the format and
   * names no project. All three render the same nothing.
   */
  public feedbackUrl(): string | undefined {
    if (this.config?.feedback === false || !this.hasSink()) {
      return undefined;
    }
    const project = this.project();
    return project ? `${this.sinkOrigin()}/${project}/request` : undefined;
  }

  /**
   * Takes an envelope into the current batch, and sends it when it is due.
   *
   * Disabled trackers are dropped here rather than at the sink: the point of a
   * kill-switch is to stop the traffic, not to move where it is discarded.
   */
  public async ingest(
    envelope: SigilEnvelope,
    stamp: SigilStamp = {},
  ): Promise<void> {
    const enabled = this.enabledTrackers();
    const now = this.dateTime.nowMillis();
    const batch = this.batchFor(stamp);

    if (envelope.views?.length && enabled.views) {
      batch.views.push(...envelope.views);
    }
    if (envelope.vitals?.length && enabled.vitals) {
      batch.vitals.push(...envelope.vitals);
    }
    // Behind the vitals gate, like the envelope field says: the server's
    // half of "is this app fast".
    if (envelope.requests?.length && enabled.vitals) {
      for (const request of envelope.requests) {
        const key = `${request.method} ${request.route}\u0000${request.status}\u0000${request.bucket}`;
        const existing = batch.requests.get(key);
        if (existing) existing.count += request.count;
        else batch.requests.set(key, { ...request });
      }
    }
    // Behind the views gate, not one of its own: engagement is a fact about a
    // view, and an `engaged` total that outlived the `count` it divides into
    // would be worse than not collecting it.
    if (envelope.engagements?.length && enabled.views) {
      batch.engagements.push(...envelope.engagements);
    }
    if (envelope.errors?.length && enabled.errors) {
      for (const error of envelope.errors) {
        this.aggregate(batch, error);
      }
    }

    if (this.oldestPendingAt === undefined && this.hasPending()) {
      this.oldestPendingAt = now;
    }
    if (this.isDue(now) && !this.flushing) {
      await this.flush();
    }
  }

  /**
   * Merges one error into the batch under its fingerprint.
   *
   * The first occurrence of a crash keeps its sample; later ones only add to
   * the count. Replacing the sample would make the stored stack drift toward
   * the most recent occurrence, which is never the informative one. A runtime
   * violation takes the newest: its stack is not what groups it.
   */
  protected aggregate(
    batch: PendingBatch,
    error: NonNullable<SigilEnvelope["errors"]>[number],
  ) {
    const key = sigilFingerprintSource(
      error.name,
      error.stack,
      error.action,
      error.origin === "server" ? error.route || error.sourceUrl : undefined,
    );
    const existing = batch.errors.get(key);
    if (existing) {
      existing.count += error.count ?? 1;
      // The newest request, unlike the sample: it is what ties this group to
      // the other side's report of the same request, and the other side keeps
      // its newest too (#Q4404).
      if (error.requestId) existing.requestId = error.requestId;
      // The newest context too (#Q4748): it names the run that failed last.
      if (error.context) existing.context = error.context;
      // And the newest measure + message + route + stack: the latest crossing
      // of the rule (#Q5492, #Q5542 — keeps multi-flight loop.blocked suspects
      // fresh). The stack too, even an empty one (#Q6064): a violation is
      // grouped by its action, so the stored one may be another caller's.
      if (error.violation) {
        existing.violation = error.violation;
        existing.message = error.message;
        existing.route = error.route;
        existing.stack = error.stack;
      }
      return;
    }
    batch.errors.set(key, {
      name: error.name,
      message: error.message,
      stack: error.stack,
      sourceUrl: error.sourceUrl,
      origin: error.origin,
      count: error.count ?? 1,
      action: error.action,
      route: error.route,
      requestId: error.requestId,
      context: error.context,
      violation: error.violation,
    });
  }

  /**
   * Flushes at the end of a request, on runtimes that do not survive one.
   *
   * The batching below waits ten seconds or a cap, and decides only inside
   * `ingest()` — no timers, because a timer in a serverless isolate is a
   * promise nobody kept. That is right for a long-running server, where the
   * next request arrives and carries the decision forward.
   *
   * On Cloudflare Workers the isolate is torn down between requests. A batch
   * that has not reached a cap and is younger than the window is simply gone:
   * not delayed, lost. The app that most needs this — Lore — is exactly there.
   *
   * So on a serverless runtime the batch goes at the end of every request.
   * That costs the aggregation across requests, which is the point of batching,
   * but a fingerprint is still aggregated WITHIN a request — the crash loop
   * inside one handler, which is the volume case. Chatty and correct beats
   * quiet and empty.
   */
  protected readonly onResponse = $hook({
    on: "server:response:after",
    handler: () => {
      if (!this.alepha.isServerless()) return;
      if (!this.hasPending()) return;

      // Deferred, not awaited. The flush is a request to the sink, and awaiting
      // it here put that round trip inside the browser's own call — measured at
      // ~1.1 s cold against a live worker, for a response the visitor is
      // waiting on. Two things paid for it: the `pagehide` batch, which carries
      // the metrics finalised on the way out and is the one a browser tearing
      // down a document is least likely to keep alive for a second; and the
      // feedback button, which since the config started riding back on this
      // response cannot render until the sink has answered something it was
      // never asked.
      //
      // `defer` is not fire-and-forget on this runtime. The workerd variant
      // wraps the task in `executionCtx.waitUntil`, so the isolate is kept
      // alive until the flush settles rather than frozen at the response —
      // which is the whole reason this hook exists here instead of a timer.
      this.background.defer(() => this.flush());
    },
  });

  /**
   * Distinct stamp batches at which a flush becomes due immediately, and hard
   * ceiling under backpressure so visitor bursts or a down sink cannot grow
   * {@link pending} without bound (#Q5688).
   */
  protected static readonly MAX_PENDING_BATCHES = 256;
  protected static readonly HARD_MAX_PENDING_BATCHES = 512;

  /**
   * The batch a stamp writes into, created on first sight.
   *
   * Identity is the stamp fields together: two visitors from the same country
   * on the same kind of device are still two visitors, and a country that
   * arrives on one request and not the next is a different batch rather than
   * an update to the first.
   *
   * `traffic` is in the key even though it is derived from the same user-agent
   * the visitor hash already closes over, so it cannot differ within one
   * visitor. Leaving it out would make that redundancy load-bearing, and it
   * holds only for as long as the hash keeps its current inputs.
   *
   * `browser` and `os` are in the key on the same footing as `device`: they
   * separate visitors, they are derived from the user-agent the visitor hash
   * already closes over, and they cannot differ within one visitor. Leaving
   * either out would make that redundancy load-bearing, and it holds only for
   * as long as the hash keeps its current inputs.
   *
   * `host` is in the key for a different reason than any of the others. They
   * separate visitors; it separates addresses. An app answering on both an
   * apex and a `www` is one app with two front doors, and merging their events
   * into whichever batch existed first would file some of them under the
   * wrong one.
   */
  protected batchFor(stamp: SigilStamp): PendingBatch {
    const key = `${stamp.visitor ?? ""}\u0000${stamp.visitorPeriod ?? ""}\u0000${stamp.country ?? ""}\u0000${stamp.device ?? ""}\u0000${stamp.traffic ?? ""}\u0000${stamp.host ?? ""}\u0000${stamp.browser ?? ""}\u0000${stamp.os ?? ""}\u0000${stamp.auth ?? ""}\u0000${stamp.network?.number ?? ""}\u0000${stamp.network?.name ?? ""}`;
    let batch = this.pending.get(key);
    if (!batch) {
      while (this.pending.size >= SigilSinkProvider.HARD_MAX_PENDING_BATCHES) {
        const oldest = this.pending.keys().next().value;
        if (oldest === undefined) break;
        this.pending.delete(oldest);
      }
      batch = {
        stamp,
        views: [],
        vitals: [],
        engagements: [],
        errors: new Map(),
        requests: new Map(),
      };
      this.pending.set(key, batch);
    }
    return batch;
  }

  protected batchHasPending(batch: PendingBatch): boolean {
    return (
      batch.errors.size > 0 ||
      batch.requests.size > 0 ||
      batch.views.length > 0 ||
      batch.vitals.length > 0 ||
      batch.engagements.length > 0
    );
  }

  protected hasPending(): boolean {
    for (const batch of this.pending.values()) {
      if (this.batchHasPending(batch)) return true;
    }
    return false;
  }

  /**
   * Whether the batch should go now: because it has waited long enough, or
   * because holding more would build a payload the sink refuses.
   */
  protected isDue(now: number): boolean {
    if (!this.hasPending()) return false;
    if (this.pending.size >= SigilSinkProvider.MAX_PENDING_BATCHES) return true;
    // Per batch, because the caps bound one ENVELOPE and each batch is one.
    for (const batch of this.pending.values()) {
      if (batch.errors.size >= this.caps.errors) return true;
      if (batch.views.length >= this.caps.views) return true;
      if (batch.vitals.length >= this.caps.vitals) return true;
      if (batch.requests.size >= this.caps.requests) return true;
      if (batch.engagements.length >= this.caps.engagements) return true;
    }
    return now - (this.oldestPendingAt ?? now) >= this.flushWindowMs;
  }

  /**
   * Sends one capped batch, or logs it when there is no sink.
   *
   * The batch is cleared **before** the request: a sink that is down must not
   * make the app accumulate until it runs out of memory. Losing a batch is a
   * gap in a chart; holding every batch is an outage.
   *
   * **What is over the cap is carried forward, not dropped.** This used to
   * `slice` to the cap and then `reset()`, so anything past it was discarded
   * with no log and no counter — `pendingViews` at 49 taking a full 50-view
   * envelope sent 50 and lost 49. That is reachable on Node, where a batch
   * spans requests: `ingest()` pushes a whole envelope at once and `isDue()`
   * only fires afterwards, so pending jumps past the cap in a single call.
   * `sigilEnvelope` argues the case against exactly this — silently dropping
   * the tail of a batch makes a sink look healthy while it loses data — and
   * this method was the one place that did it.
   *
   * `oldestPendingAt` is deliberately left alone when a remainder survives: it
   * is older than what just went out, so it should be due immediately rather
   * than starting a fresh window.
   */
  public async flush(): Promise<void> {
    while (this.flushing) {
      await this.flushing;
    }
    if (!this.hasPending()) return;

    let release!: () => void;
    this.flushing = new Promise<void>((resolve) => {
      release = resolve;
    });

    try {
      await this.flushOnce();
    } finally {
      this.flushing = undefined;
      release();
    }
  }

  /**
   * Snapshots and delivers one capped batch cycle under the single-flight
   * lock held by {@link flush}.
   */
  protected async flushOnce(): Promise<void> {
    if (!this.hasPending()) return;

    // One envelope per stamp. Snapshotted first, because a batch that empties
    // is dropped from the map while we iterate it.
    const outgoing: Array<{ stamp: SigilStamp; envelope: SigilEnvelope }> = [];

    // Iterated directly: deleting the entry being visited is defined, and the
    // only entries deleted below are this one and ones already visited.
    for (const [key, batch] of this.pending) {
      if (!this.batchHasPending(batch)) {
        this.pending.delete(key);
        continue;
      }

      const views = batch.views.splice(0, this.caps.views);
      const vitals = batch.vitals.splice(0, this.caps.vitals);
      const engagements = batch.engagements.splice(0, this.caps.engagements);
      // Entries, so the surviving ones are deleted by the key they were stored
      // under rather than by a recomputed fingerprint.
      const errorEntries = [...batch.errors.entries()].slice(
        0,
        this.caps.errors,
      );
      for (const [errorKey] of errorEntries) batch.errors.delete(errorKey);
      const requestEntries = [...batch.requests.entries()].slice(
        0,
        this.caps.requests,
      );
      for (const [requestKey] of requestEntries) {
        batch.requests.delete(requestKey);
      }

      outgoing.push({
        stamp: batch.stamp,
        envelope: {
          ...(views.length ? { views } : {}),
          ...(vitals.length ? { vitals } : {}),
          ...(engagements.length ? { engagements } : {}),
          ...(errorEntries.length
            ? { errors: errorEntries.map(([, error]) => error) }
            : {}),
          ...(requestEntries.length
            ? { requests: requestEntries.map(([, request]) => request) }
            : {}),
        },
      });

      // Anything over the cap stays under the SAME stamp, which is the point:
      // a remainder carried under whoever flushes next would be the original
      // bug in slow motion.
      if (!this.batchHasPending(batch)) this.pending.delete(key);
    }

    if (!this.hasPending()) this.oldestPendingAt = undefined;

    // Not `hasSink`: a credential is not permission to report from a
    // development machine. Everything still goes to the logger, which is the
    // same treatment an app with no key at all gets.
    if (!this.reports()) {
      for (const { envelope } of outgoing) this.report(envelope);
      return;
    }

    // Resolved once per flush, not per batch: it is one answer for the whole
    // process, and the reason it is NOT in the batch key (see `batchFor`) -
    // every stamp in this flush carries the same copy.
    const config = this.reportedConfig();

    for (const { stamp, envelope } of outgoing) {
      try {
        // Isolate telemetry delivery in its own RuntimeUnit and detach any
        // parent request AbortSignal so flush work triggered during
        // `server:response:after` never inherits the active HTTP request's
        // unit (preventing `security.open-write` false positives on in-process
        // sinks and misattributed `db.*`/`http.*` violations) or aborts when a
        // client disconnects.
        await this.runtimeRules.runUnit(
          { kind: "job", route: "sigil.flush" },
          () =>
            this.alepha.context.detachSignal(() =>
              this.deliver({
                ...envelope,
                ...stamp,
                ...(config ? { config } : {}),
              }),
            ),
        );
      } catch (error) {
        // A sink that refuses or is unreachable must never surface as an app
        // error: the app is working, its observer is not. Per envelope, so one
        // failing stamp does not take the others with it.
        this.log.warn(`Sigil flush failed for ${this.sinkOrigin()}`, error);
      }
    }
  }

  /**
   * Hands one batch to the sink. The only request this provider makes.
   *
   * Its own method because an app can BE its own sink — Lore reports to itself
   * — and on workerd a Worker cannot fetch its own hostname: the subrequest
   * fails, and since the caller is fail-open it fails silently, leaving an app
   * that looks enrolled and reports nothing. A host in that position
   * substitutes this provider and answers in process. Everything else —
   * aggregation, the flush window, the caps, the fail-open handling around this
   * call — is shared, so the in-process path cannot drift into behaving
   * differently from the networked one.
   *
   * It used to have a sibling, `fetchConfig`, for the GET that asked the sink
   * what to collect. There is no such GET any more.
   */
  protected async deliver(payload: SigilForwarded & SigilStamp): Promise<void> {
    await this.http.fetch(`${this.sinkOrigin()}${SIGIL_INGEST_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.env.SIGIL_KEY}`,
      },
      body: JSON.stringify(payload),
    });
  }

  /**
   * What "no sink" looks like: the errors, aggregated, in the app's own log.
   *
   * Only errors. Views and vitals with nowhere to go are noise in a log file;
   * an error is the one thing an operator reading `journalctl` is looking for.
   */
  protected report(envelope: SigilEnvelope): void {
    for (const error of envelope.errors ?? []) {
      this.log.warn(
        `[sigil] ${error.name}: ${error.message}${
          (error.count ?? 1) > 1 ? ` (×${error.count})` : ""
        }`,
        { sourceUrl: error.sourceUrl, origin: error.origin },
      );
    }
  }

  protected reset(): void {
    this.pending.clear();
    this.oldestPendingAt = undefined;
  }
}

/**
 * Who an event is attributed to. Stamped by the app's own server, never by the
 * browser.
 */
export interface SigilStamp {
  country?: string;
  visitor?: string;
  /**
   * The period `visitor` belongs to. In the batch key: two hashes of two
   * periods are two visitors, and a flush spanning a period boundary must
   * not send one under the other's period.
   */
  visitorPeriod?: string;
  /**
   * The visitor's network, when the platform gives it. In the batch key:
   * two visitors on two networks in one flush window are two batches, each
   * sent under its own network.
   */
  network?: SigilNetwork;
  device?: string;
  /**
   * `bot` | `human`, from the user-agent and the network. See {@link sigilTrafficKind} for what
   * that claim is and is not worth.
   */
  traffic?: string;
  /**
   * `chrome` | `safari` | `firefox` | `edge` | `other`, from the user-agent.
   */
  browser?: string;
  /**
   * `windows` | `macos` | `ios` | `android` | `linux` | `other`, from the same
   * header.
   */
  os?: string;
  /**
   * `user` | `anon`, from whether a session was on the request.
   *
   * ⚠️ In the batch key on the same footing as `traffic`, and for the same
   * reason: it IS derivable from the visitor hash, which closes over the
   * session - and a hash is opaque, so nothing downstream can perform that
   * derivation. Leaving a field out because something else implies it is how
   * redundancy becomes load-bearing.
   */
  auth?: string;
  /**
   * Where this app answers, from its own inbound `Host` header.
   *
   * The odd one out: every other field here describes the visitor, this one
   * describes the app. It rides with them because it comes from the same place
   * and is knowable at the same moment - the request the app's own server is
   * handling - and because a batch is only ever flushed under one stamp, so
   * carrying it here is what keeps an app served on two hosts from reporting
   * both under whichever one flushed last.
   */
  host?: string;
}

/**
 * One stamp's worth of pending events.
 *
 * @see SigilSinkProvider.pending
 */
interface PendingBatch {
  stamp: SigilStamp;
  views: NonNullable<SigilEnvelope["views"]>;
  vitals: NonNullable<SigilEnvelope["vitals"]>;
  engagements: NonNullable<SigilEnvelope["engagements"]>;
  /**
   * Errors waiting to be sent, keyed by fingerprint source.
   */
  errors: Map<string, AggregatedError>;
  /**
   * Request durations waiting to be sent, folded by route, method, status
   * class and bucket (#Q3777).
   */
  requests: Map<string, NonNullable<SigilEnvelope["requests"]>[number]>;
}
