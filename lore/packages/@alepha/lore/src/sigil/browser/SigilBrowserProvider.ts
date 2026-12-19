import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
/*
 * The `react:*` entries of the container's event map are declared by these two
 * modules, and the listeners below name three of them. Type-only and therefore
 * erased, so this is not a runtime dependency on React - it just stops this
 * file's event names from being spelled against a map it never asked for.
 */
import type {} from "alepha/react";
import type {} from "alepha/react/router";
import { ReactVitalsProvider } from "alepha/react/vitals";
import type {} from "alepha/server/links";
import { isHydrationMismatchError } from "alepha/vitals";

import type { SigilEnvelope } from "../shared/schemas/sigilEnvelope.ts";
import {
  isSigilBrowserViolationRule,
  sanitizeClientViolation,
} from "../shared/sigilBrowserViolations.ts";
import { sigilCampaign } from "../shared/sigilCampaign.ts";
import {
  SIGIL_FIRST_INGEST_MAX_MS,
  sigilClientAtom,
  sigilConfigIsFresh,
} from "../shared/sigilClientAtom.ts";
import type { SigilTracker } from "../shared/sigilFeatures.ts";
import { sigilReferrerHost } from "../shared/sigilReferrerHost.ts";
import { sigilScrubUrl } from "../shared/sigilScrubUrl.ts";
import { SigilQueue } from "./SigilQueue.ts";
import { SigilTrail } from "./SigilTrail.ts";

/**
 * Browser bootstrap: subscribes to framework hooks, batches what it observes, and
 * posts the envelope to the same-origin `/api/sigil/ingest` proxy. No
 * credential lives here. Active in production + browser only.
 *
 * Each tracker is gated by {@link sigilClientAtom} — the SSR-hydrated view
 * of what the sink currently wants. Gates are read lazily, per event, because
 * the atom is hydrated on `ready`, after this `start` hook has attached its
 * listeners; reading them once here would freeze the pre-hydration defaults.
 *
 * A page served from a file or a cache carries a config older than the visit.
 * `configAt` on the atom is what says so, and the first ingest call brings back
 * the current one — see the `react:browser:render:before` handler.
 */
export class SigilBrowserProvider {
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  /**
   * What emits `react:vital:measured`, which nothing does unless it is
   * injected. Free of React: this subpath keeps the sigil usable without it.
   */
  protected readonly vitals = $inject(ReactVitalsProvider);
  protected queue?: SigilQueue;

  /**
   * The feedback trail (#Q4038): recent crashes, paths and actions, in
   * memory only, read by the feedback button when the visitor files a
   * report. Filled whatever the sink's `enabled` flags say.
   */
  public readonly trail = new SigilTrail(() => this.dateTime.nowMillis());

  /**
   * Whether the hydration render has already been counted as a pageview.
   *
   * Both `react:transition:end` and `react:browser:render:before` fire for the initial
   * render — `ReactBrowserProvider`'s `ready` hook awaits `render()`, which
   * emits the transition, and then emits the browser render itself, about two
   * milliseconds later. Listening to both counted every visit's landing page
   * twice, which is the one number a docs site is read for.
   *
   * The `browser:render` listener is the keeper, because it fires after atom
   * hydration and so sees the sink's real feature flags rather than the
   * pre-hydration defaults. So the transition listener stands down until this
   * flag is set, and owns every navigation after it.
   */
  protected initialRenderCounted = false;

  /**
   * Ceiling on the wait for LCP before the first ingest goes out. A field
   * rather than the constant inlined, so a test can shorten it.
   */
  protected firstIngestDelayMs = SIGIL_FIRST_INGEST_MAX_MS;

  /**
   * Whether the render hook has queued the pageview and started the wait.
   */
  protected firstIngestArmed = false;

  /**
   * Which of the two waits is running.
   *
   * A stale-config page waits for LCP, because what it needs is the answer and
   * it needs it before it can render its feedback button. A fresh one waits for
   * the engagement verdict, because it needs nothing and may as well leave once
   * there is nothing left to say. LCP arriving is only a release signal for the
   * first of them.
   */
  protected firstIngestWaitsForLcp = false;

  /**
   * Whether the first ingest has gone out. It happens once per page load.
   */
  protected firstIngestSent = false;

  /**
   * Whether LCP has arrived, which may be before the render hook runs.
   */
  protected lcpSeen = false;

  protected firstIngestTimer?: ReturnType<typeof setTimeout>;

  /**
   * The path engagement is currently being measured for, and whether its
   * verdict is in. One pair rather than a set: only one path is on screen at a
   * time, and a `Set` of every path ever visited would keep a long-lived tab's
   * memory growing for no gain.
   *
   * "Settled" rather than "reported" because the two came apart: the verdict is
   * reached whether or not a row is recorded for it, and a page with the views
   * tracker off records none. The opening envelope waits on the verdict, so a
   * flag that only flipped when a row was written would leave such a page
   * holding forever.
   */
  protected engagementPath?: string;
  protected engagementSettled = false;

  protected dwellTimer?: ReturnType<typeof setTimeout>;

  /**
   * Cookieless per-page-load dedup for browser runtime violations, keyed by
   * `(rule, route, action)` and capped per page load (#Q5384).
   */
  protected readonly seenViolations = new Set<string>();
  protected static readonly MAX_VIOLATIONS_PER_PAGE = 50;

  /**
   * How long a visitor has to stay before dwelling alone counts as engagement.
   *
   * Ten seconds is chosen against what it has to separate: a scraper fetching
   * a page and moving on, versus a person reading a paragraph of it. A field
   * rather than a constant so a test does not have to wait it out.
   */
  protected dwellMs = 10_000;

  /**
   * Where envelopes go: the app's own server, which holds the credential.
   *
   * Same-origin on a website. In a native shell the document's origin is the
   * WebView's (`https://localhost`, `capacitor://localhost`), which serves the
   * bundled files and nothing else, so the post goes to the origin every
   * host-less `$client` already calls there: the links module's `hostname`.
   * Read by its state key, so this provider keeps importing nothing at runtime
   * from the links module.
   */
  protected ingestUrl(): string {
    const hostname = this.alepha.store.get(
      "alepha.server.links.options",
    )?.hostname;
    return `${hostname ?? ""}/api/sigil/ingest`;
  }

  protected readonly start = $hook({
    on: "start",
    handler: () => {
      if (typeof window === "undefined") return;
      this.recordTrail();
      if (!this.alepha.isProduction()) return;

      // Every response carries the current config, so the app's own server —
      // which reads it from env on each request — is what keeps a long-lived
      // page current. No second endpoint, and no call that exists only to ask.
      const send = async (
        env: SigilEnvelope,
        options: { keepalive: boolean } = { keepalive: false },
      ): Promise<void> => {
        try {
          const res = await fetch(this.ingestUrl(), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(env),
            /*
             * Only on the way out.
             *
             * `keepalive` is what lets a request outlive the document, and the
             * flush on `pagehide` needs it. Everything else was paying its
             * price for nothing: the browser caps every keepalive body in a
             * document at 64 KiB TOGETHER and refuses the `fetch`
             * synchronously past it - no status, no retry, the batch is
             * simply gone. A debounced flush has a live page to be answered
             * on, so it goes as an ordinary request and leaves the quota to
             * the one that genuinely races the unload.
             */
            keepalive: options.keepalive,
            credentials: "same-origin",
          });
          const body = await res.json();
          if (body?.config) {
            this.alepha.store.set(sigilClientAtom, body.config);
            // Applies to what is already waiting, not just to what comes next.
            // The trackers gated at enqueue used the config this page was
            // served with, which on anything served from a file or a cache is
            // older than the visit.
            this.queue?.dropDisabled(body.config.enabled ?? {});
          }
        } catch {
          // The app is working; its observer is not. Never the app's problem.
        }
      };

      this.queue = new SigilQueue(send);

      this.alepha.events.on("react:transition:end", (ev) => {
        // The first one is the hydration render, and `react:browser:render:before`
        // below already counts that. See {@link initialRenderCounted}.
        if (!this.initialRenderCounted) return;
        if (!this.wants("views")) return;
        const path = ev.state?.url?.pathname ?? location.pathname;
        // A new path is a new thing to have engaged with, so the flag resets
        // and the dwell timer restarts. Without the reset, a visitor who
        // scrolled the landing page would be counted as engaged with every
        // page they went on to skim.
        this.resetEngagement(path);
        this.queue!.addView(path, this.dateTime.nowMillis());
      });

      // ⚠️ All three sources go through `isCrash`. `react:action:error` fires
      // for every failed `$client` call, so without it a mistyped password,
      // a duplicate email on register and a 403 on a page the visitor may
      // not see all arrived as crashes.
      this.alepha.events.on("react:action:error", (ev) => {
        if (!this.wants("errors")) return;
        if (this.isInputRefusal(ev)) return;
        if (!this.isCrash(ev.error)) return;
        this.queue!.addError(this.toError(ev.error, location.href));
      });

      /*
       * ⚠️ NOT covered by the `window.onerror` listener below, and it used to
       * be. React's default recoverable-error handler calls `reportError`, so
       * a hydration mismatch did reach that listener - as the minified `#418`
       * with its arguments blanked, no route and no component. Passing
       * `onRecoverableError` in `ReactBrowserRendererProvider` replaces that
       * default, so this is now the ONLY way these arrive. Deleting it does
       * not fall back to the old report; it loses them.
       *
       * The component stack is appended to the stack rather than sent beside
       * it: the envelope has no field for it, and the sink fingerprints on the
       * stack - so the subtree that mismatched is what separates one of these
       * from another, which is exactly what a fingerprint should key on.
       */
      this.alepha.events.on("react:render:recovered", (ev) => {
        // Hydration mismatches are emitted as `ui.hydration-mismatch` runtime
        // violations by `ReactRuntimeRules` and forwarded via
        // `runtime:rule:violated` (#Q5387), so skip here to avoid creating both
        // a crash group and a violation group in Lore.
        if (isHydrationMismatchError(ev.error)) return;
        this.reportRenderError(ev);
      });

      /*
       * A render crash an error boundary caught: the visitor sees a fallback
       * instead of the page. React fires no `window.error` for what a
       * boundary caught, so before this listener a pure client-side render
       * crash reported nothing at all.
       */
      this.alepha.events.on("react:render:caught", (ev) =>
        this.reportRenderError(ev),
      );

      /*
       * A page layer that failed (its loader threw, its lazy chunk would not
       * load) and that the route's `errorHandler` replaced with an error
       * page: no boundary caught it and no transition failed, so before this
       * listener the visitor saw "Something went wrong" and nothing was
       * reported. A 404 page is not a crash: `isCrash` leaves it out.
       */
      this.alepha.events.on("react:layer:error", (ev) =>
        this.reportRenderError(ev),
      );

      this.alepha.events.on("runtime:rule:violated", (violation) => {
        if (!this.wants("errors")) return;
        if (!isSigilBrowserViolationRule(violation.rule)) return;
        const clean = sanitizeClientViolation({
          rule: violation.rule,
          measured: violation.measured,
          limit: violation.limit,
          unit: violation.unit,
          coldStart: violation.coldStart,
        });
        if (!clean) return;

        const route = (violation.route ?? "").slice(0, 600);
        const ctx = violation.context ?? {};
        const explicitAction =
          typeof ctx.action === "string" && ctx.action ? ctx.action : "";
        const eventType =
          typeof ctx.eventType === "string" && ctx.eventType
            ? ctx.eventType
            : "";
        const target =
          typeof ctx.target === "string" && ctx.target && ctx.target !== route
            ? ctx.target
            : "";
        const action = (
          explicitAction ||
          [clean.rule, route, eventType, target].filter(Boolean).join(" ")
        ).slice(0, 200);

        const dedupKey = `${clean.rule}|${route}|${action}`;
        if (
          this.seenViolations.has(dedupKey) ||
          this.seenViolations.size >=
            SigilBrowserProvider.MAX_VIOLATIONS_PER_PAGE
        ) {
          return;
        }
        this.seenViolations.add(dedupKey);

        this.queue!.addError({
          name: `RuntimeViolation: ${clean.rule}`.slice(0, 200),
          message:
            `${clean.measured} ${clean.unit} over the limit of ${clean.limit} ${clean.unit}`.slice(
              0,
              2000,
            ),
          stack: String(violation.stack ?? "").slice(0, 4096),
          sourceUrl: sigilScrubUrl(
            route ? `rule:${clean.rule} ${route}` : `rule:${clean.rule}`,
          ),
          origin: "client",
          action,
          ...(route ? { route } : {}),
          violation: clean,
        });
      });

      window.addEventListener("error", (e) => {
        if (!this.wants("errors")) return;
        const error = e.error ?? e;
        if (!this.isCrash(error)) return;
        this.queue!.addError(this.toError(error, location.href));
      });

      window.addEventListener("unhandledrejection", (e) => {
        if (!this.wants("errors")) return;
        if (!this.isCrash(e.reason)) return;
        this.queue!.addError(this.toError(e.reason, location.href));
      });

      this.alepha.events.on("react:vital:measured", (m) => {
        if (!this.wants("vitals")) return;
        // `m.path`, not `location.pathname`: the metric carries the page it
        // was measured on, which by the time it is reported is usually not
        // the page on screen.
        this.queue!.addVital({
          path: m.path,
          metric: m.metric,
          // The sink's histogram format: integers, so CLS, which is unitless,
          // buckets with the same machinery as the millisecond metrics.
          value: Math.round(m.metric === "cls" ? m.value * 1000 : m.value),
          ts: this.dateTime.nowMillis(),
        });
      });

      this.alepha.events.on("react:lcp:painted", () => this.onLcpArrived());

      this.observeEngagement();

      // The two ways out, and the only two flushes that may outlive the page.
      window.addEventListener("pagehide", () => {
        void this.queue!.flush({ keepalive: true });
      });

      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
          void this.queue!.flush({ keepalive: true });
        }
      });

      // The initial pageview is deferred to `react:browser:render:before` (fires once,
      // after atom hydration) so it respects the hydrated feature flags instead
      // of the pre-hydration default.
      this.alepha.events.on("react:browser:render:before", () => {
        this.initialRenderCounted = true;

        // Nothing leaves until this load's envelope is complete - see
        // `SigilQueue.hold`. Held before the view below is queued, so the
        // debounce is never armed in the first place.
        //
        // Guarded on the same flag as the wait it belongs to. This hook is
        // meant to fire once per load, but a second one after the release
        // would re-hold a queue whose only release point has already been
        // spent, and the page would then report nothing until `pagehide`.
        if (!this.firstIngestArmed) this.queue!.hold();

        this.resetEngagement(location.pathname);
        if (this.wants("views")) {
          // The referrer rides on this view and no other. `document.referrer`
          // describes how the *document* was loaded, so it keeps its value
          // across every client-side navigation that follows — attaching it to
          // the `transition:end` views above would report one arrival from
          // Hacker News as however many pages that visitor went on to read.
          this.queue!.addView(location.pathname, this.dateTime.nowMillis(), {
            referrer: sigilReferrerHost(document.referrer, location.origin),
            campaign: sigilCampaign(location.search ?? ""),
          });
        }

        this.armFirstIngest(
          sigilConfigIsFresh(
            this.alepha.store.get(sigilClientAtom),
            this.dateTime.nowMillis(),
          ),
        );
      });
    },
  });

  /**
   * Starts the wait that the queue is held for, and with it decides what the
   * page load's one request is waiting on.
   *
   * Arming is what the render hook contributes, and it matters that the wait
   * starts here rather than at `start`: the pageview is queued by that hook, so
   * an ingest sent before it would carry an empty envelope and leave the view
   * for a later request — the second request this exists to remove. LCP that
   * already arrived is therefore honoured *now*, not earlier.
   *
   * ## The two waits
   *
   * A page whose stamped config has gone stale (a prerendered file, an edge
   * cache, a restored document) has to ask, because until the answer arrives
   * its feedback button cannot know whether to render. So it waits only for the
   * page to settle: LCP, or {@link firstIngestDelayMs} as the ceiling for a
   * browser that never dispatches one. Its engagement follows in a request of
   * its own, ten seconds later. That is the price of asking early, and only
   * pages served from something that kept them pay it.
   *
   * A page whose config is fresh has nothing to ask for, so it waits for the
   * last fact about the load to be known: whether the visitor engaged, which
   * {@link dwellMs} settles. Every earlier signal (the view, TTFB, FCP, LCP)
   * has landed well before then, so the whole load reports itself in one
   * request instead of two.
   *
   * The fresh wait arms no timer of its own on purpose. `resetEngagement` has
   * already scheduled the dwell, and a second timer set to the same delay would
   * make which request the engagement lands in a question of which `setTimeout`
   * was created first.
   */
  protected armFirstIngest(configIsFresh: boolean) {
    if (this.firstIngestArmed) return;
    this.firstIngestArmed = true;
    this.firstIngestWaitsForLcp = !configIsFresh;

    if (configIsFresh) return;

    if (this.lcpSeen) {
      this.sendFirstIngest();
      return;
    }

    this.firstIngestTimer = setTimeout(
      () => this.sendFirstIngest(),
      this.firstIngestDelayMs,
    );
  }

  /**
   * The page has painted its main content. Sends the first ingest if the
   * render hook has already queued the view, and otherwise is remembered for
   * when it does.
   */
  protected onLcpArrived() {
    this.lcpSeen = true;
    // Only the stale-config wait is a wait for LCP. A fresh page is waiting on
    // the engagement verdict, and the main content having painted says nothing
    // about that.
    if (this.firstIngestArmed && this.firstIngestWaitsForLcp) {
      this.sendFirstIngest();
    }
  }

  /**
   * Sends everything collected so far, once, and lifts the hold the load was
   * assembled under.
   *
   * Forced only on the wait that had something to ask. An empty envelope buys
   * exactly one thing, and it is the only way a page with every tracker off ever
   * learns it was switched back on — and only a page whose config was already
   * stale needs to buy it. A fresh one knows, so when it has nothing to say it
   * says nothing.
   */
  protected sendFirstIngest() {
    if (this.firstIngestSent) return;
    this.firstIngestSent = true;

    if (this.firstIngestTimer) {
      clearTimeout(this.firstIngestTimer);
      this.firstIngestTimer = undefined;
    }

    void this.queue?.release({ force: this.firstIngestWaitsForLcp });
  }

  /**
   * Attaches the three engagement signals, once, for the lifetime of the page.
   *
   * Listeners are page-level and permanent rather than re-attached per
   * navigation: {@link resetEngagement} moves the target, so re-binding on
   * every route change would only add ways to leak a listener.
   *
   * `scroll` and `click` are passive and cheap; the dwell timer covers the
   * reader who opens a short page, reads it without moving, and leaves. All
   * three are things an automated fetch does not do, which is the entire
   * reason this is measured behaviourally rather than guessed from a
   * user-agent.
   */
  protected observeEngagement() {
    const mark = () => this.markEngaged();
    window.addEventListener("scroll", mark, { passive: true });
    window.addEventListener("click", mark, { passive: true });
    window.addEventListener("keydown", mark, { passive: true });
  }

  /**
   * Points engagement at a new path and restarts the dwell timer.
   */
  protected resetEngagement(path: string) {
    this.engagementPath = path;
    this.engagementSettled = false;
    if (this.dwellTimer) clearTimeout(this.dwellTimer);
    this.dwellTimer = setTimeout(() => this.markEngaged(), this.dwellMs);
  }

  /**
   * Settles engagement for the current path, at most once per path, and sends
   * what the load has been holding.
   *
   * Recording is gated on the views flag for the same reason `dropDisabled`
   * clears both arrays together: an `engaged` count that outlives the `count`
   * it is a fraction of is worse than no count at all. Settling is not gated,
   * because the verdict is reached either way and the opening envelope is
   * waiting on the verdict, not on the row.
   */
  protected markEngaged() {
    if (this.engagementSettled) return;
    if (!this.engagementPath) return;
    this.engagementSettled = true;
    if (this.dwellTimer) {
      clearTimeout(this.dwellTimer);
      this.dwellTimer = undefined;
    }

    if (this.wants("views")) {
      this.queue?.addEngagement(this.engagementPath, this.dateTime.nowMillis());
    }

    if (!this.firstIngestArmed || this.firstIngestWaitsForLcp) {
      // The release belongs to the LCP wait, not to this. Before that wait
      // ends the row simply rides the opening envelope; after it, nothing else
      // is coming for this path (the early signals are long gone, and CLS/INP
      // only finalize at hidden), so a debounce window here would be five
      // seconds spent waiting for an envelope that cannot grow.
      if (this.firstIngestSent) void this.queue?.flush();
      return;
    }

    // The verdict was the last thing the opening envelope was waiting for.
    this.sendFirstIngest();
  }

  /**
   * Returns the list of pending view paths in the queue.
   * Useful for testing and debugging.
   */
  public debugPendingViews(): string[] {
    return this.queue?.pendingViews() ?? [];
  }

  /**
   * Returns the referrer attached to each pending view, positionally aligned
   * with {@link debugPendingViews}. Only a page load's own view ever carries
   * one — see the `react:browser:render:before` handler.
   */
  public debugPendingViewReferrers(): Array<string | undefined> {
    return this.queue?.pendingViewReferrers() ?? [];
  }

  /**
   * The pending views in full, and the paths engagement has been recorded for.
   * Both exist for tests; nothing in the app reads them.
   */
  public debugPendingViewRecords() {
    return this.queue?.pendingViewRecords() ?? [];
  }

  /**
   * The messages of the pending errors, so a test can ask which errors the
   * `isCrash` filter kept.
   */
  public debugPendingErrors(): string[] {
    return this.queue?.pendingErrorMessages() ?? [];
  }

  public debugPendingErrorStacks(): string[] {
    return this.queue?.pendingErrorStacks() ?? [];
  }

  /**
   * The pending errors whole, for a test asking what a failed action's
   * report carries beside its message (#Q4404).
   */
  public debugPendingErrorRecords() {
    return this.queue?.pendingErrorRecords() ?? [];
  }

  public debugPendingEngagements(): string[] {
    return this.queue?.pendingEngagements() ?? [];
  }

  /**
   * Whether the opening envelope is still being held. See `SigilQueue.hold`.
   */
  public debugQueueHeld(): boolean {
    return this.queue?.isHeld() ?? false;
  }

  /**
   * Whether this event should be collected.
   *
   * Read live, per event, rather than resolved once: the atom is replaced when
   * an ingest response brings a newer config, and the whole point of a
   * kill-switch is that events after it stop.
   *
   * Every tracker obeys its switch, errors included. There is no sampling
   * here: the appetite is a declared setting rather than something the sink
   * dictates per page, so an app that wants less says so once.
   */
  protected wants(tracker: SigilTracker): boolean {
    return this.alepha.store.get(sigilClientAtom).enabled[tracker] !== false;
  }

  /**
   * Normalises any thrown value into the error shape expected by the ingest
   * envelope. Truncates message and stack to safe lengths.
   *
   * `sourceUrl` is scrubbed here rather than at the sink so the query string
   * never leaves the browser — see {@link sigilScrubUrl} for what that field
   * was carrying. Callers pass `location.href`; what goes in the envelope is
   * the origin and path.
   */
  /**
   * Whether a failed action is a form refusing what a person typed.
   *
   * A form refuses input with a `FormValidationError`: its schema did (a
   * required field left empty, which `FormModel` rethrows as one), or its
   * handler did, by throwing one. Neither carries a status, so `isCrash`
   * alone kept them, and somebody submitting the quest form without a title
   * filed a crash (error #585, #Q2343).
   *
   * ⚠️ Both halves are needed. `type: "form"` alone would also drop a
   * `SchemaValidationError` raised inside a form's handler, which is a
   * response breaking its own schema, a real fault. And giving
   * `SchemaValidationError` a 400 status instead would silence that same
   * fault everywhere.
   *
   * ⚠️ Matched on the NAME, not `instanceof`: this provider imports nothing
   * at runtime from `alepha/react` (the imports above are type-only), and
   * pulling the form module in to answer one comparison would put it in
   * every enrolled app's bundle. `FormValidationError.name` is
   * `"FORM_VALIDATION"`.
   */
  protected isInputRefusal(ev: { type?: string; error?: unknown }): boolean {
    return (
      ev.type === "form" &&
      (ev.error as { name?: string } | undefined)?.name === "FORM_VALIDATION"
    );
  }

  /**
   * A render error React handed to a root option, recovered or caught by a
   * boundary.
   *
   * The component stack is appended to the stack rather than sent beside it:
   * the envelope has no field for it, and the sink fingerprints on the stack,
   * so the subtree that failed is what separates one of these from another.
   */
  protected reportRenderError(ev: {
    error: unknown;
    componentStack?: string;
  }): void {
    if (!this.wants("errors")) return;
    if (!this.isCrash(ev.error)) return;
    const error = this.toError(ev.error, location.href);
    this.queue!.addError(
      ev.componentStack
        ? {
            ...error,
            stack: `${error.stack}\n${ev.componentStack}`.slice(0, 4096),
          }
        : error,
    );
  }

  /**
   * Fills {@link trail} from the sources the error queue and the page views
   * already read (#Q4038), through the same crash and input-refusal filters,
   * so a mistyped password or a 403 never lands there. Paths only, scrubbed
   * of query and fragment like `hostPath`.
   */
  protected recordTrail(): void {
    this.trail.addPage(location.pathname);
    this.alepha.events.on("react:transition:end", (ev) => {
      this.trail.addPage(ev.state?.url?.pathname ?? location.pathname);
    });
    this.alepha.events.on("react:action:begin", (ev) => {
      const name = this.actionName(ev);
      if (name) this.trail.beginAction(name);
    });
    this.alepha.events.on("react:action:success", (ev) => {
      const name = this.actionName(ev);
      if (name) this.trail.endAction(name, "success");
    });
    this.alepha.events.on("react:action:error", (ev) => {
      const name = this.actionName(ev);
      if (name) this.trail.endAction(name, "error");
      if (this.isInputRefusal(ev) || !this.isCrash(ev.error)) return;
      this.trailError(ev.error);
    });
    const caught = (ev: { error: unknown }) => {
      if (this.isCrash(ev.error)) this.trailError(ev.error);
    };
    this.alepha.events.on("react:render:recovered", caught);
    this.alepha.events.on("react:render:caught", caught);
    this.alepha.events.on("react:layer:error", caught);
    window.addEventListener("error", (e) => {
      const error = e.error ?? e;
      if (this.isCrash(error)) this.trailError(error);
    });
    window.addEventListener("unhandledrejection", (e) => {
      if (this.isCrash(e.reason)) this.trailError(e.reason);
    });
  }

  /**
   * An action's name in the trail, or nothing when it does not belong there
   * (#Q4106): an action with no `id` said only "custom" and crowded out the
   * ones that say something, a transition is already a page, and a query
   * is a read the page made, not something the visitor did.
   */
  protected actionName(ev: { id?: string; type?: string }): string | undefined {
    if (ev.type === "transition" || ev.type === "query") return undefined;
    return ev.id || undefined;
  }

  protected trailError(error: unknown): void {
    this.trail.addError(
      this.toError(error, location.href).message,
      location.pathname,
    );
  }

  /**
   * Whether this is a fault rather than a refusal.
   *
   * **The same rule the server side applies**, deliberately duplicated rather
   * than derived: `SigilServerErrors.isCrash` states it at length, and the
   * short version is that every 4xx is the app working. 400 is bad input, 404
   * is a path that does not exist, 401 and 403 are a logged-out or
   * under-privileged visitor. A crash inbox that lists them is an inbox
   * nobody opens, which costs the 5xx sitting underneath.
   *
   * The browser side had no such filter, and it is the side that produces
   * the most of them: `react:action:error` fires for every failed `$client`
   * call, so every 4xx an API hands a form was filed as a crash. A public
   * login form across N tenants meant every mistyped password minted ingest
   * traffic and an inbox row - and the fingerprint is stack-based, so each
   * deploy re-fingerprinted them into fresh errors.
   *
   * Kept: 5xx, and anything with no status at all. A missing status means the
   * error never reached the point of becoming a response, which is the
   * definition of a crash - and it is what makes a plain `TypeError` from a
   * render still report.
   *
   * **The lifecycle's own 503 is dropped too** (`SERVER_NOT_READY`, the
   * server's `ServerNotReadyError`): the answer of a server that is starting
   * or stopping, which every open tab meets once per deploy, and which tells
   * the client to retry. Read by name, as the server side reads it. Unlike
   * the server, which drops it only while it is itself not ready (a ready
   * server re-throwing an upstream's is at fault), the browser drops it
   * whenever it arrives: it is the app the page talks to that is restarting,
   * not the page that failed. Any other 503 is still a crash.
   *
   * ⚠️ The status is NOT carried in the envelope. Its only use is this
   * decision, the browser knows it at the moment it decides, and sending it
   * so the sink could re-derive the same answer would put the policy in two
   * places - which is the thing this filter exists to stop.
   */
  protected isCrash(error: unknown): boolean {
    if (
      (error as { name?: unknown } | undefined)?.name === "SERVER_NOT_READY"
    ) {
      return false;
    }
    const status = (error as { status?: number } | undefined)?.status;
    if (typeof status !== "number") return true;
    return status >= 500;
  }

  /**
   * The report for one thrown value.
   *
   * A failed `$client` call (#Q4404) also names its action, from the
   * `action` the client stamps on the error, and the request id of the
   * response (`data.requestId`): the message leads with the action, the sink
   * fingerprints on it, and the request id ties the report to the server
   * error of the same request. Before, such a report said only
   * `Internal Server Error`, with no stack.
   */
  protected toError(err: unknown, sourceUrl: string) {
    // A thrown value is whatever the thrower felt like: `Partial<Error>` says
    // "read these three if they are there" without claiming they are.
    const shape = err as
      | (Partial<Error> & {
          action?: { name?: unknown; method?: unknown; path?: unknown };
          data?: { requestId?: unknown };
        })
      | undefined;
    const message = this.text(shape?.message ?? err);
    const action =
      typeof shape?.action?.name === "string" ? shape.action.name : undefined;
    const requestId = shape?.data?.requestId;
    return {
      name: shape?.name ?? "Error",
      message: (action ? `${action}: ${message}` : message).slice(0, 2000),
      stack: this.text(shape?.stack).slice(0, 4096),
      sourceUrl: sigilScrubUrl(sourceUrl),
      ...(action
        ? {
            action: action.slice(0, 200),
            route:
              `${this.text(shape?.action?.method)} ${this.text(shape?.action?.path)}`
                .trim()
                .slice(0, 600),
          }
        : {}),
      ...(typeof requestId === "string" && requestId
        ? { requestId: requestId.slice(0, 128) }
        : {}),
    };
  }

  /**
   * A thrown value as a string.
   *
   * `String()` on an object yields `[object Object]`, which is what this has
   * always reported and what it keeps reporting: something thrown in place of
   * an `Error` has no message to name, and serialising it whole would put
   * whatever fields it happens to carry into an error report.
   */
  protected text(value: unknown): string {
    switch (typeof value) {
      case "string":
        return value;
      case "number":
      case "boolean":
      case "bigint":
        return `${value}`;
      default:
        return value == null ? "" : "[object Object]";
    }
  }
}
