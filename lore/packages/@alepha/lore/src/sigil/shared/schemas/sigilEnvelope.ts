import { type Infer, z } from "alepha";

import {
  SIGIL_CONTEXT_MAX_KEY,
  SIGIL_CONTEXT_MAX_VALUE,
} from "../sigilErrorContext.ts";
import { sigilNetworkSchema } from "../sigilNetwork.ts";
import { sigilReportedConfig } from "./sigilReportedConfig.ts";
import { sigilViolation } from "./sigilViolation.ts";

/**
 * When the event happened, epoch milliseconds, as claimed by the client.
 *
 * The sink used to bucket everything at absorb time, which is when the batch
 * arrived rather than when the page was viewed. The browser holds a batch for
 * five seconds, the app's own sink provider holds it for up to ten more, and a
 * retry adds however long the sink was unreachable — so an event near an hour
 * boundary routinely landed in the wrong bucket, and a deploy at 14:00 could
 * not be read against 13:00, which is the entire reason these buckets are
 * hourly.
 *
 * Optional, and it stays optional: a browser bundle and the sink it reports to
 * deploy independently, so a client that predates this field must keep working.
 * Absent means "use absorb time", the old behaviour.
 *
 * **Client-supplied and therefore hostile.** Nothing stops whoever holds the
 * sigil token from claiming any time at all, so the sink clamps it to a window
 * around its own clock before it reaches a bucket. Trusting it outright would
 * let a token-holder rewrite history rather than merely inflate the present,
 * which is the weaker property the count already has.
 */
export const sigilEventTime = z.integer().min(0).optional();

/**
 * Mutualized sigil envelope the browser POSTs to the same-origin proxy,
 * and that the server forwards to the sink.
 *
 * The proxy stamps `country`, `visitor` and `device` server-side: the
 * browser never sets them, and the raw IP never leaves the app.
 *
 * Every array is capped. A payload over the cap is refused with 413 rather than
 * truncated: silently dropping the tail of a batch makes a sink look healthy
 * while it loses data.
 */
export const sigilEnvelope = z.object({
  views: z
    .array(
      z.object({
        path: z.string().max(1024),
        ts: sigilEventTime,
        /**
         * The **host** the visit arrived from, cross-origin only.
         *
         * Set on a page load's own view and on nothing else: `document.referrer`
         * does not change across a client-side navigation, so attaching it to
         * every view in a session would report one arrival as five. Absent
         * therefore means either "no external referrer" or "not the landing
         * view", and the sink cannot tell those apart — it folds both into
         * `direct`, which is the honest name for that union.
         *
         * Never a full URL. See {@link sigilReferrerHost} for why the path and
         * query of a *third-party* page are not this app's to record.
         */
        referrer: z.string().max(253).optional(),
        /**
         * `true` on the view a page load produces, absent on every view a
         * client-side navigation produces.
         *
         * Explicit rather than inferred from {@link referrer} being present:
         * a landing view with no external referrer is the common case, so
         * "has a referrer" and "is an arrival" are different questions and
         * only one of them can be answered by the same field.
         *
         * This is what makes a landing-page report and a bounce rate possible
         * at all. Without it `/` is one number mixing arrivals with everyone
         * who clicked Home.
         */
        entry: z.boolean().optional(),
        /**
         * `utm_campaign`, falling back to `utm_source`, from the landing URL.
         *
         * Only ever set alongside {@link entry}: a campaign describes how a
         * visit began, and `location.search` on a later client-side
         * navigation has nothing to do with how the visitor arrived.
         *
         * Carried separately rather than left in `path` because
         * `SigilIngestService.normalizePath` splits on `?` — which is
         * deliberate, and is why a tagged link is invisible today.
         */
        campaign: z.string().max(64).optional(),
      }),
    )
    .max(50)
    .optional(),
  /**
   * Paths the visitor actually engaged with: scrolled, clicked, or stayed on
   * past a few seconds.
   *
   * A separate array rather than a flag on the view because the two are known
   * at different times. A view is queued the moment the page renders;
   * engagement is by definition not knowable then, and holding the view back
   * until it were would mean losing views whose beacon never flushes.
   *
   * Analytics Engine is append-only, so the sink records this as a row with
   * `count: 0, engaged: 1` — measures sum independently, and the engagement
   * rate falls out as `engaged / count` without either number needing to be
   * rewritten.
   *
   * Behavioural rather than a user-agent guess, which is the point: a scraper
   * driving a real headless browser sends a perfectly ordinary Chrome UA, and
   * still never scrolls.
   */
  engagements: z
    .array(z.object({ path: z.string().max(1024), ts: sigilEventTime }))
    .max(50)
    .optional(),
  errors: z
    .array(
      z.object({
        name: z.string().max(200),
        message: z.string().max(2000),
        stack: z.string().max(4096),
        sourceUrl: z.string().max(2000),
        origin: z.enum(["client", "server"]).meta({ mode: "text" }).optional(),
        /**
         * How many times this exact error occurred in the sending window.
         *
         * The whole point of aggregating before sending: a crash loop is one
         * line with a count, not a thousand identical events. Absent means one.
         *
         * Capped: the sink adds it to a stored total, and an unbounded count
         * from one anonymous post (the proxy has no `$secure`) pushed that
         * total past the safe-integer range, after which every read of the
         * project's error list threw.
         */
        count: z.integer().min(1).max(1_000_000).optional(),
        /**
         * The `$client` action whose call failed (`listPrompts`), set on a
         * browser report of a failed action and on nothing else (#Q4404).
         *
         * What the sink fingerprints such an error on, in place of the stack:
         * an HTTP error's stack is the client's own code, the same for every
         * action, so every 5xx on a page used to fold into one group.
         */
        action: z.string().max(200).optional(),
        /**
         * The method and route pattern of that action (`GET /api/prompts`),
         * never the concrete URL: a URL carries ids.
         */
        route: z.string().max(600).optional(),
        /**
         * The request the error answered, as the server gave it: the `data.requestId`
         * of a failed call's response on a browser report, the request being
         * served on a server one. The same request reported from both sides
         * carries the same id, which is how a browser error is tied to the
         * server error that caused it.
         */
        requestId: z.string().max(128).optional(),
        /**
         * What a server error was logged with, scrubbed to identifiers by
         * `sigilErrorContext` (#Q4748): the job id and project id of
         * an `Agent job work-quest failed`, say. Beside the message, never in
         * it, so two runs of one failure stay one group while the newest
         * still says which run it was. Server reports only: the proxy drops
         * it from a browser's.
         */
        context: z
          .record(
            z.string().max(SIGIL_CONTEXT_MAX_KEY),
            z.string().max(SIGIL_CONTEXT_MAX_VALUE),
          )
          .optional(),
        /**
         * The runtime rule this report is a violation of, when it is one
         * rather than a crash (`runtime:rule:violated`): the rule, the
         * measure against its limit, and whether it was a cold start. Server
         * reports only: the proxy drops it from a browser's.
         */
        violation: sigilViolation.optional(),
      }),
    )
    .max(20)
    .optional(),
  vitals: z
    .array(
      z.object({
        path: z.string().max(1024),
        metric: z
          .enum(["lcp", "cls", "inp", "fcp", "ttfb"])
          .meta({ mode: "text" }),
        value: z.number(),
        ts: sigilEventTime,
      }),
    )
    .max(50)
    .optional(),
  /**
   * Server request durations, folded (#Q3777): one line per route pattern,
   * method, status class and duration bucket, with how many requests fell
   * there since the last flush.
   *
   * Sent by the app's own server, never by a browser, and only ever with a
   * route PATTERN (`/api/users/:id`, the `$action`'s path): a concrete URL
   * would carry ids and fragment the histogram. Behind the `vitals` tracker,
   * since a request's duration is the server's half of the same question.
   *
   * Optional, and it stays optional: an older sender sends none.
   */
  requests: z
    .array(
      z.object({
        route: z.string().max(512),
        method: z.string().max(16),
        status: z.enum(["2xx", "3xx", "4xx", "5xx"]).meta({ mode: "text" }),
        bucket: z.integer().min(0).max(64),
        count: z.integer().min(1).max(1_000_000),
      }),
    )
    .max(200)
    .optional(),
});

export type SigilEnvelope = Infer<typeof sigilEnvelope>;

/**
 * What the sink receives: the envelope plus the fields only the app's own
 * server can honestly fill in.
 */
export const sigilForwarded = sigilEnvelope.extend({
  country: z.string().max(8).optional(),
  visitor: z.string().max(128).optional(),
  /**
   * The period `visitor` belongs to: `2026-11`, `2026-W48` or `2026-11-25`,
   * all UTC (see `sigilVisitorPeriod`).
   *
   * Absent means the sender's UTC day, which is what a client older than
   * the field implies: it salted daily. A sink checks the value rather than
   * trusting it, since anyone holding a token can put anything here.
   */
  visitorPeriod: z.string().max(16).optional(),
  /**
   * `mobile` | `tablet` | `desktop`, classified from the user-agent.
   *
   * Stamped by the proxy next to `country` rather than sent by the browser,
   * for the same reason: the app's own server already has the header, so
   * there is no call to spend bytes in the envelope on something it can read
   * for free. It stamps the whole batch, which is correct — a device does not
   * change between two views of one session.
   */
  device: z.string().max(16).optional(),
  /**
   * `bot` | `human`, classified from the user-agent and the visitor's network
   * by the app's own proxy.
   *
   * Stamped next to `country` and `device` for the same reason, and it stamps
   * the whole batch for the same reason too: a client does not stop being a
   * crawler between two views of one session.
   *
   * **`human` means "did not declare itself a bot and came from no listed
   * hosting network", not "verified human".** A
   * scraper driving real headless Chrome sends an ordinary Chrome user-agent
   * and is counted here as a person; what gives it away is that it never
   * scrolls, which is what {@link sigilEnvelope}'s `engagements` measures.
   * The two are complementary and neither replaces the other. See
   * {@link sigilTrafficKind}.
   */
  traffic: z.string().max(16).optional(),
  /**
   * `user` | `anon`: whether a session was on the request the app's own
   * server handled.
   *
   * ⚠️ **Cookie sessions only.** The browser posts to the proxy with a plain
   * same-origin `fetch`, which carries cookies and carries no `Authorization`
   * header, so an app that keeps its token in memory reports every visit as
   * `anon` - silently, and correctly, since there is no session on that
   * request to read. A flat 0% signed in is that before it is a bug.
   *
   * Stamped by the proxy beside `device` and `traffic`, on the same argument:
   * the app's own server already knows, and the browser must not be asked
   * something it could lie about.
   */
  auth: z.string().max(8).optional(),
  /**
   * The host this app is served on, from its own inbound `Host` header.
   *
   * The one field here that describes the SENDER rather than the visitor, and
   * it is here for the same reason the others are: only the app's own server
   * knows it. The browser posts same-origin, so it never has to name the host;
   * the sink sees only the app's outbound request, which says nothing about
   * where the app answers.
   *
   * What it buys is a sink that can show an operator where an enrolled app
   * actually lives without asking them to type it - and that keeps up on its
   * own when a domain changes.
   *
   * Optional, and it stays optional. A browser bundle and the sink it reports
   * to deploy independently, so a sender that predates this field must keep
   * working; and a batch flushed from somewhere with no inbound request at all
   * (a cron, a queue worker, a server error raised at boot) has no host to
   * name and must not invent one.
   *
   * See {@link sigilHost} for the shape, and for why a sink must normalize it
   * again on arrival rather than trust what arrives.
   */
  host: z.string().max(253).optional(),
  /**
   * `chrome` | `safari` | `firefox` | `edge` | `other`, from the user-agent.
   *
   * Stamped beside `device` and `traffic`, off the same header, at the same
   * cost: the app's own server already holds it, so there is no call to spend
   * envelope bytes on something it reads for free. It stamps the whole batch
   * for the same reason too - a visitor does not change browser between two
   * views of one session.
   *
   * See {@link sigilBrowserName} for why it is five coarse buckets rather than
   * a version string.
   */
  browser: z.string().max(16).optional(),
  /**
   * `windows` | `macos` | `ios` | `android` | `linux` | `other`, from the same
   * header and stamped in the same place.
   *
   * ⚠️ It disagrees with `device` about one real device: iPadOS 13+ reports
   * itself as a Mac, so an iPad lands in `macos` here while `device` files it
   * as a tablet on other evidence. Both are as honest as their inputs allow.
   * See {@link sigilOsName}.
   */
  os: z.string().max(16).optional(),
  /**
   * The visitor's network: its autonomous system number and organisation
   * name, when the platform the app runs on provides them (Cloudflare
   * Workers does; Node does not, and then the field is absent).
   *
   * Stamped by the proxy beside `country`, from the same request. Carried
   * and stored, nothing more: it is what lets automated traffic from
   * hosting networks be seen before anything filters on it.
   */
  network: sigilNetworkSchema.optional(),
  /**
   * What this app is configured to collect, resolved.
   *
   * The one field on this envelope that describes the app's DECISIONS rather
   * than an event or the visitor who caused it. A sink knows what it receives
   * and nothing about what the app chose, so an app quietly sending nothing
   * and a sink quietly refusing it look identical from the sink's side; this
   * is the app supplying the missing half, on the channel that already exists.
   *
   * Attached by {@link SigilSinkProvider} at delivery rather than stamped per
   * request like `country` and `device`, and deliberately NOT part of the
   * batch key: those fields separate visitors and addresses, which is what a
   * key is for, while a config blob never varies within one deploy. Keying on
   * it would fragment every batch for nothing.
   *
   * Optional, and it stays optional: an older client sends nothing and must
   * keep working, exactly as an older token does. Absent means "this app has
   * not told us", which a UI must render as unknown rather than as off.
   *
   * See {@link sigilNormalizeReportedConfig} - the sender bounds it and the
   * sink bounds it again, because a sender holding a token can put anything on
   * the wire and the value ends up in a rendered page.
   */
  config: sigilReportedConfig.optional(),
});

export type SigilForwarded = Infer<typeof sigilForwarded>;
